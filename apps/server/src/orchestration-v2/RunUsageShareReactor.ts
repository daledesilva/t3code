import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2ProviderTurn,
  OrchestrationV2Run,
  OrchestrationV2RunUsageShare,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  RunId,
  ServerProvider,
  ServerProviderUsageWindow,
  ThreadId,
} from "@t3tools/contracts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import { usageWindowAppliesToModel } from "@t3tools/shared/usageLimits";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import { forkParked } from "../serverActivation.ts";
import * as EventSink from "./EventSink.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";

const MINUTE_MS = 60_000;
// Provider usage counters trail the work, so a reading taken just after a run ends still counts it.
const READING_LAG_GRACE_MS = 5 * MINUTE_MS;
const ACTIVE_RUN_STATUSES = new Set<OrchestrationV2Run["status"]>(["starting", "running"]);

export interface UsageReading {
  readonly checkedAtMs: number;
  readonly windows: ReadonlyArray<ServerProviderUsageWindow>;
}

export interface RunActivity {
  readonly runId: RunId;
  readonly model: string;
  /** Times the run was starting or running; an open span has no end yet. */
  readonly spans: ReadonlyArray<{ readonly startMs: number; readonly endMs: number | null }>;
}

export interface RunUsageIncrement {
  readonly runId: RunId;
  readonly windowId: string;
  readonly resetsAt: string | undefined;
  readonly usedPercent: number;
}

const roundPercent = (value: number) => Number(value.toPrecision(12));

/** Usage spent between two readings of one window; a new period counts only its own usage. */
function windowUsageDelta(
  before: ServerProviderUsageWindow | undefined,
  after: ServerProviderUsageWindow,
): number {
  if (before === undefined) return 0;
  const beforeReset = before.resetsAt ? Date.parse(before.resetsAt) : Number.NaN;
  const afterReset = after.resetsAt ? Date.parse(after.resetsAt) : Number.NaN;
  if (
    Number.isFinite(beforeReset) &&
    Number.isFinite(afterReset) &&
    afterReset > beforeReset + MINUTE_MS
  ) {
    return after.usedPercent;
  }
  return Math.max(0, after.usedPercent - before.usedPercent);
}

function activeMs(run: RunActivity, fromMs: number, toMs: number): number {
  return run.spans.reduce(
    (total, span) =>
      total + Math.max(0, Math.min(toMs, span.endMs ?? toMs) - Math.max(fromMs, span.startMs)),
    0,
  );
}

/**
 * Splits the usage between two account-wide readings among the runs active on that account,
 * by how long each was active in between. A run only shares windows that apply to its model.
 */
export function attributeUsageReading(input: {
  readonly driver: ProviderDriverKind;
  readonly previous: UsageReading;
  readonly next: UsageReading;
  readonly runs: ReadonlyArray<RunActivity>;
}): ReadonlyArray<RunUsageIncrement> {
  const { previous, next } = input;
  if (next.checkedAtMs <= previous.checkedAtMs) return [];
  const beforeById = new Map(previous.windows.map((window) => [window.id, window] as const));
  return next.windows.flatMap((window) => {
    const delta = windowUsageDelta(beforeById.get(window.id), window);
    if (delta <= 0) return [];
    const runs = input.runs.filter((run) =>
      usageWindowAppliesToModel(input.driver, run.model, window, next.windows),
    );
    let weights = runs.map((run) => activeMs(run, previous.checkedAtMs, next.checkedAtMs));
    if (weights.every((weight) => weight === 0)) {
      weights = runs.map((run) =>
        activeMs(run, previous.checkedAtMs - READING_LAG_GRACE_MS, next.checkedAtMs),
      );
    }
    const total = weights.reduce((sum, weight) => sum + weight, 0);
    if (total === 0) return [];
    return runs.flatMap((run, index) => {
      const weight = weights[index] ?? 0;
      return weight === 0
        ? []
        : [
            {
              runId: run.runId,
              windowId: window.id,
              resetsAt: window.resetsAt,
              usedPercent: roundPercent((delta * weight) / total),
            },
          ];
    });
  });
}

export function addToUsageShare(
  share: OrchestrationV2RunUsageShare,
  input: {
    readonly providerInstanceId: ProviderInstanceId;
    readonly windowId: string;
    readonly model: string;
    readonly resetsAt: string | undefined;
    readonly usedPercent: number;
    readonly childThreadsUsedPercent: number;
  },
): OrchestrationV2RunUsageShare {
  const { windows } = share;
  const index = windows.findIndex(
    (window) =>
      window.providerInstanceId === input.providerInstanceId && window.id === input.windowId,
  );
  const existing = index < 0 ? undefined : windows[index];
  const existingReset = existing?.resetsAt ? Date.parse(existing.resetsAt) : Number.NaN;
  const nextReset = input.resetsAt ? Date.parse(input.resetsAt) : Number.NaN;
  const samePeriod =
    existing !== undefined &&
    !(
      Number.isFinite(existingReset) &&
      Number.isFinite(nextReset) &&
      Math.abs(nextReset - existingReset) > MINUTE_MS
    );
  const updated = {
    providerInstanceId: input.providerInstanceId,
    id: input.windowId,
    model: input.model,
    ...(input.resetsAt === undefined ? {} : { resetsAt: input.resetsAt }),
    usedPercent: roundPercent((samePeriod ? existing.usedPercent : 0) + input.usedPercent),
    childThreadsUsedPercent: roundPercent(
      (samePeriod ? existing.childThreadsUsedPercent : 0) + input.childThreadsUsedPercent,
    ),
  };
  return {
    ...share,
    windows:
      index < 0
        ? [...windows, updated]
        : windows.map((window, at) => (at === index ? updated : window)),
  };
}

interface TurnTokens {
  readonly main: number;
  readonly nativeSubagents: number;
}

export function providerTurnTokens(
  turn: Pick<OrchestrationV2ProviderTurn, "turnTokenUsage">,
  nativeChild: boolean,
): TurnTokens | undefined {
  const usage = turn.turnTokenUsage;
  if (usage === undefined) return undefined;
  const own = (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0);
  // Claude reports its native sub-agents' tokens on the root turn; Codex reports child turns.
  // Its ledger remainder also holds compaction and other background calls, so without
  // sub-agents it is not sub-agent work.
  const other = usage.hasSubagents
    ? (usage.otherUsage?.inputTokens ?? 0) + (usage.otherUsage?.outputTokens ?? 0)
    : 0;
  return nativeChild
    ? { main: 0, nativeSubagents: own + other }
    : { main: own, nativeSubagents: other };
}

export function nativeSubagentFraction(tokens: Iterable<TurnTokens>): number | undefined {
  let main = 0;
  let nativeSubagents = 0;
  for (const turn of tokens) {
    main += turn.main;
    nativeSubagents += turn.nativeSubagents;
  }
  const total = main + nativeSubagents;
  return total === 0 ? undefined : Number((nativeSubagents / total).toFixed(4));
}

interface TrackedRun extends RunActivity {
  readonly threadId: ThreadId;
  readonly providerInstanceId: ProviderInstanceId;
  providerThreadId: ProviderThreadId | null;
  readonly spans: Array<{ startMs: number; endMs: number | null }>;
  readonly tokens: Map<string, TurnTokens>;
  nativeSubagentFraction: number | undefined;
}

export type RunUsageShareInput =
  | { readonly event: OrchestrationV2DomainEvent }
  | { readonly providers: ReadonlyArray<ServerProvider> };

export class RunUsageShareReactor extends Context.Service<
  RunUsageShareReactor,
  {
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
    readonly handle: (input: RunUsageShareInput) => Effect.Effect<void>;
  }
>()("t3/orchestration-v2/RunUsageShareReactor") {}

const make = Effect.gen(function* () {
  const engine = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const providerRegistry = yield* ProviderRegistry.ProviderRegistry;
  const eventSink = yield* EventSink.EventSinkV2;
  const idAllocator = yield* IdAllocator.IdAllocatorV2;

  // Only the reactor's single consumer fiber touches these.
  const readings = new Map<ProviderInstanceId, UsageReading>();
  const tracked = new Map<RunId, TrackedRun>();
  const parentThreads = new Map<ThreadId, ThreadId | null>();

  const readingOf = (provider: ServerProvider): UsageReading | undefined => {
    const limits = provider.usageLimits;
    if (!limits || limits.unavailable !== undefined || limits.windows.length === 0) {
      return undefined;
    }
    const checkedAtMs = Date.parse(limits.checkedAt);
    return Number.isFinite(checkedAtMs) ? { checkedAtMs, windows: limits.windows } : undefined;
  };

  const subagentParent = Effect.fnUntraced(function* (threadId: ThreadId) {
    const known = parentThreads.get(threadId);
    if (known !== undefined) return known;
    const thread = yield* projections.findThread(threadId);
    const parent =
      thread?.lineage.relationshipToParent === "subagent" ? thread.lineage.parentThreadId : null;
    parentThreads.set(threadId, parent);
    return parent;
  });

  const updateRunShare = Effect.fnUntraced(function* (
    threadId: ThreadId,
    runId: RunId | null,
    update: (
      share: OrchestrationV2RunUsageShare | undefined,
    ) => OrchestrationV2RunUsageShare | undefined,
  ) {
    const { runs } = yield* projections.getThreadRecords(
      threadId,
      ["runs"],
      runId === null ? undefined : { runIds: [runId] },
    );
    // Usage a sub-agent spends after its parent's run ends still belongs to the parent thread.
    const run =
      runId === null
        ? runs
            .filter((candidate) => candidate.startedAt !== null)
            .toSorted((left, right) => right.ordinal - left.ordinal)[0]
        : runs.find((candidate) => candidate.id === runId);
    if (run === undefined) return;
    const usageShare = update(run.usageShare);
    if (usageShare === undefined) return;
    yield* eventSink.write({
      events: [
        {
          id: yield* idAllocator.allocate.event({ threadId }),
          type: "run.usage-share-updated",
          threadId,
          runId: run.id,
          providerInstanceId: run.providerInstanceId,
          occurredAt: yield* DateTime.now,
          payload: { runId: run.id, usageShare },
        },
      ],
    });
  });

  const applyIncrements = Effect.fnUntraced(function* (
    providerInstanceId: ProviderInstanceId,
    increments: ReadonlyArray<RunUsageIncrement>,
  ) {
    const byRun = new Map<RunId, Array<RunUsageIncrement>>();
    for (const increment of increments) {
      byRun.set(increment.runId, [...(byRun.get(increment.runId) ?? []), increment]);
    }
    for (const [runId, runIncrements] of byRun) {
      const run = tracked.get(runId);
      if (run === undefined) continue;
      const add =
        (childThreads: boolean) =>
        (share: OrchestrationV2RunUsageShare | undefined): OrchestrationV2RunUsageShare =>
          runIncrements.reduce<OrchestrationV2RunUsageShare>(
            (current, increment) =>
              addToUsageShare(current, {
                providerInstanceId,
                windowId: increment.windowId,
                model: run.model,
                resetsAt: increment.resetsAt,
                usedPercent: childThreads ? 0 : increment.usedPercent,
                childThreadsUsedPercent: childThreads ? increment.usedPercent : 0,
              }),
            share ?? { windows: [] },
          );
      yield* updateRunShare(run.threadId, run.runId, (share) => {
        const next = add(false)(share);
        return run.nativeSubagentFraction === undefined
          ? next
          : { ...next, nativeSubagentFraction: run.nativeSubagentFraction };
      });
      let parent = yield* subagentParent(run.threadId);
      while (parent !== null) {
        yield* updateRunShare(parent, null, add(true));
        parent = yield* subagentParent(parent);
      }
    }
  });

  const onProviders = Effect.fnUntraced(function* (providers: ReadonlyArray<ServerProvider>) {
    for (const provider of providers) {
      const next = readingOf(provider);
      if (next === undefined) continue;
      const previous = readings.get(provider.instanceId);
      if (previous !== undefined && next.checkedAtMs <= previous.checkedAtMs) continue;
      readings.set(provider.instanceId, next);
      const runs = [...tracked.values()].filter(
        (run) => run.providerInstanceId === provider.instanceId,
      );
      for (const run of runs) {
        const last = run.spans.at(-1);
        if (last?.endMs != null && last.endMs < next.checkedAtMs - READING_LAG_GRACE_MS) {
          tracked.delete(run.runId);
        }
      }
      if (previous === undefined) continue;
      const increments = attributeUsageReading({
        driver: provider.driver,
        previous,
        next,
        runs,
      });
      if (increments.length > 0) yield* applyIncrements(provider.instanceId, increments);
    }
  });

  const onRun = (run: OrchestrationV2Run, atMs: number) => {
    const active = ACTIVE_RUN_STATUSES.has(run.status);
    let entry = tracked.get(run.id);
    if (entry === undefined) {
      if (!active) return;
      entry = {
        runId: run.id,
        threadId: run.threadId,
        providerInstanceId: run.providerInstanceId,
        providerThreadId: run.providerThreadId,
        model: run.modelSelection.model,
        spans: [],
        tokens: new Map(),
        nativeSubagentFraction: run.usageShare?.nativeSubagentFraction,
      };
      tracked.set(run.id, entry);
    }
    entry.providerThreadId = run.providerThreadId ?? entry.providerThreadId;
    const last = entry.spans.at(-1);
    const open = last !== undefined && last.endMs === null ? last : undefined;
    if (active && open === undefined) entry.spans.push({ startMs: atMs, endMs: null });
    if (!active && open !== undefined) open.endMs = atMs;
    // Without usage readings nothing is ever attributed, so a settled run needs no tracking.
    if (!active && !readings.has(entry.providerInstanceId)) tracked.delete(run.id);
  };

  const onProviderTurn = Effect.fnUntraced(function* (
    runId: RunId,
    turn: OrchestrationV2ProviderTurn,
  ) {
    const run = tracked.get(runId);
    if (run === undefined) return;
    const tokens = providerTurnTokens(
      turn,
      run.providerThreadId !== null && turn.providerThreadId !== run.providerThreadId,
    );
    if (tokens === undefined) return;
    run.tokens.set(turn.id, tokens);
    const fraction = nativeSubagentFraction(run.tokens.values());
    if (fraction === run.nativeSubagentFraction) return;
    run.nativeSubagentFraction = fraction;
    if (fraction === undefined) return;
    // The fraction applies to the run's whole share, including usage seen before these tokens.
    yield* updateRunShare(run.threadId, run.runId, (share) =>
      share === undefined ? undefined : { ...share, nativeSubagentFraction: fraction },
    );
  });

  const onEvent = (event: OrchestrationV2DomainEvent) => {
    switch (event.type) {
      case "run.created":
      case "run.updated":
        onRun(event.payload, DateTime.toEpochMillis(event.occurredAt));
        return Effect.void;
      case "provider-turn.updated":
        return event.runId === undefined || event.payload.turnTokenUsage === undefined
          ? Effect.void
          : onProviderTurn(event.runId, event.payload);
      default:
        return Effect.void;
    }
  };

  const handle: RunUsageShareReactor["Service"]["handle"] = (input) =>
    ("event" in input ? onEvent(input.event) : onProviders(input.providers)).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("attributing provider usage to runs failed", { cause }),
      ),
    );

  const start = Effect.fn("RunUsageShareReactor.start")(function* () {
    yield* handle({ providers: yield* providerRegistry.getProviders });
    // One consumer keeps run activity and usage readings in order.
    yield* forkParked(
      Stream.merge(
        engine.streamDomainEvents.pipe(Stream.map((event) => ({ event }))),
        providerRegistry.streamChanges.pipe(Stream.map((providers) => ({ providers }))),
      ).pipe(
        Stream.runForEach(handle),
        Effect.catchCause((cause) => Effect.logWarning("run usage share stream failed", { cause })),
      ),
    );
  });

  return { start, handle } satisfies RunUsageShareReactor["Service"];
});

export const layer = Layer.effect(RunUsageShareReactor, make);
