import {
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  type ServerProvider,
  type ServerProviderUsageLimits,
  type UsageLimitSourceSnapshot,
  UsageLimitSourceId,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import type { ProviderInstanceEntry } from "../../providerInstances";
import {
  buildSubagentQuotaPools,
  countThreadSubagents,
  filterDisplayWindowsForPool,
  poolSources,
  resolveThreadDetailsLimits,
  resolveThreadHttpQuotas,
  threadUsageShareForWindow,
} from "./ThreadDetailsUsage.logic";

const now = Date.parse("2026-10-30T12:00:00.000Z");
const checkedAt = "2026-10-30T11:59:00.000Z";
const claude = ProviderDriverKind.make("claudeAgent");
const codex = ProviderDriverKind.make("codex");
const instanceId = ProviderInstanceId.make("claudeAgent");

function limitsAt(usedPercent: number): ServerProviderUsageLimits {
  return {
    checkedAt,
    windows: [
      {
        id: "five_hour",
        kind: "session",
        label: "Session",
        usedPercent,
        windowDurationMins: 300,
        resetsAt: "2026-10-30T13:17:00.000Z",
      },
    ],
  };
}

const unsupported: ServerProviderUsageLimits = {
  checkedAt,
  windows: [],
  unavailable: { reason: "unsupported" },
};

function claudeInstance(usageLimits: ServerProviderUsageLimits): ServerProvider {
  return {
    instanceId,
    driver: claude,
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: {
      status: "authenticated",
      type: "customEndpoint",
      label: "Custom API endpoint",
      endpoint: "http://127.0.0.1:8317",
    },
    checkedAt,
    models: [],
    slashCommands: [],
    skills: [],
    usageLimits,
  };
}

interface HubAccountInput {
  readonly id: string;
  readonly driver?: ProviderDriverKind;
  readonly models?: readonly string[];
  readonly limits: ServerProviderUsageLimits;
}

function hub(
  label: string,
  accounts: readonly HubAccountInput[],
  origin = "http://127.0.0.1:8317",
): UsageLimitSourceSnapshot {
  return {
    id: UsageLimitSourceId.make(label),
    kind: "cliproxy",
    label,
    origin,
    checkedAt,
    accounts: accounts.map((account) => ({
      id: account.id,
      driver: account.driver ?? claude,
      ...(account.models ? { models: account.models } : {}),
      usageLimits: account.limits,
    })),
  };
}

function shown(
  own: ServerProviderUsageLimits,
  sources: readonly UsageLimitSourceSnapshot[],
  model: string | null,
) {
  const resolved = resolveThreadDetailsLimits(
    instanceId,
    model,
    [claudeInstance(own)],
    sources,
    now,
  );
  if (resolved?.kind !== "pool") return resolved;
  return {
    kind: resolved.kind,
    rows: resolved.windows.map((window) => ({
      label: window.label,
      left: window.remainingPercent,
      accounts: window.members.length,
      from: poolSources(window),
    })),
  };
}

describe("resolveThreadDetailsLimits", () => {
  it("keeps an instance's failed reading instead of a hub it is not sent to", () => {
    const failed: ServerProviderUsageLimits = {
      checkedAt,
      windows: [],
      unavailable: { reason: "probeFailed" },
    };
    const direct = { ...claudeInstance(failed), auth: { status: "authenticated" as const } };
    const elsewhere = claudeInstance(unsupported);
    const readableHub = hub("Hub", [{ id: "a.json", limits: limitsAt(20) }]);
    const otherHub = hub("Other", [{ id: "a.json", limits: limitsAt(20) }], "http://hub");
    expect(resolveThreadDetailsLimits(instanceId, null, [direct], [readableHub], now)).toEqual({
      kind: "instance",
      limits: failed,
    });
    expect(resolveThreadDetailsLimits(instanceId, null, [elsewhere], [otherHub], now)).toEqual({
      kind: "instance",
      limits: unsupported,
    });
  });

  it("pools only the accounts the hub routes the model to, even of another driver", () => {
    const sources = [
      hub("Hub", [
        { id: "a.json", models: ["claude-opus-5-5"], limits: limitsAt(10) },
        { id: "c.json", driver: codex, models: ["gpt-5.6-sol"], limits: limitsAt(30) },
      ]),
    ];
    expect(shown(unsupported, sources, "gpt-5.6-sol[1m]")).toEqual({
      kind: "pool",
      rows: [{ label: "Session", left: 70, accounts: 1, from: { hubs: ["Hub"], signedIn: false } }],
    });
  });
});

describe("resolveThreadHttpQuotas", () => {
  it("shows only the quota accounts bound to the thread's provider instance", () => {
    const window = { id: "monthly", kind: "monthly", label: "Monthly", usedPercent: 35 } as const;
    const source: UsageLimitSourceSnapshot = {
      id: UsageLimitSourceId.make("quota"),
      kind: "http",
      label: "Quota server",
      checkedAt,
      accounts: [],
      quotaAccounts: [
        { id: "bound", label: "Work plan", providerInstanceId: instanceId, windows: [window] },
        { id: "unbound", label: "Unbound", windows: [window] },
        {
          id: "other",
          label: "Other plan",
          providerInstanceId: ProviderInstanceId.make("other"),
          windows: [window],
        },
      ],
    };
    expect(
      resolveThreadHttpQuotas(instanceId, [source]).map((quota) => quota.accountLabel),
    ).toEqual(["Work plan"]);
    expect(resolveThreadHttpQuotas(null, [source])).toEqual([]);
  });
});

describe("filterDisplayWindowsForPool", () => {
  it("keeps only the pool's own Cursor bucket and drops Overall when Cursor Models and Other Models both exist", () => {
    const cursorWindows = [
      { id: "totalPercentUsed", kind: "monthly", label: "Overall", usedPercent: 10 },
      { id: "autoPercentUsed", kind: "monthly", label: "Cursor Models", usedPercent: 5 },
      { id: "apiPercentUsed", kind: "monthly", label: "Other Models", usedPercent: 20 },
    ] as const;

    expect(
      filterDisplayWindowsForPool(
        { driver: ProviderDriverKind.make("cursor") },
        "grok-4.7",
        cursorWindows,
      ).map((w) => w.id),
    ).toEqual(["autoPercentUsed"]);

    expect(
      filterDisplayWindowsForPool(
        { driver: ProviderDriverKind.make("cursor") },
        "claude-opus-5-5",
        cursorWindows,
      ).map((w) => w.id),
    ).toEqual(["apiPercentUsed"]);
  });

  it("filters model-scoped Claude windows, hides Codex individual credit cap alongside plan windows, and sorts by window kind", () => {
    const claudeWindows = [
      { id: "seven_day_sonnet", kind: "weekly", label: "Weekly · Sonnet", usedPercent: 30 },
      { id: "seven_day", kind: "weekly", label: "Weekly", usedPercent: 40 },
      { id: "five_hour", kind: "session", label: "Session", usedPercent: 15 },
    ] as const;

    expect(
      filterDisplayWindowsForPool({ driver: claude }, "claude-opus-5-5", claudeWindows).map(
        (w) => w.id,
      ),
    ).toEqual(["five_hour", "seven_day"]);

    expect(
      filterDisplayWindowsForPool({ driver: claude }, "claude-sonnet-5-5", claudeWindows).map(
        (w) => w.id,
      ),
    ).toEqual(["five_hour", "seven_day_sonnet", "seven_day"]);

    const codexWindows = [
      { id: "individual", kind: "monthly", label: "Monthly credit limit", usedPercent: 5 },
      { id: "secondary", kind: "weekly", label: "Weekly", usedPercent: 50 },
      { id: "primary", kind: "session", label: "Session", usedPercent: 20 },
    ] as const;

    expect(
      filterDisplayWindowsForPool({ driver: codex }, "gpt-5.4", codexWindows).map((w) => w.id),
    ).toEqual(["primary", "secondary"]);
  });
});

describe("threadUsageShareForWindow", () => {
  it("counts only this instance's window in its current period", () => {
    const window = { id: "five_hour", resetsAt: "2026-10-30T13:17:00.000Z" };
    const entry = (providerInstanceId: ProviderInstanceId, resetsAt: string) => ({
      providerInstanceId,
      id: "five_hour",
      resetsAt,
      usedPercent: 4,
      childThreadsUsedPercent: 1,
    });
    const share = threadUsageShareForWindow(instanceId, window, [
      {
        usageShare: {
          nativeSubagentFraction: 0.25,
          windows: [
            entry(instanceId, "2026-10-30T13:17:00.400Z"),
            entry(instanceId, "2026-10-30T08:17:00.000Z"),
            entry(ProviderInstanceId.make("claudeWork"), "2026-10-30T13:17:00.000Z"),
          ],
        },
      },
      {},
    ]);
    expect(share).toEqual({ thread: 3, subagents: 2 });
  });
});

describe("buildSubagentQuotaPools", () => {
  it("lists every pool a native subagent or subagent thread spent", () => {
    const entry = (instance: string, driver: typeof claude) =>
      ({
        instanceId: ProviderInstanceId.make(instance),
        driverKind: driver,
        displayName: instance,
        snapshot: { usageLimits: undefined },
      }) as unknown as ProviderInstanceEntry;
    const share = (
      providerInstanceId: string,
      model: string,
      usedPercent: number,
      childThreadsUsedPercent: number,
    ) => ({
      providerInstanceId: ProviderInstanceId.make(providerInstanceId),
      id: "primary",
      model,
      usedPercent,
      childThreadsUsedPercent,
    });
    const pools = buildSubagentQuotaPools({
      providerInstanceEntries: [
        entry("claudeAgent", claude),
        entry("claudeWork", claude),
        entry("codex", codex),
      ],
      threadRuns: [
        {
          status: "completed",
          usageShare: {
            nativeSubagentFraction: 0.25,
            windows: [share("claudeAgent", "claude-opus-5-5", 4, 0)],
          },
        },
        {
          status: "completed",
          usageShare: {
            windows: [
              share("claudeWork", "claude-opus-5-5", 5, 0),
              share("codex", "gpt-6-astra", 0, 2),
            ],
          },
        },
        {
          status: "rolled_back",
          usageShare: { windows: [share("claudeWork", "claude-opus-5-5", 0, 3)] },
        },
      ],
    });
    expect(pools.map((pool) => [pool.poolKey, pool.selectedModel])).toEqual([
      ["claudeAgent", "claude-opus-5-5"],
      ["codex", "gpt-6-astra"],
    ]);
  });
});

describe("countThreadSubagents", () => {
  it("excludes subagents from rolled-back runs", () => {
    const keptRun = RunId.make("run-kept");
    const rolledBackRun = RunId.make("run-rolled-back");
    expect(
      countThreadSubagents({
        runs: [
          { id: keptRun, status: "completed" },
          { id: rolledBackRun, status: "rolled_back" },
        ],
        subagents: [{ runId: keptRun }, { runId: null }, { runId: rolledBackRun }],
      }),
    ).toBe(2);
    expect(countThreadSubagents(null)).toBe(0);
  });
});
