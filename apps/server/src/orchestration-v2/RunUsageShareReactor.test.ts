import {
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  ProviderTurnId,
  RunId,
  ThreadId,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2Run,
  type ServerProvider,
  type ServerProviderUsageWindow,
} from "@t3tools/contracts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import { assert, describe, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as EventSink from "./EventSink.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import {
  RunUsageShareReactor,
  addToUsageShare,
  attributeUsageReading,
  layer as runUsageShareReactorLayer,
  nativeSubagentFraction,
  providerTurnTokens,
} from "./RunUsageShareReactor.ts";

const driver = ProviderDriverKind.make("claudeAgent");
const instanceId = ProviderInstanceId.make("claudeAgent");
const MINUTE = 60_000;

const usageWindow = (
  id: string,
  usedPercent: number,
  resetsAt?: string,
): ServerProviderUsageWindow => ({
  id,
  kind: id.startsWith("seven_day") ? "weekly" : "session",
  label: id,
  usedPercent,
  ...(resetsAt === undefined ? {} : { resetsAt }),
});

const activity = (
  runId: string,
  spans: ReadonlyArray<readonly [number, number | null]>,
  model = "claude-sonnet-5-5",
) => ({
  runId: RunId.make(runId),
  model,
  spans: spans.map(([startMs, endMs]) => ({ startMs, endMs })),
});

describe("attributeUsageReading", () => {
  it.each([
    {
      name: "splits usage between concurrent runs by how long each was active",
      previous: [usageWindow("five_hour", 10)],
      next: [usageWindow("five_hour", 19)],
      runs: [activity("a", [[0, null]]), activity("b", [[30_000, null]])],
      expected: { "a:five_hour": 6, "b:five_hour": 3 },
    },
    {
      name: "gives a model only the windows that apply to it",
      previous: [usageWindow("seven_day_opus", 10), usageWindow("seven_day_sonnet", 20)],
      next: [usageWindow("seven_day_opus", 14), usageWindow("seven_day_sonnet", 22)],
      runs: [activity("a", [[0, null]]), activity("b", [[0, null]], "claude-opus-5-5")],
      expected: { "a:seven_day_sonnet": 2, "b:seven_day_opus": 4 },
    },
    {
      name: "counts a reading that trails a run that just ended",
      previous: [usageWindow("five_hour", 10)],
      next: [usageWindow("five_hour", 12)],
      runs: [activity("a", [[-MINUTE, -10_000]])],
      expected: { "a:five_hour": 2 },
    },
    {
      name: "counts only the new period's usage after a reset",
      previous: [usageWindow("five_hour", 80, "2026-12-01T05:00:00.000Z")],
      next: [usageWindow("five_hour", 5, "2026-12-01T10:00:00.000Z")],
      runs: [activity("a", [[0, null]])],
      expected: { "a:five_hour": 5 },
    },
    {
      name: "treats a lower reading in the same period as no usage",
      previous: [usageWindow("five_hour", 12)],
      next: [usageWindow("five_hour", 11)],
      runs: [activity("a", [[0, null]])],
      expected: {},
    },
  ])("$name", ({ previous, next, runs, expected }) => {
    const increments = attributeUsageReading({
      driver,
      previous: { checkedAtMs: 0, windows: previous },
      next: { checkedAtMs: MINUTE, windows: next },
      runs,
    });
    assert.deepStrictEqual(
      Object.fromEntries(
        increments.map((increment) => [
          `${increment.runId}:${increment.windowId}`,
          increment.usedPercent,
        ]),
      ),
      expected,
    );
  });
});

describe("addToUsageShare", () => {
  it("adds within a period and starts again in a new one", () => {
    const add = (
      share: Parameters<typeof addToUsageShare>[0],
      resetsAt: string,
      usedPercent: number,
      childThreadsUsedPercent: number,
    ) =>
      addToUsageShare(share, {
        providerInstanceId: instanceId,
        windowId: "five_hour",
        model: "claude-sonnet-5-5",
        resetsAt,
        usedPercent,
        childThreadsUsedPercent,
      });
    const first = add({ windows: [] }, "2026-12-01T05:00:00.000Z", 2, 0);
    const second = add(first, "2026-12-01T05:00:20.000Z", 1.5, 3);
    assert.deepStrictEqual(second.windows[0], {
      providerInstanceId: instanceId,
      id: "five_hour",
      model: "claude-sonnet-5-5",
      resetsAt: "2026-12-01T05:00:20.000Z",
      usedPercent: 3.5,
      childThreadsUsedPercent: 3,
    });
    const nextPeriod = add(second, "2026-12-01T10:00:00.000Z", 1, 0);
    assert.strictEqual(nextPeriod.windows[0]?.usedPercent, 1);
    assert.strictEqual(nextPeriod.windows[0]?.childThreadsUsedPercent, 0);
  });
});

describe("nativeSubagentFraction", () => {
  it("counts Claude's other usage and Codex child turns as native sub-agent work", () => {
    const usage = (inputTokens: number, outputTokens: number, other?: number) => ({
      turnTokenUsage: {
        usageStatus: "complete" as const,
        usageScope: "main_agent" as const,
        hasSubagents: other !== undefined,
        inputTokens,
        outputTokens,
        ...(other === undefined ? {} : { otherUsage: { inputTokens: other, outputTokens: 0 } }),
      },
    });
    const tokens = [
      providerTurnTokens(usage(500, 100, 200), false),
      providerTurnTokens(usage(150, 50), true),
    ].filter((turn) => turn !== undefined);
    assert.strictEqual(nativeSubagentFraction(tokens), 0.4);
    assert.strictEqual(nativeSubagentFraction([]), undefined);
  });

  it("does not count Claude's other usage as sub-agent work when the turn has no sub-agents", () => {
    const turn = providerTurnTokens(
      {
        turnTokenUsage: {
          usageStatus: "complete",
          usageScope: "main_agent",
          hasSubagents: false,
          inputTokens: 500,
          outputTokens: 100,
          otherUsage: { inputTokens: 200, outputTokens: 0 },
        },
      },
      false,
    );
    assert.strictEqual(nativeSubagentFraction(turn ? [turn] : []), 0);
  });
});

const parentThreadId = ThreadId.make("parent");
const childThreadId = ThreadId.make("child");
const otherThreadId = ThreadId.make("other");

const makeRun = (threadId: ThreadId, id: string): OrchestrationV2Run =>
  ({
    id: RunId.make(id),
    threadId,
    ordinal: 1,
    providerInstanceId: instanceId,
    modelSelection: { instanceId, model: "claude-sonnet-5-5" },
    providerThreadId: ProviderThreadId.make(`${id}:provider-thread`),
    status: "running",
    startedAt: DateTime.makeUnsafe(0),
  }) as unknown as OrchestrationV2Run;

const runEvent = (run: OrchestrationV2Run, atMs: number): OrchestrationV2DomainEvent =>
  ({
    type: "run.updated",
    threadId: run.threadId,
    occurredAt: DateTime.makeUnsafe(atMs),
    payload: run,
  }) as unknown as OrchestrationV2DomainEvent;

const isoAt = (ms: number) => DateTime.formatIso(DateTime.makeUnsafe(ms));

const providerWithUsage = (checkedAtMs: number, usedPercent: number): ServerProvider => ({
  driver,
  instanceId,
  enabled: true,
  installed: true,
  version: "1.0.0",
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: isoAt(checkedAtMs),
  models: [],
  slashCommands: [],
  skills: [],
  usageLimits: {
    checkedAt: isoAt(checkedAtMs),
    windows: [usageWindow("five_hour", usedPercent)],
  },
});

describe("RunUsageShareReactor", () => {
  it.effect("keeps a thread's own share apart from its sub-agents' shares", () =>
    Effect.gen(function* () {
      const runs = new Map<ThreadId, Array<OrchestrationV2Run>>([
        [parentThreadId, [makeRun(parentThreadId, "parent-run")]],
        [childThreadId, [makeRun(childThreadId, "child-run")]],
        [otherThreadId, [makeRun(otherThreadId, "other-run")]],
      ]);
      const layer = runUsageShareReactorLayer.pipe(
        Layer.provide(
          Layer.mergeAll(
            // `handle` is driven directly, so the event and provider streams stay unused.
            Layer.succeed(
              Orchestrator.OrchestratorV2,
              {} as Orchestrator.OrchestratorV2["Service"],
            ),
            ProviderRegistry.layerEmpty,
            Layer.succeed(ProjectionStore.ProjectionStoreV2, {
              findThread: (threadId: ThreadId) =>
                Effect.succeed({
                  lineage:
                    threadId === childThreadId
                      ? { parentThreadId, relationshipToParent: "subagent" }
                      : { parentThreadId: null, relationshipToParent: null },
                } as never),
              getThreadRecords: (threadId: ThreadId) =>
                Effect.succeed({ runs: runs.get(threadId) ?? [] } as never),
            } as unknown as ProjectionStore.ProjectionStoreV2["Service"]),
            Layer.succeed(EventSink.EventSinkV2, {
              write: ({ events }: { events: ReadonlyArray<OrchestrationV2DomainEvent> }) =>
                Effect.sync(() => {
                  for (const event of events) {
                    if (event.type !== "run.usage-share-updated") continue;
                    runs.set(
                      event.threadId,
                      (runs.get(event.threadId) ?? []).map((run) =>
                        run.id === event.payload.runId
                          ? { ...run, usageShare: event.payload.usageShare }
                          : run,
                      ),
                    );
                  }
                  return [];
                }),
            } as unknown as EventSink.EventSinkV2["Service"]),
            IdAllocator.layer.pipe(Layer.provide(NodeCrypto.layer)),
          ),
        ),
      );

      yield* Effect.gen(function* () {
        const reactor = yield* RunUsageShareReactor;
        yield* reactor.handle({ providers: [providerWithUsage(0, 10)] });
        for (const [threadId] of runs) {
          yield* reactor.handle({ event: runEvent(runs.get(threadId)![0]!, 0) });
        }
        yield* reactor.handle({
          event: {
            type: "provider-turn.updated",
            threadId: parentThreadId,
            runId: RunId.make("parent-run"),
            occurredAt: DateTime.makeUnsafe(30_000),
            payload: {
              id: ProviderTurnId.make("parent-turn"),
              providerThreadId: ProviderThreadId.make("parent-run:provider-thread"),
              turnTokenUsage: {
                usageStatus: "complete",
                usageScope: "main_agent",
                hasSubagents: true,
                inputTokens: 600,
                outputTokens: 150,
                otherUsage: { inputTokens: 250, outputTokens: 0 },
              },
            },
          } as unknown as OrchestrationV2DomainEvent,
        });
        yield* reactor.handle({ providers: [providerWithUsage(MINUTE, 19)] });
      }).pipe(Effect.provide(layer));

      const shareOf = (threadId: ThreadId) => runs.get(threadId)?.[0]?.usageShare;
      assert.deepStrictEqual(shareOf(parentThreadId), {
        windows: [
          {
            providerInstanceId: instanceId,
            id: "five_hour",
            model: "claude-sonnet-5-5",
            usedPercent: 3,
            childThreadsUsedPercent: 3,
          },
        ],
        nativeSubagentFraction: 0.25,
      });
      assert.deepStrictEqual(shareOf(childThreadId)?.windows[0]?.usedPercent, 3);
      assert.deepStrictEqual(shareOf(childThreadId)?.windows[0]?.childThreadsUsedPercent, 0);
      assert.deepStrictEqual(shareOf(otherThreadId)?.windows[0]?.usedPercent, 3);
    }),
  );
});
