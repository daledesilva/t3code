import {
  EnvironmentId,
  type OrchestrationV2Run,
  type ProviderInstanceId,
  type RunId,
  type ServerProvider,
  type ServerProviderUsageLimits,
  type ServerProviderUsageWindow,
  type UsageLimitSourceSnapshots,
} from "@t3tools/contracts";
import {
  CURSOR_USAGE_WINDOWS,
  collectLimitAccounts,
  collectLimitPools,
  collectProviderUsageLimits,
  displayLimitWindows,
  hubRoutes,
  instanceHubs,
  type LimitPoolWindow,
} from "@t3tools/shared/usageLimits";
import { limitsNotice } from "@t3tools/shared/usageLimitsCopy";
import type { ProviderInstanceEntry } from "../../providerInstances";

export type ThreadDetailsLimits =
  | { readonly kind: "instance"; readonly limits: ServerProviderUsageLimits }
  | { readonly kind: "pool"; readonly windows: readonly LimitPoolWindow[] };

// collectLimitAccounts keys its input by environment; the card reads one, so any id serves.
const CARD_ENVIRONMENT = EnvironmentId.make("thread-details");

export function resolveThreadDetailsLimits(
  providerInstanceId: ProviderInstanceId | null,
  model: string | null,
  providers: readonly ServerProvider[],
  sources: UsageLimitSourceSnapshots,
  now: number,
): ThreadDetailsLimits | null {
  const provider = providers.find((entry) => entry.instanceId === providerInstanceId);
  if (!provider) return null;
  const report = collectProviderUsageLimits(provider.instanceId, providers, sources, now, model);
  // Only this instance's data: the report keeps one instance per login, and any other entry may be
  // a different login or workspace, so fall back to the instance's own snapshot.
  const own =
    report?.accounts.find((entry) => entry.instanceId === provider.instanceId)?.limits ??
    provider.usageLimits;
  if (!own) return null;
  const hubs = instanceHubs(provider, sources);
  if (limitsNotice(own) === null || hubs.length === 0) return { kind: "instance", limits: own };
  // An instance sent to a hub reads no limits of its own; its hub pools the accounts it spends.
  return hubPool(provider.driver, model, providers, hubs, now) ?? { kind: "instance", limits: own };
}

export function resolveThreadHttpQuotas(
  providerInstanceId: ProviderInstanceId | null,
  sources: UsageLimitSourceSnapshots,
) {
  if (providerInstanceId === null) return [];
  return sources.flatMap((source) =>
    source.kind === "http"
      ? (source.quotaAccounts ?? []).flatMap((account) =>
          account.providerInstanceId === providerInstanceId
            ? account.windows.map((window) => ({
                key: JSON.stringify([source.id, account.id, window.id]),
                accountLabel: account.label,
                window,
              }))
            : [],
        )
      : [],
  );
}

export function nextPoolReset(window: LimitPoolWindow, now: number) {
  const pooled = window.members.length > 1;
  return (
    window.resets.find((reset) => reset.at > now && (!pooled || reset.restoresPercent > 0)) ?? null
  );
}

function hubPool(
  driver: ServerProvider["driver"],
  model: string | null,
  providers: readonly ServerProvider[],
  sources: UsageLimitSourceSnapshots,
  now: number,
): ThreadDetailsLimits | null {
  const routes = hubRoutes(sources, driver, model);
  const routed = sources.map((source) => ({
    ...source,
    accounts: source.accounts.filter(routes),
  }));
  const readable = routed
    .flatMap((source) => source.accounts)
    .filter((account) => limitsNotice(account.usageLimits) === null);
  if (readable.length === 0) return null;
  // A signed-in login joins the pool only as a fresher reading of an account the hub routes to.
  const signedIn = providers.filter((provider) =>
    readable.some(
      (account) =>
        account.driver === provider.driver &&
        account.workspaceId === provider.auth.workspaceId &&
        account.email !== undefined &&
        account.email.toLowerCase() === provider.auth.email?.toLowerCase(),
    ),
  );
  const presentations = new Map([
    [
      CARD_ENVIRONMENT,
      {
        entry: { target: { label: "" } },
        serverConfig: { providers: signedIn, usageLimitSources: routed },
      },
    ],
  ]);
  const pools = collectLimitPools(collectLimitAccounts(presentations), now);
  return pools.length > 0 ? { kind: "pool", windows: pools.flatMap(displayLimitWindows) } : null;
}

export function poolSources(window: LimitPoolWindow) {
  const hubs = window.members.flatMap(({ account }) =>
    account.environments.length === 0 && account.sourceLabel ? [account.sourceLabel] : [],
  );
  const signedIn = window.members.some(({ account }) => account.environments.length > 0);
  return { hubs: [...new Set(hubs)], signedIn };
}

export type ThreadPoolContextSegmentKind = "native" | "handoff" | "missing";

export interface ThreadPoolContextSegment {
  readonly runId: RunId;
  readonly kind: ThreadPoolContextSegmentKind;
}

export interface ThreadPoolContextCoverage {
  readonly totalTurns: number;
  readonly nativeTurns: number;
  readonly handoffTurns: number;
  readonly coveredTurns: number;
  readonly turnsBehind: number;
  readonly segments: ReadonlyArray<ThreadPoolContextSegment>;
}

export interface ThreadQuotaPoolDescriptor {
  readonly key: string;
  readonly title: string;
  readonly groupId: string | null;
}

export type ThreadPoolHistoryRun = Pick<
  OrchestrationV2Run,
  | "id"
  | "status"
  | "startedAt"
  | "providerInstanceId"
  | "modelSelection"
  | "freshContext"
  | "usageLimitsBefore"
  | "usageLimitsAfter"
>;

export interface ThreadQuotaPoolCardItem {
  readonly poolKey: string;
  readonly poolTitle: string;
  readonly providerEntry: ProviderInstanceEntry;
  readonly selectedModel: string | null;
  readonly inThreadHistory: boolean;
  readonly isSelected: boolean;
  readonly contextCoverage: ThreadPoolContextCoverage | null;
}

const ACTIVE_OR_EXECUTED_STATUSES = new Set<OrchestrationV2Run["status"]>([
  "preparing",
  "starting",
  "running",
  "waiting",
  "completed",
  "failed",
  "interrupted",
]);

function hasWindowIdPrefix(
  windows: ReadonlyArray<ServerProviderUsageWindow>,
  prefix: string,
): boolean {
  return windows.some((window) => window.id.startsWith(prefix));
}

export function resolveQuotaPoolDescriptor(
  providerEntry: Pick<
    ProviderInstanceEntry,
    "instanceId" | "driverKind" | "displayName" | "snapshot"
  >,
  model: string | null,
): ThreadQuotaPoolDescriptor {
  const windows = providerEntry.snapshot.usageLimits?.windows ?? [];
  const normalizedModel = model ?? "";
  switch (providerEntry.driverKind) {
    case "cursor": {
      const hasAuto = windows.some((entry) => entry.id === "autoPercentUsed");
      const hasApi = windows.some((entry) => entry.id === "apiPercentUsed");
      if (hasAuto && hasApi && normalizedModel.length > 0) {
        const isCursorModel = /^(auto|default|grok|composer)/i.test(normalizedModel);
        const autoLabel =
          CURSOR_USAGE_WINDOWS.find((entry) => entry.id === "autoPercentUsed")?.label ?? "Auto";
        const apiLabel =
          CURSOR_USAGE_WINDOWS.find((entry) => entry.id === "apiPercentUsed")?.label ?? "API";
        return isCursorModel
          ? {
              key: `${providerEntry.instanceId}:cursor-auto`,
              title: `${providerEntry.displayName} · ${autoLabel}`,
              groupId: "cursor-auto",
            }
          : {
              key: `${providerEntry.instanceId}:cursor-api`,
              title: `${providerEntry.displayName} · ${apiLabel}`,
              groupId: "cursor-api",
            };
      }
      return { key: providerEntry.instanceId, title: providerEntry.displayName, groupId: null };
    }
    case "antigravity": {
      if (/^gemini-.*argon/i.test(normalizedModel) && hasWindowIdPrefix(windows, "gemini-argon-")) {
        return {
          key: `${providerEntry.instanceId}:gemini-argon`,
          // oxlint-disable-next-line t3code/no-untranslated-copy -- model family proper name
          title: `${providerEntry.displayName} · Gemini Argon`,
          groupId: "gemini-argon",
        };
      }
      if (
        /^gemini-.*carbon/i.test(normalizedModel) &&
        hasWindowIdPrefix(windows, "gemini-carbon-")
      ) {
        return {
          key: `${providerEntry.instanceId}:gemini-carbon`,
          // oxlint-disable-next-line t3code/no-untranslated-copy -- model family proper name
          title: `${providerEntry.displayName} · Gemini Carbon`,
          groupId: "gemini-carbon",
        };
      }
      if (
        /^gemini-/i.test(normalizedModel) &&
        windows.some(
          (entry) =>
            entry.id.startsWith("gemini-") &&
            !entry.id.startsWith("gemini-argon-") &&
            !entry.id.startsWith("gemini-carbon-"),
        )
      ) {
        return {
          key: `${providerEntry.instanceId}:gemini`,
          // oxlint-disable-next-line t3code/no-untranslated-copy -- model family proper name
          title: `${providerEntry.displayName} · Gemini`,
          groupId: "gemini",
        };
      }
      if (
        /^claude-/i.test(normalizedModel) &&
        (hasWindowIdPrefix(windows, "claude-") || hasWindowIdPrefix(windows, "3p-"))
      ) {
        return {
          key: `${providerEntry.instanceId}:claude`,
          title: `${providerEntry.displayName} · Claude`,
          groupId: "claude",
        };
      }
      if (
        /^gpt-/i.test(normalizedModel) &&
        (hasWindowIdPrefix(windows, "gpt-") || hasWindowIdPrefix(windows, "3p-"))
      ) {
        return {
          key: `${providerEntry.instanceId}:gpt`,
          // oxlint-disable-next-line t3code/no-untranslated-copy -- model family proper name
          title: `${providerEntry.displayName} · GPT`,
          groupId: "gpt",
        };
      }
      return { key: providerEntry.instanceId, title: providerEntry.displayName, groupId: null };
    }
    case "opencode": {
      if (hasWindowIdPrefix(windows, "go_") && normalizedModel.startsWith("opencode-go/")) {
        return {
          key: `${providerEntry.instanceId}:opencode-go`,
          title: `${providerEntry.displayName} Go`,
          groupId: "opencode-go",
        };
      }
      return { key: providerEntry.instanceId, title: providerEntry.displayName, groupId: null };
    }
    default:
      return { key: providerEntry.instanceId, title: providerEntry.displayName, groupId: null };
  }
}

export function filterDisplayWindowsForPool(
  provider: Pick<ServerProvider, "driver">,
  model: string | null,
  windows: ReadonlyArray<ServerProviderUsageWindow>,
): ReadonlyArray<ServerProviderUsageWindow> {
  if (!model || windows.length === 0) return windows;
  if (provider.driver === "cursor") {
    const hasAuto = windows.some((entry) => entry.id === "autoPercentUsed");
    const hasApi = windows.some((entry) => entry.id === "apiPercentUsed");
    if (hasAuto && hasApi) {
      const isCursorModel = /^(auto|default|grok|composer)/i.test(model);
      const targetId = isCursorModel ? "autoPercentUsed" : "apiPercentUsed";
      return windows.filter((entry) => entry.id === targetId || entry.id === "totalPercentUsed");
    }
  }
  return windows;
}

function computePoolContextCoverage(
  executedRuns: ReadonlyArray<{
    readonly runId: RunId;
    readonly poolKey: string;
    readonly freshContext?: boolean | undefined;
  }>,
  targetPoolKey: string,
): ThreadPoolContextCoverage | null {
  const totalTurns = executedRuns.length;
  if (totalTurns === 0) return null;

  let lastRunIndex = -1;
  let freshResetBoundary = 0;
  for (let index = 0; index < totalTurns; index += 1) {
    const run = executedRuns[index]!;
    if (run.freshContext === true) {
      freshResetBoundary = index;
    }
    if (run.poolKey === targetPoolKey) {
      lastRunIndex = index;
    }
  }

  let nativeTurns = 0;
  let handoffTurns = 0;
  const segments: ThreadPoolContextSegment[] = executedRuns.map((run, index) => {
    if (lastRunIndex === -1 || index > lastRunIndex || index < freshResetBoundary) {
      return { runId: run.runId, kind: "missing" };
    }
    if (run.poolKey === targetPoolKey) {
      nativeTurns += 1;
      return { runId: run.runId, kind: "native" };
    }
    handoffTurns += 1;
    return { runId: run.runId, kind: "handoff" };
  });

  const coveredTurns = nativeTurns + handoffTurns;
  const turnsBehind = lastRunIndex === -1 ? totalTurns : totalTurns - 1 - lastRunIndex;
  return {
    totalTurns,
    nativeTurns,
    handoffTurns,
    coveredTurns,
    turnsBehind,
    segments,
  };
}

export function buildThreadQuotaPoolCards(input: {
  readonly selectedProviderEntry: ProviderInstanceEntry | null;
  readonly selectedModel: string | null;
  readonly providerInstanceEntries: ReadonlyArray<ProviderInstanceEntry>;
  readonly threadRuns: ReadonlyArray<ThreadPoolHistoryRun>;
}): ReadonlyArray<ThreadQuotaPoolCardItem> {
  const entryById = new Map(
    input.providerInstanceEntries.map((entry) => [entry.instanceId, entry] as const),
  );
  const executedRuns: Array<{
    readonly runId: RunId;
    readonly poolKey: string;
    readonly poolTitle: string;
    readonly providerEntry: ProviderInstanceEntry;
    readonly model: string;
    readonly freshContext?: boolean | undefined;
  }> = [];

  for (const run of input.threadRuns) {
    if (run.status === "rolled_back") continue;
    if (run.startedAt === null && !ACTIVE_OR_EXECUTED_STATUSES.has(run.status)) continue;
    if (run.status === "queued") continue;
    const entry = entryById.get(run.modelSelection.instanceId);
    if (!entry) continue;
    const pool = resolveQuotaPoolDescriptor(entry, run.modelSelection.model);
    executedRuns.push({
      runId: run.id,
      poolKey: pool.key,
      poolTitle: pool.title,
      providerEntry: entry,
      model: run.modelSelection.model,
      freshContext: run.freshContext,
    });
  }

  const selectedPool = input.selectedProviderEntry
    ? resolveQuotaPoolDescriptor(input.selectedProviderEntry, input.selectedModel)
    : null;

  const cardsByKey = new Map<
    string,
    {
      poolKey: string;
      poolTitle: string;
      providerEntry: ProviderInstanceEntry;
      selectedModel: string | null;
      inThreadHistory: boolean;
      isSelected: boolean;
    }
  >();

  for (const run of executedRuns) {
    const existing = cardsByKey.get(run.poolKey);
    if (existing) {
      existing.selectedModel = run.model;
    } else {
      cardsByKey.set(run.poolKey, {
        poolKey: run.poolKey,
        poolTitle: run.poolTitle,
        providerEntry: run.providerEntry,
        selectedModel: run.model,
        inThreadHistory: true,
        isSelected: false,
      });
    }
  }

  if (selectedPool && input.selectedProviderEntry) {
    const existing = cardsByKey.get(selectedPool.key);
    if (existing) {
      existing.isSelected = true;
      existing.selectedModel = input.selectedModel;
      existing.providerEntry = input.selectedProviderEntry;
    } else {
      cardsByKey.set(selectedPool.key, {
        poolKey: selectedPool.key,
        poolTitle: selectedPool.title,
        providerEntry: input.selectedProviderEntry,
        selectedModel: input.selectedModel,
        inThreadHistory: false,
        isSelected: true,
      });
    }
  }

  return [...cardsByKey.values()].map((card) => ({
    ...card,
    contextCoverage: computePoolContextCoverage(executedRuns, card.poolKey),
  }));
}
