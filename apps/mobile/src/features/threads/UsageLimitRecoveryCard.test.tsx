import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId } from "@t3tools/contracts";
import {
  CHATGPT_USAGE_LIMIT_CODE,
  CHATGPT_WORKSPACE_USAGE_LIMIT_CODE,
} from "@t3tools/shared/usageLimits";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vite-plus/test";

type ButtonProps = { label: string; disabled?: boolean; onPress: () => void };

vi.mock("react-native", () => ({
  Linking: { openURL: vi.fn() },
  Pressable: ({ children, disabled, onPress }: ButtonProps & { children: ReactNode }) => (
    <button type="button" disabled={disabled} onClick={onPress}>
      {children}
    </button>
  ),
  View: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
vi.mock("expo-clipboard", () => ({ setStringAsync: vi.fn() }));
vi.mock("../../components/ProviderIcon", () => ({ ProviderIcon: () => null }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children: ReactNode }) => <span>{children}</span>,
}));
vi.mock("../../components/ui/Button", () => ({
  Button: ({ label, disabled, onPress }: ButtonProps) => (
    <button type="button" disabled={disabled} onClick={onPress}>
      {label}
    </button>
  ),
}));
vi.mock("../../state/threads", () => ({ threadEnvironment: { updateMetadata: {} } }));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => vi.fn() }));

import { UsageLimitRecoveryCard } from "./UsageLimitRecoveryCard";

const DAY_MS = 24 * 60 * 60 * 1000;

function failedThread(
  resetAt: string | null,
  lastErrorCode?: string,
  lastErrorClass = "usage_limit",
): EnvironmentThreadShell {
  return {
    id: "thread-1",
    updatedAt: new Date(0).toISOString(),
    snoozedUntil: null,
    latestRun: { runId: "run-1", completedAt: new Date(0).toISOString() },
    limitRecovery: null,
    runtime: { status: "failed", lastErrorClass, lastErrorCode, usageLimitResetAt: resetAt },
  } as unknown as EnvironmentThreadShell;
}

describe("UsageLimitRecoveryCard", () => {
  // Older servers report ChatGPT sharing limits as provider errors and may store a reset.
  it.each([
    [CHATGPT_USAGE_LIMIT_CODE, "usage_limit", null, ["Manage usage"]],
    [CHATGPT_WORKSPACE_USAGE_LIMIT_CODE, "usage_limit", null, ["Copy request for admin"]],
    [
      CHATGPT_USAGE_LIMIT_CODE,
      "usage_limit",
      new Date(DAY_MS).toISOString(),
      ["Manage usage", "Resume at reset", "Snooze until reset"],
    ],
  ])("shows one ChatGPT notice for %s (%s, reset %s)", (code, errorClass, resetAt, actions) => {
    using _timers = { [Symbol.dispose]: () => vi.useRealTimers() };
    vi.useFakeTimers({ now: 0 });
    const container = document.createElement("div");
    const root = createRoot(container);
    using _root = { [Symbol.dispose]: () => act(() => root.unmount()) };
    act(() =>
      root.render(
        <UsageLimitRecoveryCard
          thread={failedThread(resetAt, code, errorClass)}
          environmentId={"env-1" as EnvironmentId}
        />,
      ),
    );
    expect(container.textContent).toContain("ChatGPT usage limit reached");
    expect(container.textContent).not.toContain("did not report a reset time");
    expect([...container.querySelectorAll("button")].map((button) => button.textContent)).toEqual(
      actions,
    );
  });

  it("hides the stopped-run recovery card when the thread switches to a model in another usage pool", () => {
    const container = document.createElement("div");
    const root = createRoot(container);
    using _root = { [Symbol.dispose]: () => act(() => root.unmount()) };
    const thread = {
      ...failedThread(new Date(DAY_MS).toISOString()),
      modelSelection: { instanceId: "antigravity", model: "claude-sonnet-4-6" },
    } as unknown as EnvironmentThreadShell;
    act(() =>
      root.render(
        <UsageLimitRecoveryCard
          thread={thread}
          environmentId={"env-1" as EnvironmentId}
          limitedModelSelection={
            {
              instanceId: "antigravity",
              model: "gemini-2.5-pro",
            } as EnvironmentThreadShell["modelSelection"]
          }
          providers={[
            {
              instanceId: "antigravity",
              driver: "antigravity",
              displayName: "Antigravity",
              enabled: true,
              status: "ready",
              available: true,
              installed: true,
              version: null,
              auth: { status: "authenticated" },
              models: [],
              slashCommands: [],
              skills: [],
              supportsManualCompaction: true,
              supportedRuntimeModes: ["full-access"],
            } as never,
          ]}
        />,
      ),
    );
    expect(container.textContent).toBe("");
  });

  it("shows a proactive usage-limit notice without recovery buttons when the selected model is exhausted", () => {
    const container = document.createElement("div");
    const root = createRoot(container);
    using _root = { [Symbol.dispose]: () => act(() => root.unmount()) };
    const thread = {
      id: "thread-1",
      updatedAt: new Date(0).toISOString(),
      snoozedUntil: null,
      latestRun: null,
      limitRecovery: null,
      runtime: null,
      modelSelection: { instanceId: "antigravity", model: "gemini-2.5-pro" },
    } as unknown as EnvironmentThreadShell;
    act(() =>
      root.render(
        <UsageLimitRecoveryCard
          thread={thread}
          environmentId={"env-1" as EnvironmentId}
          providers={[
            {
              instanceId: "antigravity",
              driver: "antigravity",
              displayName: "Antigravity",
              enabled: true,
              status: "ready",
              available: true,
              installed: true,
              version: null,
              auth: { status: "authenticated" },
              models: [
                {
                  slug: "gemini-2.5-pro",
                  name: "Gemini 2.5 Pro",
                  isCustom: false,
                  capabilities: null,
                },
              ],
              slashCommands: [],
              skills: [],
              supportsManualCompaction: true,
              supportedRuntimeModes: ["full-access"],
              usageLimits: {
                checkedAt: "1970-01-01T00:00:00.000Z",
                windows: [
                  {
                    id: "gemini",
                    kind: "weekly",
                    label: "Gemini",
                    usedPercent: 100,
                    resetsAt: "1970-01-02T00:00:00.000Z",
                  },
                ],
              },
            } as never,
          ]}
        />,
      ),
    );
    expect(container.textContent).toContain("Usage limit reached for Gemini 2.5 Pro.");
    expect(container.querySelectorAll("button")).toHaveLength(0);
  });
});
