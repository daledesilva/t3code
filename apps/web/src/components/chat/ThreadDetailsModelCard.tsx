import {
  type EnvironmentId,
  type ModelSelection,
  type OrchestrationV2Run,
  type ProviderInstanceId,
  type ProviderMcpServer,
  type ProviderRuntimeModeLimit,
  type ServerProvider,
  type ServerProviderUsageWindow,
  type UsageLimitSourceSnapshots,
} from "@t3tools/contracts";
import { normalizeProviderAccentColor } from "@t3tools/client-runtime/state/provider-instance-display";
import {
  formatRunUsageUsedPercent,
  instanceHubs,
  paceOf,
  paceRemainingPercent,
  remainingPercent,
} from "@t3tools/shared/usageLimits";
import { limitsNotice } from "@t3tools/shared/usageLimitsCopy";
import { Link } from "@tanstack/react-router";
import { part, plural, useGT, useMessages } from "gt-react";
import {
  AlertTriangleIcon,
  BoxIcon,
  ChevronDownIcon,
  ExternalLinkIcon,
  KeyRoundIcon,
  RotateCcwIcon,
  TerminalIcon,
} from "lucide-react";
import { type CSSProperties, useState } from "react";

import { cn } from "~/lib/utils";
import { useNowMinute } from "../../hooks/useNowMinute";
import { usePrimarySettings } from "../../hooks/useSettings";
import { readLocalApi } from "../../localApi";
import type { ProviderInstanceEntry } from "../../providerInstances";
import { formatUpcomingTimestamp } from "../../timestampFormat";
import { RedactedSensitiveText } from "../settings/RedactedSensitiveText";
import { CollapsibleSectionHeader } from "../ui/collapsible-section-header";
import { ScrollArea } from "../ui/scroll-area";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { PaceIcon, barColor } from "../usage/UsageLimits";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";
import { getDisplayModelName } from "./providerIconUtils";
import { ThreadDetailsControl } from "./ThreadDetailsControl";
import { ThreadDetailsMcpSection, ThreadDetailsModeLimitsSection } from "./ThreadDetailsMcpRows";
import { ThreadDetailsSection } from "./ThreadDetailsSection";
import {
  buildSubagentQuotaPools,
  buildThreadQuotaPoolCards,
  filterDisplayWindowsForPool,
  resolveQuotaPoolDescriptor,
  resolveThreadDetailsLimits,
  resolveThreadHttpQuotas,
  threadUsageShareForWindow,
  type ThreadPoolHistoryRun,
  type ThreadQuotaPoolCardItem,
} from "./ThreadDetailsUsage.logic";
import { useLiveProviderUsageRefresh } from "./useLiveProviderUsageRefresh";

export type ThreadUsageLimitRun = Pick<OrchestrationV2Run, "modelSelection" | "usageShare"> &
  Partial<Pick<ThreadPoolHistoryRun, "id" | "status" | "startedAt" | "providerInstanceId">>;

export interface ThreadDetailsModelCardProps {
  readonly environmentId: EnvironmentId;
  readonly providerEntry: ProviderInstanceEntry | null;
  readonly selectedModel: string | null;
  readonly providers: readonly ServerProvider[];
  readonly providerInstanceEntries?: ReadonlyArray<ProviderInstanceEntry>;
  readonly sources: UsageLimitSourceSnapshots;
  readonly threadRuns?: ReadonlyArray<ThreadUsageLimitRun>;
  readonly isServerThread: boolean;
  readonly isEditingQueuedRun: boolean;
  readonly threadModelSelection?: ModelSelection | null;
  readonly threadRuntimeProviderInstanceId?: ProviderInstanceId | null;
  readonly mcpServers: ReadonlyArray<ProviderMcpServer>;
  readonly runtimeModeLimits: ReadonlyArray<ProviderRuntimeModeLimit>;
  readonly cwd: string | null;
  readonly onOpenProviderSetup?: (instanceId: ProviderInstanceId) => void;
  /** Optional quota pool display title; defaults to the resolved pool title. */
  readonly poolTitle?: string;
  /** Whether this quota pool matches the currently selected composer/edit model. */
  readonly isSelected?: boolean;
  /** Labels the card "Selected model" when it sits beside a thread history card. */
  readonly showSelectedChip?: boolean;
  /** Subagents this thread has started, native ones and T3 subagent threads. */
  readonly subagentCount?: number;
}

const MCP_DISCOVERY_SUPPORTED_DRIVERS = new Set<string>([
  "claudeAgent",
  "codex",
  "antigravity",
  "cursor",
  "opencode",
  "kiro",
]);

const SKILLS_OR_COMMANDS_SUPPORTED_DRIVERS = new Set<string>([
  "claudeAgent",
  "codex",
  "antigravity",
  "cursor",
  "opencode",
  "kiro",
  "pi",
  "acpRegistry",
]);

const PROVIDER_APP_LAUNCH_URLS: Readonly<Record<string, string>> = {
  antigravity: "antigravity://",
  cursor: "cursor://",
  kiro: "kiro://",
  claudeAgent: "claude://",
  codex: "codex://",
};

function resolveProviderUsageAppUrl(
  driver: ServerProvider["driver"],
  externalUsageUrl: string | undefined,
): string | null {
  return externalUsageUrl ?? PROVIDER_APP_LAUNCH_URLS[driver] ?? null;
}

function openProviderUsageApp(url: string): void {
  if (/^https?:/i.test(url) || window.desktopBridge !== undefined) {
    void readLocalApi()
      ?.shell.openExternal(url)
      .catch(() => undefined);
    return;
  }
  window.location.assign(url);
}

function authDotClass(status: ServerProvider["auth"]["status"]): string {
  switch (status) {
    case "authenticated":
      return "bg-emerald-500";
    case "unauthenticated":
      return "bg-warning";
    case "unknown":
      return "bg-muted-foreground/50";
  }
}

function shortWindowTag(window: Pick<ServerProviderUsageWindow, "kind" | "label">): string {
  if (window.kind === "session") return "5h";
  if (window.kind === "weekly") return "7d";
  if (window.kind === "monthly") return "30d";
  return window.label;
}

function paceClipPath(tickLeft: string) {
  return {
    clipPath: `polygon(-1px -1px, calc(${tickLeft} - 3px) -1px, calc(${tickLeft} - 3px) calc(100% + 1px), calc(${tickLeft} + 3px) calc(100% + 1px), calc(${tickLeft} + 3px) -1px, calc(100% + 1px) -1px, calc(100% + 1px) calc(100% + 1px), -1px calc(100% + 1px))`,
  };
}

function ModelCardChip({ children }: { readonly children: string }) {
  return (
    <span className="shrink-0 rounded-md bg-black/[0.06] px-1.5 py-0.5 text-4xs font-medium text-foreground/80 dark:bg-white/[0.1]">
      {children}
    </span>
  );
}

function UnknownCapabilitySection({
  headingId,
  title,
  reason,
  testId,
}: {
  readonly headingId: string;
  readonly title: string;
  readonly reason: string;
  readonly testId: string;
}) {
  const gt = useGT();
  return (
    <ThreadDetailsSection headingId={headingId} title={title} showHeading={false}>
      <div
        className="flex h-8 items-center justify-between gap-2 px-2.5 text-xs font-medium"
        data-testid={testId}
      >
        <span className="truncate text-foreground/85">{title}</span>
        <SharedTooltipTrigger
          render={
            <span
              tabIndex={0}
              className="shrink-0 cursor-default rounded-sm font-normal text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            />
          }
          label={reason}
        >
          {gt`Unknown`}
        </SharedTooltipTrigger>
      </div>
    </ThreadDetailsSection>
  );
}

function CollapsibleSkillsAndCommandsSection({
  skills,
  commands,
}: {
  readonly skills: ReadonlyArray<string>;
  readonly commands: ReadonlyArray<string>;
}) {
  const gt = useGT();
  const [sectionExpanded, setSectionExpanded] = useState(false);

  const total = skills.length + commands.length;
  if (total === 0) return null;

  const hasBoth = skills.length > 0 && commands.length > 0;
  const title = hasBoth ? gt`Skills · Commands` : skills.length > 0 ? gt`Skills` : gt`Commands`;
  const countLabel = hasBoth
    ? `${skills.length} · ${commands.length}`
    : String(skills.length > 0 ? skills.length : commands.length);

  return (
    <ThreadDetailsSection
      headingId="thread-details-skills-commands-heading"
      title={title}
      showHeading={false}
    >
      <div className="flex flex-col">
        <CollapsibleSectionHeader
          variant="panel"
          tone="emphasized"
          expanded={sectionExpanded}
          onClick={() => setSectionExpanded((current) => !current)}
          accessory={
            <span className="shrink-0 font-normal text-muted-foreground tabular-nums">
              {countLabel}
            </span>
          }
        >
          {title}
        </CollapsibleSectionHeader>
        {sectionExpanded ? (
          <div className="mt-1 flex flex-col gap-2 pb-0.5">
            {skills.length > 0 ? (
              <div className="flex flex-col">
                {hasBoth ? (
                  <div className="flex items-center gap-2 px-2.5 py-1 select-none">
                    <BoxIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
                    <span className="text-xs font-medium text-foreground/85">{gt`Skills`}</span>
                    <span aria-hidden className="h-px flex-1 bg-border/50" />
                    <span className="text-2xs font-normal text-muted-foreground tabular-nums">
                      {skills.length}
                    </span>
                  </div>
                ) : null}
                <div className="mx-1.5 flex flex-col rounded-lg bg-black/[0.03] py-1 dark:bg-white/[0.04]">
                  {skills.map((name) => (
                    <div
                      key={name}
                      className="flex h-6 min-w-0 items-center px-2.5 text-muted-foreground"
                    >
                      <span className="truncate font-mono text-2xs">${name}</span>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}
            {commands.length > 0 ? (
              <div className="flex flex-col">
                {hasBoth ? (
                  <div className="flex items-center gap-2 px-2.5 py-1 select-none">
                    <TerminalIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
                    <span className="text-xs font-medium text-foreground/85">{gt`Commands`}</span>
                    <span aria-hidden className="h-px flex-1 bg-border/50" />
                    <span className="text-2xs font-normal text-muted-foreground tabular-nums">
                      {commands.length}
                    </span>
                  </div>
                ) : null}
                <div className="mx-1.5 flex flex-col rounded-lg bg-black/[0.03] py-1 dark:bg-white/[0.04]">
                  {commands.map((name) => (
                    <div
                      key={name}
                      className="flex h-6 min-w-0 items-center px-2.5 text-muted-foreground"
                    >
                      <span className="truncate font-mono text-2xs">/{name}</span>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </ThreadDetailsSection>
  );
}

function formatWindowTimeLeft(
  window: Pick<ServerProviderUsageWindow, "kind" | "windowDurationMins">,
  timeLeft: number,
  gt: ReturnType<typeof useGT>,
): string {
  const mins = window.windowDurationMins;
  if (mins !== undefined && mins > 0) {
    if (mins % (24 * 60) === 0) {
      return gt`${{ timeLeft }}% of ${{ days: mins / (24 * 60) }} day window left`;
    }
    if (mins % 60 === 0) {
      return gt`${{ timeLeft }}% of ${{ hours: mins / 60 }} hour window left`;
    }
    if (mins >= 24 * 60) {
      return gt`${{ timeLeft }}% of ${{ days: Math.round(mins / (24 * 60)) }} day window left`;
    }
    if (mins >= 60) {
      return gt`${{ timeLeft }}% of ${{ hours: Math.round(mins / 60) }} hour window left`;
    }
    return gt`${{ timeLeft }}% of ${{ minutes: mins }} minute window left`;
  }
  if (window.kind === "session") {
    return gt`${{ timeLeft }}% of ${{ hours: 5 }} hour window left`;
  }
  if (window.kind === "weekly") {
    return gt`${{ timeLeft }}% of ${{ days: 7 }} day window left`;
  }
  if (window.kind === "monthly") {
    return gt`${{ timeLeft }}% of ${{ days: 30 }} day window left`;
  }
  return gt`${{ timeLeft }}% of window left`;
}

function resolveUsageWindowDisplayLabel(
  provider: Pick<ServerProvider, "driver">,
  window: Pick<ServerProviderUsageWindow, "id" | "kind" | "label">,
  gt: ReturnType<typeof useGT>,
): string {
  if (
    provider.driver === "cursor" &&
    window.kind === "monthly" &&
    (window.id === "autoPercentUsed" ||
      window.id === "apiPercentUsed" ||
      window.id === "totalPercentUsed")
  ) {
    return gt`Monthly`;
  }
  return window.label;
}

function usePoolUsageSnapshot(input: {
  readonly providerEntry: ProviderInstanceEntry | null;
  readonly selectedModel: string | null;
  readonly providers: readonly ServerProvider[];
  readonly sources: UsageLimitSourceSnapshots;
  readonly now: number;
}) {
  const gt = useGT();
  const m = useMessages();
  const provider = input.providerEntry?.snapshot ?? null;
  if (!input.providerEntry || !provider) {
    return {
      displayWindows: [] as ReadonlyArray<ServerProviderUsageWindow>,
      isSignedOut: false,
      usageUnavailableReason: null as string | null,
      resetCredits: undefined,
      externalUsage: undefined,
    };
  }
  const resolvedLimits = resolveThreadDetailsLimits(
    provider.instanceId,
    input.selectedModel,
    input.providers,
    input.sources,
    input.now,
  );
  const httpQuotas = resolveThreadHttpQuotas(provider.instanceId, input.sources);
  const rawDisplayWindows: ServerProviderUsageWindow[] = [];
  if (resolvedLimits?.kind === "instance" && limitsNotice(resolvedLimits.limits) === null) {
    rawDisplayWindows.push(...resolvedLimits.limits.windows);
  } else if (resolvedLimits?.kind === "pool") {
    for (const poolWindow of resolvedLimits.windows) {
      rawDisplayWindows.push({
        id: poolWindow.id,
        kind: poolWindow.kind,
        label: poolWindow.label,
        usedPercent: Math.max(0, Math.min(100, 100 - poolWindow.remainingPercent)),
      });
    }
  }
  for (const quota of httpQuotas) {
    rawDisplayWindows.push(quota.window);
  }
  const displayWindows = filterDisplayWindowsForPool(
    provider,
    input.selectedModel,
    rawDisplayWindows,
  );
  const isSignedOut = provider.auth.status === "unauthenticated";
  const usageUnavailableReason = (() => {
    if (displayWindows.length > 0 || isSignedOut) return null;
    if (resolvedLimits?.kind === "instance") {
      const notice = limitsNotice(resolvedLimits.limits, m);
      if (notice !== null) return notice;
    }
    return gt`${{ provider: input.providerEntry.displayName }} doesn't expose usage limits.`;
  })();
  return {
    displayWindows,
    isSignedOut,
    usageUnavailableReason,
    resetCredits: provider.usageLimits?.resetCredits,
    externalUsage: provider.usageLimits?.externalUsage,
  };
}

/** The thread's own usage is an outlined pinstripe; its sub-agents' usage is the same, darker. */
function threadUsageSegmentStyle(color: string, part: "thread" | "subagents"): CSSProperties {
  return part === "thread"
    ? {
        border: `1px solid color-mix(in oklch, ${color} 80%, transparent)`,
        backgroundImage: `repeating-linear-gradient(135deg, color-mix(in oklch, ${color} 45%, transparent) 0 1.5px, transparent 1.5px 5px)`,
      }
    : {
        border: `1px solid color-mix(in oklch, ${color} 80%, black)`,
        backgroundColor: `color-mix(in oklch, ${color} 35%, transparent)`,
        backgroundImage: `repeating-linear-gradient(135deg, color-mix(in oklch, ${color} 85%, black) 0 1.5px, transparent 1.5px 5px)`,
      };
}

function ThreadUsageLegendRow({
  color,
  part,
  children,
}: {
  readonly color: string;
  readonly part: "thread" | "subagents";
  readonly children: string;
}) {
  return (
    <span className="flex items-center gap-1.5">
      <span
        aria-hidden
        className="block size-2 shrink-0 rounded-xs box-border"
        style={threadUsageSegmentStyle(color, part)}
      />
      {children}
    </span>
  );
}

const NO_THREAD_USAGE = { thread: 0, subagents: 0 };

/** Matches PR #9's timeline tooltip usage bar: h-4 rounded-md bg-muted, opacity-35 remaining fill, outlined diagonal pinstripe thread-used segments, and clipped pace tick. */
function UsageLimitBarRow({
  window,
  label,
  color,
  now,
  threadUsage = NO_THREAD_USAGE,
}: {
  readonly window: ServerProviderUsageWindow;
  readonly label?: string;
  readonly color: string;
  readonly now: number;
  readonly threadUsage?: { readonly thread: number; readonly subagents: number };
}) {
  const gt = useGT();
  const m = useMessages();
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  const displayLabel = label ?? window.label;
  const remaining = remainingPercent(window);
  const spent = Math.max(0, 100 - remaining);
  const clampedThreadUsed = Math.max(
    0,
    Math.min(spent, threadUsage.thread + threadUsage.subagents),
  );
  const threadPart = Math.min(clampedThreadUsed, Math.max(0, threadUsage.thread));
  const subagentPart = clampedThreadUsed - threadPart;
  const showsSubagents = formatRunUsageUsedPercent(subagentPart) !== "0";
  const pace = paceOf(window, now);
  const timeLeft = paceRemainingPercent(window, now);
  const paceTickLeft = timeLeft !== null ? `clamp(3px, ${timeLeft}%, calc(100% - 3px))` : null;
  const windowTimeLeftLabel = timeLeft !== null ? formatWindowTimeLeft(window, timeLeft, gt) : null;
  const resetsAt = window.resetsAt
    ? formatUpcomingTimestamp(window.resetsAt, timestampFormat, now, undefined, m)
    : null;

  const summary = [
    gt`${{ label: displayLabel }}: ${{ remaining }}% usage left`,
    windowTimeLeftLabel,
    resetsAt ? gt`Resets ${{ resetsAt }}` : null,
  ]
    .filter((part): part is string => part !== null)
    .join(", ");

  return (
    <div className="flex flex-col gap-1 px-2.5" data-testid={`model-card-usage-bar-${window.id}`}>
      <div className="flex items-center justify-between gap-2 text-2xs leading-none">
        <Link
          to="/usage"
          className="truncate text-muted-foreground outline-none hover:text-foreground"
        >
          {displayLabel}
        </Link>
        <span className="flex shrink-0 items-center gap-1.5 font-medium text-foreground tabular-nums">
          {pace ? <PaceIcon pace={pace} /> : null}
          <span>{gt`${{ remaining }}% left`}</span>
        </span>
      </div>
      <SharedTooltipTrigger
        render={
          <Link
            to="/usage"
            aria-label={summary}
            className="relative block h-4 w-full rounded-md bg-muted outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          />
        }
        label={
          <div className="flex flex-col gap-0.5">
            <span className="text-foreground">{gt`${{ remaining }}% usage left`}</span>
            {windowTimeLeftLabel ? (
              <span className="text-muted-foreground">{windowTimeLeftLabel}</span>
            ) : null}
            {clampedThreadUsed > 0 && formatRunUsageUsedPercent(clampedThreadUsed) !== "0" ? (
              <span className="text-muted-foreground">
                {gt`${{ percent: formatRunUsageUsedPercent(clampedThreadUsed) }}% used in this thread`}
              </span>
            ) : null}
            {showsSubagents ? (
              <span className="flex flex-col gap-0.5 pl-1 text-muted-foreground">
                {formatRunUsageUsedPercent(threadPart) !== "0" ? (
                  <ThreadUsageLegendRow color={color} part="thread">
                    {gt`${{ percent: formatRunUsageUsedPercent(threadPart) }}% main agent`}
                  </ThreadUsageLegendRow>
                ) : null}
                <ThreadUsageLegendRow color={color} part="subagents">
                  {gt`${{ percent: formatRunUsageUsedPercent(subagentPart) }}% subagents`}
                </ThreadUsageLegendRow>
              </span>
            ) : null}
            {resetsAt ? (
              <span className="text-muted-foreground">{gt`Resets ${{ resetsAt }}`}</span>
            ) : null}
          </div>
        }
      >
        <span className="absolute inset-0 block overflow-hidden rounded-md">
          <span
            className="absolute inset-0 block"
            style={paceTickLeft !== null ? paceClipPath(paceTickLeft) : undefined}
          >
            {remaining > 0 ? (
              <span
                aria-hidden
                className={cn(
                  "absolute inset-y-0 left-0 block opacity-35",
                  clampedThreadUsed > 0 ? "rounded-l-md" : "rounded-md",
                )}
                style={{ width: `${remaining}%`, backgroundColor: color }}
              />
            ) : null}
            {threadPart > 0 ? (
              <span
                aria-hidden
                data-testid={`model-card-usage-delta-${window.id}`}
                className={cn(
                  "absolute inset-y-0 block box-border",
                  remaining === 0 && "rounded-l-md",
                  subagentPart === 0 && "rounded-r-md",
                )}
                style={{
                  left: `${remaining}%`,
                  width: `${threadPart}%`,
                  minWidth: "4px",
                  ...threadUsageSegmentStyle(color, "thread"),
                }}
              />
            ) : null}
            {subagentPart > 0 ? (
              <span
                aria-hidden
                data-testid={`model-card-usage-subagents-${window.id}`}
                className={cn(
                  "absolute inset-y-0 block box-border rounded-r-md",
                  remaining === 0 && threadPart === 0 && "rounded-l-md",
                )}
                style={{
                  left: `${remaining + threadPart}%`,
                  width: `${subagentPart}%`,
                  minWidth: "4px",
                  ...threadUsageSegmentStyle(color, "subagents"),
                }}
              />
            ) : null}
          </span>
        </span>
        {paceTickLeft !== null ? (
          <span
            aria-hidden
            className="absolute inset-y-0.5 block w-0.5 -translate-x-1/2 rounded-full bg-foreground"
            style={{ left: paceTickLeft }}
          />
        ) : null}
      </SharedTooltipTrigger>
    </div>
  );
}

function UsageUnavailableAction({
  providerDisplayName,
  reason,
  appUrl,
  unknownClassName,
}: {
  readonly providerDisplayName: string;
  readonly reason: string;
  readonly appUrl: string | null;
  readonly unknownClassName?: string;
}) {
  const gt = useGT();
  if (appUrl !== null) {
    return (
      <SharedTooltipTrigger
        render={
          <ThreadDetailsControl
            part="meta"
            onClick={() => openProviderUsageApp(appUrl)}
            className="shrink-0"
          />
        }
        label={reason}
      >
        <span>{gt`See ${{ provider: providerDisplayName }}`}</span>
        <ExternalLinkIcon className="size-3 shrink-0" aria-hidden />
      </SharedTooltipTrigger>
    );
  }
  return (
    <SharedTooltipTrigger
      render={
        <span
          tabIndex={0}
          className={cn(
            "shrink-0 cursor-default rounded-sm text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
            unknownClassName,
          )}
        />
      }
      label={reason}
    >
      {gt`Unknown`}
    </SharedTooltipTrigger>
  );
}

function UsageUnavailableSection({
  headingId,
  title,
  providerDisplayName,
  reason,
  appUrl,
}: {
  readonly headingId: string;
  readonly title: string;
  readonly providerDisplayName: string;
  readonly reason: string;
  readonly appUrl: string | null;
}) {
  return (
    <ThreadDetailsSection headingId={headingId} title={title} showHeading={false}>
      <div
        className="flex h-8 items-center justify-between gap-2 px-2.5 text-xs font-medium"
        data-testid={appUrl !== null ? "model-card-usage-open-app" : "model-card-usage-unknown"}
      >
        <span className="truncate text-foreground/85">{title}</span>
        <UsageUnavailableAction
          providerDisplayName={providerDisplayName}
          reason={reason}
          appUrl={appUrl}
          unknownClassName="font-normal"
        />
      </div>
    </ThreadDetailsSection>
  );
}

function UsageUnavailableRow({
  providerDisplayName,
  reason,
  appUrl,
}: {
  readonly providerDisplayName: string;
  readonly reason: string;
  readonly appUrl: string | null;
}) {
  const gt = useGT();
  return (
    <div
      className="flex items-center justify-between gap-2 px-2.5 text-2xs leading-none"
      data-testid={appUrl !== null ? "model-card-usage-open-app" : "model-card-usage-unknown"}
    >
      <span className="truncate text-muted-foreground">{gt`Usage limits`}</span>
      <UsageUnavailableAction
        providerDisplayName={providerDisplayName}
        reason={reason}
        appUrl={appUrl}
        unknownClassName="font-medium"
      />
    </div>
  );
}

function OtherPoolUsageSection({
  environmentId,
  pool,
  providers,
  sources,
  threadRuns,
  now,
  subagentsOnly = false,
}: {
  readonly environmentId: EnvironmentId;
  readonly pool: ThreadQuotaPoolCardItem;
  readonly providers: readonly ServerProvider[];
  readonly sources: UsageLimitSourceSnapshots;
  readonly threadRuns: ReadonlyArray<ThreadUsageLimitRun>;
  readonly now: number;
  /** Draws only the subagents' part of each bar, for the Subagents section. */
  readonly subagentsOnly?: boolean;
}) {
  const gt = useGT();
  const provider = pool.providerEntry.snapshot;
  useLiveProviderUsageRefresh({
    environmentId,
    instanceId: provider.instanceId,
    includeSharedSources:
      instanceHubs(provider, sources).length > 0 ||
      resolveThreadHttpQuotas(provider.instanceId, sources).length > 0,
  });

  const accentColor =
    normalizeProviderAccentColor(pool.providerEntry.accentColor ?? provider.accentColor) ??
    barColor(provider.driver);
  const { displayWindows, usageUnavailableReason, resetCredits, externalUsage } =
    usePoolUsageSnapshot({
      providerEntry: pool.providerEntry,
      selectedModel: pool.selectedModel,
      providers,
      sources,
      now,
    });
  const usageAppUrl = resolveProviderUsageAppUrl(provider.driver, externalUsage?.url);
  const sectionTitle = gt`${{ pool: pool.poolTitle }} Usage`;
  const isCompactUnavailableUsage =
    displayWindows.length === 0 &&
    usageUnavailableReason !== null &&
    !(resetCredits && resetCredits.availableCount > 0);

  const content = (
    <div className="flex flex-col" data-other-pool-section={pool.poolKey}>
      <div
        className="flex min-h-7 items-center justify-between gap-2 px-2.5 text-xs font-medium text-foreground/85"
        data-testid={
          isCompactUnavailableUsage
            ? usageAppUrl !== null
              ? "model-card-usage-open-app"
              : "model-card-usage-unknown"
            : undefined
        }
      >
        <span className="flex min-w-0 items-center gap-1.5">
          <ProviderInstanceIcon
            driverKind={pool.providerEntry.driverKind}
            displayName={pool.providerEntry.displayName}
            accentColor={pool.providerEntry.accentColor}
            acpRegistryAgentId={pool.providerEntry.acpRegistryAgentId}
            acpRegistryIconUrl={pool.providerEntry.acpRegistryIconUrl}
            size="compact"
            iconClassName="size-3.5 shrink-0"
          />
          <span className="truncate">{sectionTitle}</span>
        </span>
        {isCompactUnavailableUsage ? (
          <UsageUnavailableAction
            providerDisplayName={pool.providerEntry.displayName}
            reason={usageUnavailableReason}
            appUrl={usageAppUrl}
            unknownClassName="font-normal"
          />
        ) : null}
      </div>

      {!isCompactUnavailableUsage ? (
        <div className="mt-1 flex flex-col gap-2 pb-0.5">
          {displayWindows.map((window) => {
            const threadUsage = threadUsageShareForWindow(provider.instanceId, window, threadRuns);
            return (
              <UsageLimitBarRow
                key={window.id}
                window={window}
                label={resolveUsageWindowDisplayLabel(provider, window, gt)}
                color={accentColor}
                now={now}
                threadUsage={
                  subagentsOnly ? { thread: 0, subagents: threadUsage.subagents } : threadUsage
                }
              />
            );
          })}

          {displayWindows.length === 0 && usageUnavailableReason !== null ? (
            <UsageUnavailableRow
              providerDisplayName={pool.providerEntry.displayName}
              reason={usageUnavailableReason}
              appUrl={usageAppUrl}
            />
          ) : null}

          {resetCredits && resetCredits.availableCount > 0 ? (
            <Link
              to="/usage"
              className="flex h-6 min-w-0 items-center gap-2 rounded-lg px-2.5 text-xs text-muted-foreground outline-none hover:bg-black/[0.035] hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring dark:hover:bg-white/[0.08]"
            >
              <RotateCcwIcon className="size-3.5 shrink-0" aria-hidden />
              <span className="min-w-0 flex-1 truncate">
                {gt`${plural(
                  { count: resetCredits.availableCount },
                  {
                    one: part`${{ count: resetCredits.availableCount }} reset credit`,
                    other: part`${{ count: resetCredits.availableCount }} reset credits`,
                  },
                )}`}
              </span>
            </Link>
          ) : null}

          {externalUsage && !(displayWindows.length === 0 && usageUnavailableReason !== null) ? (
            <a
              href={externalUsage.url}
              target="_blank"
              rel="noopener noreferrer"
              className="flex h-6 min-w-0 items-center gap-2 rounded-lg px-2.5 text-xs text-muted-foreground outline-none hover:bg-black/[0.035] hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring dark:hover:bg-white/[0.08]"
            >
              <ExternalLinkIcon className="size-3.5 shrink-0" aria-hidden />
              <span className="min-w-0 flex-1 truncate">{externalUsage.label}</span>
            </a>
          ) : null}
        </div>
      ) : null}
    </div>
  );

  if (subagentsOnly) {
    return content;
  }

  return (
    <ThreadDetailsSection
      headingId={`thread-details-other-pool-${pool.poolKey}`}
      title={sectionTitle}
      showHeading={false}
    >
      {content}
    </ThreadDetailsSection>
  );
}

function SubagentUsageSection({
  environmentId,
  subagentCount,
  pools,
  providers,
  sources,
  threadRuns,
  now,
}: {
  readonly environmentId: EnvironmentId;
  readonly subagentCount: number;
  readonly pools: ReadonlyArray<ThreadQuotaPoolCardItem>;
  readonly providers: readonly ServerProvider[];
  readonly sources: UsageLimitSourceSnapshots;
  readonly threadRuns: ReadonlyArray<ThreadUsageLimitRun>;
  readonly now: number;
}) {
  const gt = useGT();
  const [expanded, setExpanded] = useState(false);
  return (
    <ThreadDetailsSection
      headingId="thread-details-subagents-heading"
      title={gt`Subagents`}
      showHeading={false}
    >
      <div className="flex flex-col" data-testid="thread-details-subagents">
        <CollapsibleSectionHeader
          variant="panel"
          tone="emphasized"
          expanded={expanded}
          onClick={() => setExpanded((current) => !current)}
          accessory={
            subagentCount > 0 ? (
              <span className="shrink-0 font-normal text-muted-foreground tabular-nums">
                {subagentCount}
              </span>
            ) : undefined
          }
        >
          {gt`Subagents`}
        </CollapsibleSectionHeader>
        {expanded ? (
          pools.length > 0 ? (
            <div className="mt-1.5 flex flex-col gap-2.5 pb-0.5">
              {pools.map((pool) => (
                <OtherPoolUsageSection
                  key={pool.poolKey}
                  environmentId={environmentId}
                  pool={pool}
                  providers={providers}
                  sources={sources}
                  threadRuns={threadRuns}
                  now={now}
                  subagentsOnly
                />
              ))}
            </div>
          ) : (
            <p className="px-2.5 pt-1 pb-1.5 text-xs text-muted-foreground">
              {gt`No subagent usage recorded yet`}
            </p>
          )
        ) : null}
      </div>
    </ThreadDetailsSection>
  );
}

function OtherTokenPoolsCard({
  environmentId,
  pools,
  providers,
  sources,
  threadRuns,
  collapsed,
  onToggle,
}: {
  readonly environmentId: EnvironmentId;
  readonly pools: ReadonlyArray<ThreadQuotaPoolCardItem>;
  readonly providers: readonly ServerProvider[];
  readonly sources: UsageLimitSourceSnapshots;
  readonly threadRuns: ReadonlyArray<ThreadUsageLimitRun>;
  readonly collapsed: boolean;
  readonly onToggle: () => void;
}) {
  const gt = useGT();
  const nowMinute = useNowMinute();
  const now = Date.parse(`${nowMinute}:00Z`);

  const uniqueProviderEntries: ProviderInstanceEntry[] = [];
  const seenInstanceIds = new Set<ProviderInstanceId>();
  for (const pool of pools) {
    if (seenInstanceIds.has(pool.providerEntry.instanceId)) continue;
    seenInstanceIds.add(pool.providerEntry.instanceId);
    uniqueProviderEntries.push(pool.providerEntry);
  }

  const title = gt`Other token pools`;
  const countBadge = (
    <span
      className="shrink-0 font-normal text-muted-foreground tabular-nums"
      data-testid="other-pools-count"
    >
      {pools.length}
    </span>
  );
  const providerIcons = (
    <span className="flex items-center gap-1" data-testid="other-pools-provider-icons">
      {uniqueProviderEntries.map((entry) => (
        <ProviderInstanceIcon
          key={entry.instanceId}
          driverKind={entry.driverKind}
          displayName={entry.displayName}
          accentColor={entry.accentColor}
          acpRegistryAgentId={entry.acpRegistryAgentId}
          acpRegistryIconUrl={entry.acpRegistryIconUrl}
          size="compact"
          iconClassName="size-3.5"
        />
      ))}
    </span>
  );

  if (collapsed) {
    return (
      <div
        className="dropdown-glass isolate min-w-0 shrink-0 overflow-hidden rounded-2xl p-1.5"
        data-thread-details-model-card
        data-other-token-pools-card
        data-collapsed="true"
      >
        <button
          type="button"
          aria-label={gt`Show other token pools (${{ count: pools.length }})`}
          aria-expanded={false}
          onClick={onToggle}
          className="flex min-h-8 w-full cursor-pointer items-center gap-2 rounded-md py-1 ps-2 pe-2.5 text-left text-xs font-medium outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70"
        >
          <span className="flex min-w-0 flex-1 flex-col items-start gap-1.5">
            <span className="w-full truncate text-left text-xs font-medium text-muted-foreground">
              {title}
            </span>
            <span className="flex w-full min-w-0 flex-wrap items-center gap-1.5">
              {providerIcons}
              <ModelCardChip>{gt`Thread history`}</ModelCardChip>
            </span>
          </span>
          {countBadge}
          <ChevronDownIcon
            aria-hidden
            className="size-3 shrink-0 -rotate-90 text-muted-foreground"
          />
        </button>
      </div>
    );
  }

  return (
    <div
      className="dropdown-glass isolate contain-paint grid min-h-0 max-h-full grid-rows-[minmax(0,1fr)] overflow-hidden rounded-2xl"
      data-thread-details-model-card
      data-other-token-pools-card
    >
      <ScrollArea scrollFade observeContent className="min-h-0">
        <div className="flex flex-col">
          <ThreadDetailsSection
            headingId="thread-details-other-pools-header"
            title={title}
            separated={false}
            showHeading={false}
          >
            <button
              type="button"
              aria-label={gt`Hide other token pools (${{ count: pools.length }})`}
              aria-expanded={true}
              onClick={onToggle}
              className="flex min-h-8 w-full cursor-pointer items-center gap-2 rounded-md py-1 ps-2 pe-2.5 text-left text-xs font-medium outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70"
            >
              <span className="flex min-w-0 flex-1 flex-col items-start gap-1.5">
                <span className="w-full truncate text-left text-xs font-medium text-foreground">
                  {title}
                </span>
                <span className="flex w-full min-w-0 flex-wrap items-center gap-1.5">
                  {providerIcons}
                  <ModelCardChip>{gt`Thread history`}</ModelCardChip>
                </span>
              </span>
              {countBadge}
              <ChevronDownIcon aria-hidden className="size-3 shrink-0 text-muted-foreground" />
            </button>
          </ThreadDetailsSection>

          {pools.map((pool) => (
            <OtherPoolUsageSection
              key={pool.poolKey}
              environmentId={environmentId}
              pool={pool}
              providers={providers}
              sources={sources}
              threadRuns={threadRuns}
              now={now}
            />
          ))}
        </div>
      </ScrollArea>
    </div>
  );
}

/**
 * Renders the currently selected quota pool card plus at most one combined collapsible card
 * covering every other quota pool used in the thread history.
 */
export function ThreadDetailsPoolCardList(props: ThreadDetailsModelCardProps) {
  const entries =
    props.providerInstanceEntries ?? (props.providerEntry ? [props.providerEntry] : []);
  const historyRuns = (props.threadRuns ?? []).filter(
    (run): run is ThreadPoolHistoryRun =>
      run.id !== undefined &&
      run.status !== undefined &&
      run.startedAt !== undefined &&
      run.providerInstanceId !== undefined,
  );
  const pools = buildThreadQuotaPoolCards({
    selectedProviderEntry: props.providerEntry,
    selectedModel: props.selectedModel,
    providerInstanceEntries: entries,
    threadRuns: historyRuns,
  });
  const selectedPool = pools.find((pool) => pool.isSelected) ?? null;
  const historyPools = pools.filter((pool) => pool.inThreadHistory);
  // Keep a selected pool in the history card only when another pool is also in the history.
  const hasOtherHistoryPool =
    selectedPool !== null
      ? historyPools.some((pool) => pool.poolKey !== selectedPool.poolKey)
      : historyPools.length > 0;
  const otherPools = hasOtherHistoryPool ? historyPools : [];
  const selectionScopeKey = selectedPool
    ? `${selectedPool.poolKey}:${props.isEditingQueuedRun ? "queued" : "main"}`
    : null;
  const [otherPoolsToggle, setOtherPoolsToggle] = useState<{
    readonly forSelectionKey: string | null;
    readonly expanded: boolean;
  }>({ forSelectionKey: null, expanded: false });

  if (pools.length === 0) return null;

  if (selectedPool !== null && otherPools.length === 0) {
    return (
      <ThreadDetailsModelCard
        {...props}
        providerEntry={selectedPool.providerEntry}
        selectedModel={selectedPool.selectedModel}
        poolTitle={selectedPool.poolTitle}
        isSelected={true}
      />
    );
  }

  if (selectedPool === null) {
    const standaloneCollapsed =
      otherPoolsToggle.forSelectionKey === null && otherPoolsToggle.expanded;
    return (
      <OtherTokenPoolsCard
        environmentId={props.environmentId}
        pools={otherPools}
        providers={props.providers}
        sources={props.sources}
        threadRuns={props.threadRuns ?? []}
        collapsed={standaloneCollapsed}
        onToggle={() =>
          setOtherPoolsToggle({
            forSelectionKey: null,
            expanded: !standaloneCollapsed,
          })
        }
      />
    );
  }

  const otherPoolsExpanded =
    otherPoolsToggle.forSelectionKey === selectionScopeKey && otherPoolsToggle.expanded;

  return (
    <div className="flex min-h-0 min-w-0 flex-col gap-2.5" data-thread-details-model-cards>
      <OtherTokenPoolsCard
        environmentId={props.environmentId}
        pools={otherPools}
        providers={props.providers}
        sources={props.sources}
        threadRuns={props.threadRuns ?? []}
        collapsed={!otherPoolsExpanded}
        onToggle={() =>
          setOtherPoolsToggle({
            forSelectionKey: selectionScopeKey,
            expanded: !otherPoolsExpanded,
          })
        }
      />
      <ThreadDetailsModelCard
        {...props}
        providerEntry={selectedPool.providerEntry}
        selectedModel={selectedPool.selectedModel}
        poolTitle={selectedPool.poolTitle}
        isSelected={true}
        showSelectedChip
      />
    </div>
  );
}

export function ThreadDetailsModelCard({
  environmentId,
  providerEntry,
  selectedModel,
  providers,
  sources,
  threadRuns = [],
  isServerThread,
  isEditingQueuedRun,
  threadModelSelection = null,
  threadRuntimeProviderInstanceId = null,
  mcpServers,
  runtimeModeLimits,
  cwd,
  onOpenProviderSetup,
  poolTitle: poolTitleProp,
  isSelected = true,
  showSelectedChip = false,
  providerInstanceEntries,
  subagentCount = 0,
}: ThreadDetailsModelCardProps) {
  const gt = useGT();
  const nowMinute = useNowMinute();
  const now = Date.parse(`${nowMinute}:00Z`);

  const provider = providerEntry?.snapshot ?? null;
  const hasAlert =
    provider !== null &&
    (provider.auth.status === "unauthenticated" ||
      provider.status === "error" ||
      provider.status === "warning" ||
      provider.compatibilityAdvisory?.status === "broken" ||
      provider.compatibilityAdvisory?.status === "unsupported");

  const [headerExpanded, setHeaderExpanded] = useState(hasAlert);
  const [usageExpanded, setUsageExpanded] = useState(true);
  const subagentPools = buildSubagentQuotaPools({
    providerInstanceEntries: providerInstanceEntries ?? (providerEntry ? [providerEntry] : []),
    threadRuns,
  });
  useLiveProviderUsageRefresh({
    environmentId,
    instanceId: provider?.instanceId ?? null,
    includeSharedSources:
      provider !== null &&
      (instanceHubs(provider, sources).length > 0 ||
        resolveThreadHttpQuotas(provider.instanceId, sources).length > 0),
  });
  const { displayWindows, isSignedOut, usageUnavailableReason, resetCredits, externalUsage } =
    usePoolUsageSnapshot({
      providerEntry,
      selectedModel,
      providers,
      sources,
      now,
    });

  if (!providerEntry || !provider) return null;

  const modelRecord =
    selectedModel !== null
      ? (provider.models.find((entry) => entry.slug === selectedModel) ?? null)
      : null;
  const modelName =
    selectedModel !== null
      ? getDisplayModelName(modelRecord ?? { slug: selectedModel, name: selectedModel })
      : providerEntry.displayName;
  const subProvider = modelRecord?.subProvider ?? null;
  const version = provider.installedVersion ?? provider.version;
  const accentColor =
    normalizeProviderAccentColor(providerEntry.accentColor ?? provider.accentColor) ??
    barColor(provider.driver);

  const activeThreadInstanceId = isServerThread ? threadRuntimeProviderInstanceId : null;
  const activeThreadProvider =
    activeThreadInstanceId !== null
      ? (providers.find((entry) => entry.instanceId === activeThreadInstanceId) ?? null)
      : null;
  const switchesProvider =
    !isEditingQueuedRun &&
    activeThreadInstanceId !== null &&
    activeThreadInstanceId !== provider.instanceId;
  const switchesModel =
    !isEditingQueuedRun &&
    activeThreadInstanceId !== null &&
    !switchesProvider &&
    threadModelSelection !== null &&
    selectedModel !== null &&
    threadModelSelection.model !== selectedModel;
  const startsFreshSession =
    switchesProvider &&
    (provider.continuation?.groupKey === undefined ||
      provider.continuation.groupKey !== activeThreadProvider?.continuation?.groupKey);

  const auth = provider.auth;
  const authPrimaryLabel = (() => {
    if (auth.status === "authenticated") {
      return auth.label ?? gt({ context: "provider auth status" })`Authenticated`;
    }
    if (auth.status === "unauthenticated") {
      return gt({ context: "provider auth status" })`Signed out`;
    }
    return auth.label ?? gt({ context: "provider auth status" })`Auth unknown`;
  })();
  const authEmail = auth.email?.trim() || null;
  const authFallbackDetail = !authEmail ? (auth.endpoint ?? auth.type ?? null) : null;
  const canSignIn =
    auth.status === "unauthenticated" &&
    onOpenProviderSetup !== undefined &&
    (provider.setup?.canAuthenticate !== false || auth.action !== undefined);

  const advisoryMessage = (() => {
    if (
      provider.compatibilityAdvisory &&
      (provider.compatibilityAdvisory.status === "broken" ||
        provider.compatibilityAdvisory.status === "unsupported")
    ) {
      return (
        provider.compatibilityAdvisory.message ??
        gt({ context: "provider health advisory" })`Provider version is incompatible`
      );
    }
    if (provider.status === "error" || provider.status === "warning") {
      return (
        provider.message ??
        provider.unavailableReason ??
        gt({ context: "provider health advisory" })`Provider needs attention`
      );
    }
    if (
      provider.versionAdvisory?.status === "behind_latest" &&
      provider.versionAdvisory.latestVersion
    ) {
      return gt`Update available (${{ version: provider.versionAdvisory.latestVersion }})`;
    }
    return null;
  })();
  const advisoryTone =
    provider.status === "error" || provider.compatibilityAdvisory?.status === "broken"
      ? "error"
      : "warning";

  const poolTitle = poolTitleProp ?? resolveQuotaPoolDescriptor(providerEntry, selectedModel).title;
  const hasUsageSection =
    displayWindows.length > 0 ||
    usageUnavailableReason !== null ||
    Boolean(resetCredits && resetCredits.availableCount > 0) ||
    Boolean(externalUsage);
  const hasExpandableUsageDetails =
    displayWindows.length > 0 ||
    Boolean(resetCredits && resetCredits.availableCount > 0) ||
    (Boolean(externalUsage) && usageUnavailableReason === null);

  const usageAppUrl = resolveProviderUsageAppUrl(provider.driver, externalUsage?.url);
  const usageHeaderSummary = (() => {
    if (displayWindows.length === 0) {
      return usageUnavailableReason !== null && usageAppUrl === null ? gt`Unknown` : "";
    }
    const parts: string[] = [];
    for (const window of displayWindows.slice(0, 2)) {
      parts.push(`${shortWindowTag(window)} ${remainingPercent(window)}%`);
    }
    return parts.join(" · ");
  })();
  const usageSectionAccessory =
    displayWindows.length > 0 || !usageExpanded ? usageHeaderSummary : "";

  const providerMcpServers = mcpServers.filter((server) => server.scope === "provider");
  const mcpUnavailableReason =
    isSelected &&
    !isSignedOut &&
    providerMcpServers.length === 0 &&
    !MCP_DISCOVERY_SUPPORTED_DRIVERS.has(provider.driver)
      ? gt`${{ provider: providerEntry.displayName }} doesn't expose its configured MCP servers.`
      : null;
  const providerModeLimits = runtimeModeLimits.filter(
    (limit) => limit.reason !== "project-settings",
  );

  const workspaceSnapshot =
    cwd !== null
      ? (provider.workspaceSnapshots?.find((snapshot) => snapshot.cwd === cwd) ?? null)
      : null;
  const skillNames = [
    ...new Set([
      ...provider.skills.filter((skill) => skill.enabled).map((skill) => skill.name),
      ...(workspaceSnapshot?.skills.filter((skill) => skill.enabled).map((skill) => skill.name) ??
        []),
    ]),
  ];
  const commandNames = [
    ...new Set([
      ...provider.slashCommands.map((command) => command.name),
      ...(workspaceSnapshot?.slashCommands.map((command) => command.name) ?? []),
    ]),
  ];
  const skillsCommandsUnavailableReason =
    isSelected &&
    !isSignedOut &&
    skillNames.length === 0 &&
    commandNames.length === 0 &&
    !SKILLS_OR_COMMANDS_SUPPORTED_DRIVERS.has(provider.driver)
      ? gt`${{ provider: providerEntry.displayName }} doesn't expose skills or commands.`
      : null;

  const statusChips: string[] = [];
  if (isSelected) {
    if (isEditingQueuedRun) {
      statusChips.push(gt`Queued edit`);
    } else if (showSelectedChip) {
      statusChips.push(gt`Selected model`);
    }
  }
  const providerIcon = (
    <ProviderInstanceIcon
      driverKind={providerEntry.driverKind}
      displayName={providerEntry.displayName}
      accentColor={providerEntry.accentColor}
      acpRegistryAgentId={providerEntry.acpRegistryAgentId}
      acpRegistryIconUrl={providerEntry.acpRegistryIconUrl}
      size="compact"
      iconClassName="size-4"
    />
  );

  return (
    <div
      className="dropdown-glass isolate contain-paint grid min-h-0 max-h-full grid-rows-[minmax(0,1fr)] overflow-hidden rounded-2xl"
      data-thread-details-model-card
    >
      <ScrollArea scrollFade observeContent className="min-h-0">
        <div className="flex flex-col">
          <ThreadDetailsSection
            headingId="thread-details-model-header"
            title={gt`Model and provider`}
            separated={false}
            showHeading={false}
          >
            <div className="flex flex-col">
              <button
                type="button"
                aria-label={gt`Pool details: ${{ pool: poolTitle }}`}
                aria-expanded={headerExpanded}
                onClick={() => setHeaderExpanded((current) => !current)}
                className="flex min-h-8 w-full cursor-pointer items-center gap-2 rounded-md py-1 ps-2 pe-2.5 text-left text-xs font-medium outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70"
              >
                {providerIcon}
                <span className="flex min-w-0 flex-1 flex-col items-start gap-1">
                  <span className="w-full truncate text-xs font-medium text-foreground">
                    {poolTitle}
                  </span>
                  {statusChips.length > 0 ? (
                    <span className="flex w-full min-w-0 flex-wrap items-center gap-1">
                      {statusChips.map((chip) => (
                        <ModelCardChip key={chip}>{chip}</ModelCardChip>
                      ))}
                    </span>
                  ) : null}
                </span>
                <ChevronDownIcon
                  aria-hidden
                  className={cn(
                    "size-3 shrink-0 text-muted-foreground transition-transform",
                    !headerExpanded && "-rotate-90",
                  )}
                />
              </button>

              {headerExpanded ? (
                <div className="mt-1 flex flex-col gap-1.5 px-2.5 pb-0.5">
                  <div className="flex flex-col gap-0.5">
                    {selectedModel !== null && modelName !== poolTitle ? (
                      <span className="truncate text-2xs font-medium leading-snug text-foreground">
                        {modelName}
                      </span>
                    ) : null}
                    <span className="truncate text-2xs font-medium leading-snug text-foreground/80">
                      {subProvider
                        ? `${providerEntry.displayName} · ${subProvider}`
                        : providerEntry.displayName}
                    </span>
                    {version ? (
                      <span className="truncate font-mono text-2xs leading-snug text-muted-foreground">
                        {gt`Version ${{ version }}`}
                      </span>
                    ) : null}
                    {advisoryMessage ? (
                      <span
                        className={cn(
                          "flex min-w-0 items-center gap-1.5 text-2xs leading-snug",
                          advisoryTone === "error"
                            ? "text-error-foreground"
                            : "text-warning-foreground",
                        )}
                      >
                        <AlertTriangleIcon
                          className={cn(
                            "size-3 shrink-0",
                            advisoryTone === "error" ? "text-error" : "text-warning",
                          )}
                          aria-hidden
                        />
                        <span className="min-w-0 flex-1 truncate">{advisoryMessage}</span>
                      </span>
                    ) : null}
                  </div>

                  {startsFreshSession ? (
                    <span className="text-2xs leading-snug text-muted-foreground">
                      {gt`Starts a new session on next send`}
                    </span>
                  ) : switchesProvider || switchesModel ? (
                    <span className="text-2xs leading-snug text-muted-foreground">
                      {gt`Switches on next send`}
                    </span>
                  ) : null}

                  <div className="flex min-w-0 items-start gap-2">
                    <span
                      aria-hidden
                      className={cn(
                        "mt-1.5 size-1.5 shrink-0 rounded-full",
                        authDotClass(auth.status),
                      )}
                    />
                    <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <span className="truncate text-xs leading-snug text-foreground/85">
                        {authPrimaryLabel}
                      </span>
                      {!canSignIn && authEmail ? (
                        <RedactedSensitiveText
                          key={authEmail}
                          value={authEmail}
                          ariaLabel={gt`Toggle account email visibility`}
                          revealTooltip={gt`Click to reveal email`}
                          hideTooltip={gt`Click to hide email`}
                          className="w-fit max-w-full truncate text-left"
                        />
                      ) : !canSignIn && authFallbackDetail ? (
                        <span className="truncate text-2xs leading-snug text-muted-foreground">
                          {authFallbackDetail}
                        </span>
                      ) : null}
                    </div>
                    {canSignIn ? (
                      <ThreadDetailsControl
                        part="meta"
                        tone="primary"
                        onClick={() => onOpenProviderSetup(provider.instanceId)}
                      >
                        <KeyRoundIcon className="size-3" aria-hidden />
                        {gt`Sign in`}
                      </ThreadDetailsControl>
                    ) : null}
                  </div>
                </div>
              ) : null}
            </div>
          </ThreadDetailsSection>

          {hasUsageSection ? (
            !hasExpandableUsageDetails && usageUnavailableReason !== null ? (
              <UsageUnavailableSection
                headingId="thread-details-model-usage-heading"
                title={gt`Usage`}
                providerDisplayName={providerEntry.displayName}
                reason={usageUnavailableReason}
                appUrl={usageAppUrl}
              />
            ) : (
              <ThreadDetailsSection
                headingId="thread-details-model-usage-heading"
                title={gt`Usage`}
                showHeading={false}
              >
                <div className="flex flex-col">
                  <CollapsibleSectionHeader
                    variant="panel"
                    tone="emphasized"
                    expanded={usageExpanded}
                    onClick={() => setUsageExpanded((current) => !current)}
                    accessory={
                      usageSectionAccessory ? (
                        <span className="shrink-0 font-normal text-muted-foreground tabular-nums">
                          {usageSectionAccessory}
                        </span>
                      ) : undefined
                    }
                  >
                    {gt`Usage`}
                  </CollapsibleSectionHeader>

                  {usageExpanded ? (
                    <div className="mt-1.5 flex flex-col gap-2 pb-0.5">
                      {displayWindows.map((window) => {
                        const threadUsage = threadUsageShareForWindow(
                          provider.instanceId,
                          window,
                          threadRuns,
                        );
                        return (
                          <UsageLimitBarRow
                            key={window.id}
                            window={window}
                            label={resolveUsageWindowDisplayLabel(provider, window, gt)}
                            color={accentColor}
                            now={now}
                            threadUsage={threadUsage}
                          />
                        );
                      })}

                      {displayWindows.length === 0 && usageUnavailableReason !== null ? (
                        <UsageUnavailableRow
                          providerDisplayName={providerEntry.displayName}
                          reason={usageUnavailableReason}
                          appUrl={usageAppUrl}
                        />
                      ) : null}

                      {resetCredits && resetCredits.availableCount > 0 ? (
                        <Link
                          to="/usage"
                          className="flex h-6 min-w-0 items-center gap-2 rounded-lg px-2.5 text-xs text-muted-foreground outline-none hover:bg-black/[0.035] hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring dark:hover:bg-white/[0.08]"
                        >
                          <RotateCcwIcon className="size-3.5 shrink-0" aria-hidden />
                          <span className="min-w-0 flex-1 truncate">
                            {gt`${plural(
                              { count: resetCredits.availableCount },
                              {
                                one: part`${{ count: resetCredits.availableCount }} reset credit`,
                                other: part`${{ count: resetCredits.availableCount }} reset credits`,
                              },
                            )}`}
                          </span>
                        </Link>
                      ) : null}

                      {externalUsage &&
                      !(displayWindows.length === 0 && usageUnavailableReason !== null) ? (
                        <a
                          href={externalUsage.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="flex h-6 min-w-0 items-center gap-2 rounded-lg px-2.5 text-xs text-muted-foreground outline-none hover:bg-black/[0.035] hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring dark:hover:bg-white/[0.08]"
                        >
                          <ExternalLinkIcon className="size-3.5 shrink-0" aria-hidden />
                          <span className="min-w-0 flex-1 truncate">{externalUsage.label}</span>
                        </a>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              </ThreadDetailsSection>
            )
          ) : null}

          {isSelected ? (
            <>
              {subagentCount > 0 || subagentPools.length > 0 ? (
                <SubagentUsageSection
                  environmentId={environmentId}
                  subagentCount={subagentCount}
                  pools={subagentPools}
                  providers={providers}
                  sources={sources}
                  threadRuns={threadRuns}
                  now={now}
                />
              ) : null}

              {mcpUnavailableReason !== null ? (
                <UnknownCapabilitySection
                  headingId="thread-details-provider-mcp-heading"
                  title={gt`MCP servers`}
                  reason={mcpUnavailableReason}
                  testId="thread-details-provider-mcp-unknown"
                />
              ) : (
                <ThreadDetailsMcpSection
                  headingId="thread-details-provider-mcp-heading"
                  title={gt`MCP servers`}
                  servers={providerMcpServers}
                />
              )}

              {skillsCommandsUnavailableReason !== null ? (
                <UnknownCapabilitySection
                  headingId="thread-details-skills-commands-heading"
                  title={gt`Skills · Commands`}
                  reason={skillsCommandsUnavailableReason}
                  testId="thread-details-skills-commands-unknown"
                />
              ) : (
                <CollapsibleSkillsAndCommandsSection skills={skillNames} commands={commandNames} />
              )}
            </>
          ) : null}

          {headerExpanded ? (
            <ThreadDetailsModeLimitsSection
              headingId="thread-details-provider-mode-limits-heading"
              title={gt`Provider restrictions`}
              limits={providerModeLimits}
            />
          ) : null}
        </div>
      </ScrollArea>
    </div>
  );
}
