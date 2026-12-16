import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  type ProviderMcpServer,
  type ProviderRuntimeModeLimit,
  type ServerProvider,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import type { ProviderInstanceEntry } from "../../providerInstances";
import { ThreadDetailsModelCard, ThreadDetailsPoolCardList } from "./ThreadDetailsModelCard";

function makeProvider(overrides?: Partial<ServerProvider>): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make("claudeAgent"),
    driver: ProviderDriverKind.make("claudeAgent"),
    displayName: "Claude",
    enabled: true,
    installed: true,
    version: "2.1.311",
    status: "ready",
    auth: {
      status: "authenticated",
      label: "Claude Max",
      email: "dev@example.com",
    },
    checkedAt: "2026-11-28T12:00:00.000Z",
    models: [
      {
        slug: "claude-opus-5-5",
        name: "Claude Opus 5.5",
        isCustom: false,
        capabilities: null,
      },
      {
        slug: "claude-sonnet-5-5",
        name: "Claude Sonnet 5.5",
        isCustom: false,
        capabilities: null,
      },
    ],
    slashCommands: Array.from({ length: 12 }, (_, index) => ({
      name: index === 0 ? "review" : `cmd-${index}`,
    })),
    skills: [
      {
        name: "test-t3-app",
        path: "/repo/.agents/skills/test-t3-app/SKILL.md",
        enabled: true,
      },
    ],
    usageLimits: {
      checkedAt: "2026-11-28T12:00:00.000Z",
      windows: [
        {
          id: "session",
          kind: "session",
          label: "5h session",
          usedPercent: 35,
          resetsAt: "2026-11-28T15:00:00.000Z",
          windowDurationMins: 300,
        },
        {
          id: "weekly",
          kind: "weekly",
          label: "Weekly",
          usedPercent: 60,
          resetsAt: "2026-12-03T00:00:00.000Z",
          windowDurationMins: 10080,
        },
      ],
    },
    ...overrides,
  };
}

const ENVIRONMENT_ID = EnvironmentId.make("environment-local");

function makeEntry(provider: ServerProvider): ProviderInstanceEntry {
  return {
    instanceId: provider.instanceId,
    driverKind: provider.driver,
    displayName: provider.displayName ?? "Claude",
    snapshot: provider,
  } as ProviderInstanceEntry;
}

describe("ThreadDetailsModelCard", () => {
  it("collapses model details by default, expands on click, and renders Usage with thread and sub-agent shares plus collapsible MCP, Skills, and Commands", async () => {
    const provider = makeProvider();
    const mcpServers: ProviderMcpServer[] = [
      {
        name: "github",
        scope: "provider",
        status: "configured",
        source: "~/.claude.json",
        transport: "http",
        enabled: true,
      },
      {
        name: "disabled-mcp",
        scope: "provider",
        status: "disabled",
        source: "~/.claude.json",
        transport: "stdio",
        enabled: false,
      },
      {
        name: "repo-postgres",
        scope: "repo",
        status: "configured",
        source: ".mcp.json",
        transport: "stdio",
        enabled: true,
      },
    ];
    const runtimeModeLimits: ProviderRuntimeModeLimit[] = [
      { mode: "auto", reason: "managed-settings" },
      { mode: "full-access", reason: "project-settings" },
    ];

    await using _screen = await render(
      <ThreadDetailsModelCard
        environmentId={ENVIRONMENT_ID}
        providerEntry={makeEntry(provider)}
        selectedModel="claude-opus-5-5"
        providers={[provider]}
        sources={[]}
        threadRuns={[
          {
            // An earlier 5h period no longer counts toward the session bar, but still counts weekly.
            modelSelection: { instanceId: provider.instanceId, model: "claude-opus-5-5" },
            usageShare: {
              windows: [
                {
                  providerInstanceId: provider.instanceId,
                  id: "session",
                  resetsAt: "2026-11-28T09:00:00.000Z",
                  usedPercent: 5,
                  childThreadsUsedPercent: 0,
                },
                {
                  providerInstanceId: provider.instanceId,
                  id: "weekly",
                  resetsAt: "2026-12-03T00:00:00.000Z",
                  usedPercent: 2,
                  childThreadsUsedPercent: 0,
                },
              ],
            },
          },
          {
            // Half of this run's own share went to native sub-agents, plus a sub-agent thread's share.
            modelSelection: { instanceId: provider.instanceId, model: "claude-opus-5-5" },
            usageShare: {
              nativeSubagentFraction: 0.5,
              windows: [
                {
                  providerInstanceId: provider.instanceId,
                  id: "session",
                  resetsAt: "2026-11-28T15:00:00.000Z",
                  usedPercent: 8,
                  childThreadsUsedPercent: 2,
                },
                {
                  providerInstanceId: provider.instanceId,
                  id: "weekly",
                  resetsAt: "2026-12-03T00:00:00.000Z",
                  usedPercent: 3,
                  childThreadsUsedPercent: 0,
                },
              ],
            },
          },
        ]}
        isServerThread={true}
        isEditingQueuedRun={true}
        subagentCount={2}
        mcpServers={mcpServers}
        runtimeModeLimits={runtimeModeLimits}
        cwd="/repo"
      />,
    );

    // Collapsed header shows pool title + Queued edit badge, not auth/version
    await expect.element(page.getByText("Claude", { exact: true })).toBeVisible();
    await expect.element(page.getByText("Queued edit")).toBeVisible();
    await expect.element(page.getByText("Claude Max")).not.toBeInTheDocument();

    // Expand header -> reveals selected model, provider, version, auth (with blurred email), and provider-level restriction
    await page.getByRole("button", { name: /Pool details: Claude/ }).click();
    await expect.element(page.getByText("Claude Opus 5.5")).toBeVisible();
    await expect.element(page.getByText("Claude Max")).toBeVisible();
    await expect.element(page.getByText("Version 2.1.311")).toBeVisible();
    await expect.element(page.getByText("dev@example.com")).not.toBeInTheDocument();
    await page.getByRole("button", { name: "Toggle account email visibility" }).click();
    await expect.element(page.getByText("dev@example.com")).toBeVisible();
    await expect.element(page.getByText("Auto restricted")).toBeVisible();
    await expect.element(page.getByText("Full access restricted")).not.toBeInTheDocument();

    // Usage section shows header summary + Session and Weekly bars with thread and sub-agent shares (no Thread breakdown)
    await expect.element(page.getByText("5h 65% · 7d 40%")).toBeVisible();
    await expect.element(page.getByText("Thread breakdown")).not.toBeInTheDocument();
    await expect.element(page.getByTestId("model-card-usage-bar-thread")).not.toBeInTheDocument();
    await expect.element(page.getByTestId("model-card-usage-delta-session")).toHaveStyle({
      left: "65%",
      width: "4%",
    });
    await expect.element(page.getByTestId("model-card-usage-subagents-session")).toHaveStyle({
      left: "69%",
      width: "6%",
    });
    await expect.element(page.getByTestId("model-card-usage-delta-weekly")).toHaveStyle({
      left: "40%",
      width: "3.5%",
    });
    await expect.element(page.getByTestId("model-card-usage-subagents-weekly")).toHaveStyle({
      left: "43.5%",
      width: "1.5%",
    });

    // The Subagents section lists the pool again with only the subagents' part of each bar
    const subagents = page.getByTestId("thread-details-subagents");
    await subagents.getByRole("button", { name: /Subagents/ }).click();
    await expect.element(subagents.getByText("2", { exact: true })).toBeVisible();
    await expect
      .element(subagents.getByTestId("model-card-usage-subagents-session"))
      .toHaveStyle({ left: "65%", width: "6%" });
    await expect
      .element(subagents.getByTestId("model-card-usage-delta-session"))
      .not.toBeInTheDocument();

    // Expand MCP servers (shows enabled/total when some are disabled) and combined Skills · Commands section
    await expect.element(page.getByText("1 / 2")).toBeVisible();
    await page.getByRole("button", { name: /MCP servers/ }).click();
    await expect.element(page.getByText("github")).toBeVisible();
    await expect.element(page.getByText("repo-postgres")).not.toBeInTheDocument();

    await expect.element(page.getByText("1 · 12")).toBeVisible();
    await page.getByRole("button", { name: /Skills · Commands/ }).click();
    await expect.element(page.getByText("$test-t3-app")).toBeVisible();
    await expect.element(page.getByText("/review")).toBeVisible();
    await expect.element(page.getByText("/cmd-11")).toBeVisible();
    await expect
      .element(page.getByRole("button", { name: /Show .* more/ }))
      .not.toBeInTheDocument();
  });

  it("hides empty MCP, Skills, and Commands sections and offers Sign in when unauthenticated", async () => {
    const onOpenProviderSetup = vi.fn();
    const provider = makeProvider({
      auth: { status: "unauthenticated" },
      setup: { canAuthenticate: true, canInstall: false },
      usageLimits: undefined,
      skills: [],
      slashCommands: [],
    });

    await using _screen = await render(
      <ThreadDetailsModelCard
        environmentId={ENVIRONMENT_ID}
        providerEntry={makeEntry(provider)}
        selectedModel="claude-opus-5-5"
        providers={[provider]}
        sources={[]}
        threadRuns={[]}
        isServerThread={false}
        isEditingQueuedRun={false}
        mcpServers={[]}
        runtimeModeLimits={[]}
        cwd="/repo"
        onOpenProviderSetup={onOpenProviderSetup}
      />,
    );

    // Unauthenticated auto-expands header so Sign in is immediately reachable
    await expect.element(page.getByText("Signed out")).toBeVisible();
    await page.getByRole("button", { name: "Sign in" }).click();
    expect(onOpenProviderSetup).toHaveBeenCalledWith(provider.instanceId);

    // Empty sections are hidden
    await expect.element(page.getByRole("button", { name: /MCP servers/ })).not.toBeInTheDocument();
    await expect.element(page.getByRole("button", { name: /Skills/ })).not.toBeInTheDocument();
    await expect.element(page.getByRole("button", { name: /Commands/ })).not.toBeInTheDocument();
    await expect.element(page.getByRole("button", { name: /Usage/ })).not.toBeInTheDocument();
  });

  it("merges models sharing a quota pool into one panel and combines all non-selected history pools into one collapsible card", async () => {
    const claude = makeProvider();
    const codex = makeProvider({
      instanceId: ProviderInstanceId.make("codex"),
      driver: ProviderDriverKind.make("codex"),
      displayName: "Codex",
      models: [{ slug: "gpt-5.4", name: "GPT-5.4", isCustom: false, capabilities: null }],
    });
    const cursor = makeProvider({
      instanceId: ProviderInstanceId.make("cursor"),
      driver: ProviderDriverKind.make("cursor"),
      displayName: "Cursor",
      auth: {
        status: "authenticated",
        label: "Cursor account",
        email: "cursor@example.com",
      },
      models: [
        { slug: "grok-4.7", name: "Grok 4.7", isCustom: false, capabilities: null },
        { slug: "claude-opus-5-5", name: "Claude Opus 5.5", isCustom: false, capabilities: null },
      ],
      usageLimits: {
        checkedAt: "2026-11-28T12:00:00.000Z",
        windows: [
          {
            id: "totalPercentUsed",
            kind: "monthly",
            label: "Overall",
            usedPercent: 10,
            resetsAt: "2026-12-28T00:00:00.000Z",
            windowDurationMins: 43200,
          },
          {
            id: "autoPercentUsed",
            kind: "monthly",
            label: "Cursor Models",
            usedPercent: 0,
            resetsAt: "2026-12-28T00:00:00.000Z",
            windowDurationMins: 43200,
          },
          {
            id: "apiPercentUsed",
            kind: "monthly",
            label: "Other Models",
            usedPercent: 0,
            resetsAt: "2026-12-28T00:00:00.000Z",
            windowDurationMins: 43200,
          },
        ],
      },
    });
    const entries = [makeEntry(claude), makeEntry(codex), makeEntry(cursor)];
    const mcpServers: ProviderMcpServer[] = [
      {
        name: "github",
        scope: "provider",
        status: "configured",
        source: "~/.claude.json",
        transport: "http",
        enabled: true,
      },
    ];

    // Two Claude models (Sonnet in history, Opus selected) share the only pool in history -> render ONLY the Selected card (no Other token pools card)
    await using samePool = await render(
      <ThreadDetailsPoolCardList
        environmentId={ENVIRONMENT_ID}
        providerEntry={entries[0]!}
        selectedModel="claude-opus-5-5"
        providers={[claude, codex, cursor]}
        providerInstanceEntries={entries}
        sources={[]}
        threadRuns={[
          {
            id: RunId.make("run-1"),
            status: "completed",
            startedAt: DateTime.makeUnsafe("2026-11-28T11:00:00.000Z"),
            providerInstanceId: claude.instanceId,
            modelSelection: { instanceId: claude.instanceId, model: "claude-sonnet-5-5" },
          },
        ]}
        isServerThread={true}
        isEditingQueuedRun={false}
        mcpServers={mcpServers}
        runtimeModeLimits={[]}
        cwd="/repo"
      />,
    );
    const samePoolCards = () => [...document.querySelectorAll("[data-thread-details-model-card]")];
    await expect.poll(() => samePoolCards().length).toBe(1);
    expect(samePoolCards()[0]?.textContent).toContain("Claude");
    expect(samePoolCards()[0]?.textContent).not.toContain("Other token pools");
    expect(samePoolCards()[0]?.textContent).not.toContain("Thread history");
    await expect.element(page.getByTestId("model-card-context-buildup")).not.toBeInTheDocument();
    await samePool.unmount();

    // Selected pool (Claude) + another pool (Codex) in history -> BOTH cards render, and Claude appears in both
    await using selectedPlusOther = await render(
      <ThreadDetailsPoolCardList
        environmentId={ENVIRONMENT_ID}
        providerEntry={entries[0]!}
        selectedModel="claude-opus-5-5"
        providers={[claude, codex, cursor]}
        providerInstanceEntries={entries}
        sources={[]}
        threadRuns={[
          {
            id: RunId.make("run-1"),
            status: "completed",
            startedAt: DateTime.makeUnsafe("2026-11-28T10:30:00.000Z"),
            providerInstanceId: codex.instanceId,
            modelSelection: { instanceId: codex.instanceId, model: "gpt-5.4" },
          },
          {
            id: RunId.make("run-2"),
            status: "completed",
            startedAt: DateTime.makeUnsafe("2026-11-28T11:00:00.000Z"),
            providerInstanceId: claude.instanceId,
            modelSelection: { instanceId: claude.instanceId, model: "claude-sonnet-5-5" },
          },
        ]}
        isServerThread={true}
        isEditingQueuedRun={false}
        mcpServers={mcpServers}
        runtimeModeLimits={[]}
        cwd="/repo"
      />,
    );
    const mixedCards = () => [...document.querySelectorAll("[data-thread-details-model-card]")];
    await expect.poll(() => mixedCards().length).toBe(2);
    expect(mixedCards()[0]?.textContent).toContain("Other token pools");
    expect(mixedCards()[0]?.querySelector('[data-testid="other-pools-count"]')?.textContent).toBe(
      "2",
    );
    expect(mixedCards()[0]?.textContent).toContain("Thread history");
    expect(mixedCards()[1]?.textContent).toContain("Claude");
    expect(mixedCards()[1]?.textContent).toContain("Selected model");
    await selectedPlusOther.unmount();

    // Two Cursor pools + Claude in history while Codex is selected -> ONLY TWO cards total: Selected Codex + ONE combined Other token pools (3) card
    await using combinedPools = await render(
      <ThreadDetailsPoolCardList
        environmentId={ENVIRONMENT_ID}
        providerEntry={entries[1]!}
        selectedModel="gpt-5.4"
        providers={[claude, codex, cursor]}
        providerInstanceEntries={entries}
        sources={[]}
        threadRuns={[
          {
            id: RunId.make("run-1"),
            status: "completed",
            startedAt: DateTime.makeUnsafe("2026-11-28T10:00:00.000Z"),
            providerInstanceId: cursor.instanceId,
            modelSelection: { instanceId: cursor.instanceId, model: "grok-4.7" },
          },
          {
            id: RunId.make("run-2"),
            status: "completed",
            startedAt: DateTime.makeUnsafe("2026-11-28T10:30:00.000Z"),
            providerInstanceId: cursor.instanceId,
            modelSelection: { instanceId: cursor.instanceId, model: "claude-opus-5-5" },
          },
          {
            id: RunId.make("run-3"),
            status: "completed",
            startedAt: DateTime.makeUnsafe("2026-11-28T11:00:00.000Z"),
            providerInstanceId: claude.instanceId,
            modelSelection: { instanceId: claude.instanceId, model: "claude-sonnet-5-5" },
          },
        ]}
        isServerThread={true}
        isEditingQueuedRun={false}
        mcpServers={mcpServers}
        runtimeModeLimits={[]}
        cwd="/repo"
      />,
    );

    const cards = () => [...document.querySelectorAll("[data-thread-details-model-card]")];
    await expect.poll(() => cards().length).toBe(2);
    const [otherPoolsCard, selectedCard] = cards();
    expect(selectedCard?.textContent).toContain("Codex");
    expect(selectedCard?.textContent).toContain("Selected model");
    expect(selectedCard?.getAttribute("data-collapsed")).toBeNull();

    // Collapsed Other token pools card shows title, trailing count next to chevron, unique provider icons, and Thread history chip
    expect(otherPoolsCard?.getAttribute("data-collapsed")).toBe("true");
    expect(otherPoolsCard?.textContent).toContain("Other token pools");
    expect(otherPoolsCard?.textContent).not.toContain("Other token pools (");
    expect(otherPoolsCard?.querySelector('[data-testid="other-pools-count"]')?.textContent).toBe(
      "3",
    );
    expect(otherPoolsCard?.textContent).toContain("Thread history");
    expect(
      otherPoolsCard?.querySelectorAll('[data-testid="other-pools-provider-icons"] > *').length,
    ).toBe(2);

    // Expand the combined card -> leaves the Selected card open, renders non-collapsible "<Pool> Usage" sections without account info or summary
    await page.getByRole("button", { name: "Show other token pools (3)" }).click();

    await expect.poll(() => cards()[0]?.getAttribute("data-collapsed") ?? null).toBeNull();
    expect(cards()[1]?.getAttribute("data-collapsed")).toBeNull();
    const expandedOther = cards()[0]!;
    expect(expandedOther.textContent).toContain("Cursor · Cursor Models Usage");
    expect(expandedOther.textContent).toContain("Cursor · Other Models Usage");
    expect(expandedOther.textContent).toContain("Claude Usage");
    expect(expandedOther.textContent).not.toContain("30d 100%");
    expect(expandedOther.textContent).not.toContain("Cursor account");
    expect(expandedOther.textContent).not.toContain("Claude Max");
    expect(expandedOther.textContent).not.toContain("MCP servers");
    expect(expandedOther.textContent).not.toContain("Skills · Commands");
    expect(expandedOther.textContent).not.toContain("Overall");
    expect(expandedOther.querySelector('[data-testid="model-card-context-buildup"]')).toBeNull();

    // Cursor sections show only their pool's single Monthly bar (not Overall or Other Models)
    const cursorApiSection = expandedOther.querySelector(
      '[data-other-pool-section="cursor:cursor-api"]',
    );
    expect(cursorApiSection?.textContent).toContain("Monthly");
    expect(
      cursorApiSection?.querySelector('[data-testid="model-card-usage-bar-apiPercentUsed"]'),
    ).not.toBeNull();
    expect(
      cursorApiSection?.querySelector('[data-testid="model-card-usage-bar-totalPercentUsed"]'),
    ).toBeNull();
    // Sub-sections are not individually collapsible buttons
    expect(cursorApiSection?.querySelector("button")).toBeNull();

    // Clicking the card header collapses it back without touching the Selected card
    await page.getByRole("button", { name: "Hide other token pools (3)" }).click();
    await expect.poll(() => cards()[0]?.getAttribute("data-collapsed")).toBe("true");
    expect(cards()[1]?.getAttribute("data-collapsed")).toBeNull();
    await combinedPools.unmount();
  });

  it("shows Antigravity's usage windows instead of an app button", async () => {
    const antigravity = makeProvider({
      instanceId: ProviderInstanceId.make("antigravity"),
      driver: ProviderDriverKind.make("antigravity"),
      displayName: "Antigravity",
      models: [
        { slug: "gemini-4-neon", name: "Gemini 4 Neon", isCustom: false, capabilities: null },
      ],
    });
    await using screen = await render(
      <ThreadDetailsModelCard
        environmentId={ENVIRONMENT_ID}
        providerEntry={makeEntry(antigravity)}
        selectedModel="gemini-4-neon"
        providers={[antigravity]}
        sources={[]}
        threadRuns={[]}
        isServerThread={true}
        isEditingQueuedRun={false}
        mcpServers={[]}
        runtimeModeLimits={[]}
        cwd="/repo"
      />,
    );

    await expect.element(page.getByRole("button", { name: /^Usage/ })).toBeVisible();
    await expect.element(page.getByTestId("model-card-usage-open-app")).not.toBeInTheDocument();
    await expect
      .element(page.getByText("Antigravity doesn't expose usage limits."))
      .not.toBeInTheDocument();
    await screen.unmount();
  });

  it("shows a See <provider> app button when a provider with a desktop app does not expose usage limits, and Unknown for CLI-only providers", async () => {
    const openExternal = vi.fn(async () => true);
    const originalDesktopBridge = window.desktopBridge;
    window.desktopBridge = Object.assign({}, originalDesktopBridge, {
      openExternal,
    }) as NonNullable<typeof window.desktopBridge>;

    const kiro = makeProvider({
      instanceId: ProviderInstanceId.make("kiro"),
      driver: ProviderDriverKind.make("kiro"),
      displayName: "Kiro",
      usageLimits: undefined,
      models: [{ slug: "kiro-model", name: "Kiro Model", isCustom: false, capabilities: null }],
    });

    try {
      await using kiroScreen = await render(
        <ThreadDetailsModelCard
          environmentId={ENVIRONMENT_ID}
          providerEntry={makeEntry(kiro)}
          selectedModel="kiro-model"
          providers={[kiro]}
          sources={[]}
          threadRuns={[]}
          isServerThread={true}
          isEditingQueuedRun={false}
          mcpServers={[]}
          runtimeModeLimits={[]}
          cwd="/repo"
        />,
      );

      const openAppRow = page.getByTestId("model-card-usage-open-app");
      await expect.element(openAppRow).toBeVisible();
      await expect.element(openAppRow.getByText("Usage", { exact: true })).toBeVisible();
      await expect.element(page.getByRole("button", { name: /^Usage/ })).not.toBeInTheDocument();
      await expect.element(page.getByText("Usage limits")).not.toBeInTheDocument();
      await expect.element(page.getByTestId("model-card-usage-unknown")).not.toBeInTheDocument();
      const seeButton = openAppRow.getByRole("button", { name: "See Kiro" });
      await expect.element(seeButton).toBeVisible();
      await seeButton.hover();
      await expect.element(page.getByText("Kiro doesn't expose usage limits.")).toBeVisible();
      await seeButton.click();
      expect(openExternal).toHaveBeenCalledWith("kiro://");
      await kiroScreen.unmount();
    } finally {
      if (originalDesktopBridge === undefined) {
        delete window.desktopBridge;
      } else {
        window.desktopBridge = originalDesktopBridge;
      }
    }

    const grok = makeProvider({
      instanceId: ProviderInstanceId.make("grok"),
      driver: ProviderDriverKind.make("grok"),
      displayName: "Grok",
      usageLimits: undefined,
      skills: [],
      slashCommands: [],
      models: [{ slug: "grok-4.7", name: "Grok 4.7", isCustom: false, capabilities: null }],
    });

    await using grokScreen = await render(
      <ThreadDetailsModelCard
        environmentId={ENVIRONMENT_ID}
        providerEntry={makeEntry(grok)}
        selectedModel="grok-4.7"
        providers={[grok]}
        sources={[]}
        threadRuns={[]}
        isServerThread={true}
        isEditingQueuedRun={false}
        mcpServers={[]}
        runtimeModeLimits={[]}
        cwd="/repo"
      />,
    );

    const unknownUsage = page.getByTestId("model-card-usage-unknown");
    await expect.element(unknownUsage).toBeVisible();
    await expect.element(unknownUsage.getByText("Usage", { exact: true })).toBeVisible();
    await expect.element(page.getByRole("button", { name: /^Usage/ })).not.toBeInTheDocument();
    await expect.element(page.getByText("Usage limits")).not.toBeInTheDocument();
    await expect.element(unknownUsage.getByText("Unknown")).toBeVisible();
    await unknownUsage.getByText("Unknown").hover();
    await expect.element(page.getByText("Grok doesn't expose usage limits.")).toBeVisible();

    const unknownMcp = page.getByTestId("thread-details-provider-mcp-unknown");
    await expect.element(unknownMcp).toBeVisible();
    await unknownMcp.getByText("Unknown").hover();
    await expect
      .element(page.getByText("Grok doesn't expose its configured MCP servers."))
      .toBeVisible();

    const unknownSkills = page.getByTestId("thread-details-skills-commands-unknown");
    await expect.element(unknownSkills).toBeVisible();
    await unknownSkills.getByText("Unknown").hover();
    await expect.element(page.getByText("Grok doesn't expose skills or commands.")).toBeVisible();
    await grokScreen.unmount();
  });
});
