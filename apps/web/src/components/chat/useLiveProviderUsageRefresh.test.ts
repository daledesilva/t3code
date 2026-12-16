import { EnvironmentId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { providerActivityKey } from "./useLiveProviderUsageRefresh";

const environmentId = EnvironmentId.make("environment-local");
const claude = ProviderInstanceId.make("claudeAgent");
const codex = ProviderInstanceId.make("codex");

function shell(input: {
  readonly id: string;
  readonly itemCount: number;
  readonly instanceId: ProviderInstanceId;
  readonly running: boolean;
}) {
  return {
    environmentId,
    id: ThreadId.make(input.id),
    itemCount: input.itemCount,
    runtime: {
      status: input.running ? ("running" as const) : ("idle" as const),
      activeRunId: input.running ? ("run" as never) : null,
      providerInstanceId: input.instanceId,
      providerName: null,
      lastError: null,
      updatedAt: "2026-11-30T00:00:00.000Z",
    },
  };
}

describe("providerActivityKey", () => {
  it("changes when a running thread on the provider records another item, including subagent threads", () => {
    const before = providerActivityKey(
      [
        shell({ id: "parent", itemCount: 4, instanceId: claude, running: true }),
        shell({ id: "subagent", itemCount: 1, instanceId: claude, running: true }),
      ],
      environmentId,
      claude,
    );
    const afterSubagentWork = providerActivityKey(
      [
        shell({ id: "parent", itemCount: 4, instanceId: claude, running: true }),
        shell({ id: "subagent", itemCount: 2, instanceId: claude, running: true }),
      ],
      environmentId,
      claude,
    );

    expect(before).not.toBe("");
    expect(afterSubagentWork).not.toBe(before);
  });

  it("ignores idle threads and threads running on other providers", () => {
    expect(
      providerActivityKey(
        [
          shell({ id: "idle", itemCount: 9, instanceId: claude, running: false }),
          shell({ id: "other", itemCount: 3, instanceId: codex, running: true }),
        ],
        environmentId,
        claude,
      ),
    ).toBe("");
  });
});
