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
  resolveRunUsageLimitWindows,
} from "@t3tools/shared/usageLimits";
import { limitsNotice } from "@t3tools/shared/usageLimitsCopy";
import { Link } from "@tanstack/react-router";
import { useGT, useMessages } from "gt-react";
import {
  AlertTriangleIcon,
  BoxIcon,
  ChevronDownIcon,
  ExternalLinkIcon,
  KeyRoundIcon,
  RotateCcwIcon,
  TerminalIcon,
} from "lucide-react";
import { useState } from "react";

import { cn } from "~/lib/utils";
import { useNowMinute } from "../../hooks/useNowMinute";
import { usePrimarySettings } from "../../hooks/useSettings";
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
  buildThreadQuotaPoolCards,
  filterDisplayWindowsForPool,
  resolveQuotaPoolDescriptor,
  resolveThreadDetailsLimits,
  resolveThreadHttpQuotas,
  type ThreadPoolContextCoverage,
  type ThreadPoolHistoryRun,
} from "./ThreadDetailsUsage.logic";
import { useLiveProviderUsageRefresh } from "./useLiveProviderUsageRefresh";

export type ThreadUsageLimitRun = Pick<
  OrchestrationV2Run,
  "modelSelection" | "usageLimitsBefore" | "usageLimitsAfter"
> &
  Partial<
    Pick<
      ThreadPoolHistoryRun,
      "id" | "status" | "startedAt" | "providerInstanceId" | "freshContext"
    >
  >;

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
  /** Whether this quota pool has executed runs in the thread's history. */
  readonly inThreadHistory?: boolean;
  /** Whether this quota pool matches the currently selected composer/edit model. */
  readonly isSelected?: boolean;
  /** Shows context build-up across executed turns for this quota pool. */
  readonly contextCoverage?: ThreadPoolContextCoverage | null;
  /** Shows only the header row; pressing it calls `onExpand`. */
  readonly collapsed?: boolean;
  readonly onExpand?: () => void;
}

const WINDOW_RESET_TOLERANCE_MS = 60_000;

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

function sumThreadUsedPercentForWindow(input: {
  readonly provider: Pick<ServerProvider, "instanceId" | "driver">;
  readonly window: ServerProviderUsageWindow;
  readonly runs: ReadonlyArray<ThreadUsageLimitRun>;
}): number {
  const currentResetMs = input.window.resetsAt ? Date.parse(input.window.resetsAt) : Number.NaN;
  const windowStartMs =
    Number.isFinite(currentResetMs) && input.window.windowDurationMins !== undefined
      ? currentResetMs - input.window.windowDurationMins * 60_000
      : Number.NaN;

  let totalDelta = 0;
  for (const run of input.runs) {
    if (run.modelSelection.instanceId !== input.provider.instanceId) continue;
    if (run.usageLimitsAfter === undefined) continue;
    const deltas = resolveRunUsageLimitWindows({
      driver: input.provider.driver,
      model: run.modelSelection.model,
      before: run.usageLimitsBefore,
      after: run.usageLimitsAfter,
    });
    const match = deltas.find((entry) => entry.id === input.window.id);
    if (!match || match.usedDelta <= 0) continue;

    const runResetMs = match.windowAfter.resetsAt
      ? Date.parse(match.windowAfter.resetsAt)
      : Number.NaN;
    if (
      Number.isFinite(currentResetMs) &&
      Number.isFinite(runResetMs) &&
      currentResetMs > runResetMs + WINDOW_RESET_TOLERANCE_MS
    ) {
      continue;
    }
    if (
      Number.isFinite(windowStartMs) &&
      match.afterAtMs > 0 &&
      match.afterAtMs < windowStartMs - WINDOW_RESET_TOLERANCE_MS
    ) {
      continue;
    }
    totalDelta += match.usedDelta;
  }

  return Number(Math.max(0, totalDelta).toPrecision(12));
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
          {gt("Unknown")}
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
  const title = hasBoth
    ? gt("Skills · Commands")
    : skills.length > 0
      ? gt("Skills")
      : gt("Commands");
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
                    <span className="text-xs font-medium text-foreground/85">{gt("Skills")}</span>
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
                    <span className="text-xs font-medium text-foreground/85">{gt("Commands")}</span>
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
      return gt("{timeLeft}% of {days} day window left", {
        timeLeft,
        days: mins / (24 * 60),
      });
    }
    if (mins % 60 === 0) {
      return gt("{timeLeft}% of {hours} hour window left", {
        timeLeft,
        hours: mins / 60,
      });
    }
    if (mins >= 24 * 60) {
      return gt("{timeLeft}% of {days} day window left", {
        timeLeft,
        days: Math.round(mins / (24 * 60)),
      });
    }
    if (mins >= 60) {
      return gt("{timeLeft}% of {hours} hour window left", {
        timeLeft,
        hours: Math.round(mins / 60),
      });
    }
    return gt("{timeLeft}% of {minutes} minute window left", {
      timeLeft,
      minutes: mins,
    });
  }
  if (window.kind === "session") {
    return gt("{timeLeft}% of {hours} hour window left", { timeLeft, hours: 5 });
  }
  if (window.kind === "weekly") {
    return gt("{timeLeft}% of {days} day window left", { timeLeft, days: 7 });
  }
  if (window.kind === "monthly") {
    return gt("{timeLeft}% of {days} day window left", { timeLeft, days: 30 });
  }
  return gt("{timeLeft}% of window left", { timeLeft });
}

/** Matches PR #9's timeline tooltip usage bar: h-4 rounded-md bg-muted, opacity-35 remaining fill, outlined diagonal pinstripe thread-used segment, and clipped pace tick. */
function UsageLimitBarRow({
  window,
  color,
  now,
  threadUsedPercent = 0,
}: {
  readonly window: ServerProviderUsageWindow;
  readonly color: string;
  readonly now: number;
  readonly threadUsedPercent?: number;
}) {
  const gt = useGT();
  const m = useMessages();
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  const remaining = remainingPercent(window);
  const spent = Math.max(0, 100 - remaining);
  const clampedThreadUsed = Math.max(0, Math.min(spent, threadUsedPercent));
  const pace = paceOf(window, now);
  const timeLeft = paceRemainingPercent(window, now);
  const paceTickLeft = timeLeft !== null ? `clamp(3px, ${timeLeft}%, calc(100% - 3px))` : null;
  const windowTimeLeftLabel = timeLeft !== null ? formatWindowTimeLeft(window, timeLeft, gt) : null;
  const resetsAt = window.resetsAt
    ? formatUpcomingTimestamp(window.resetsAt, timestampFormat, now, undefined, m)
    : null;

  const summary = [
    gt("{label}: {remaining}% usage left", { label: window.label, remaining }),
    windowTimeLeftLabel,
    resetsAt ? gt("Resets {resetsAt}", { resetsAt }) : null,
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
          {window.label}
        </Link>
        <span className="flex shrink-0 items-center gap-1.5 font-medium text-foreground tabular-nums">
          {pace ? <PaceIcon pace={pace} /> : null}
          <span>{gt("{remaining}% left", { remaining })}</span>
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
            <span className="text-foreground">{gt("{remaining}% usage left", { remaining })}</span>
            {windowTimeLeftLabel ? (
              <span className="text-muted-foreground">{windowTimeLeftLabel}</span>
            ) : null}
            {clampedThreadUsed > 0 && formatRunUsageUsedPercent(clampedThreadUsed) !== "0" ? (
              <span className="text-muted-foreground">
                {gt("{percent}% used in this thread", {
                  percent: formatRunUsageUsedPercent(clampedThreadUsed),
                })}
              </span>
            ) : null}
            {resetsAt ? (
              <span className="text-muted-foreground">{gt("Resets {resetsAt}", { resetsAt })}</span>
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
            {clampedThreadUsed > 0 ? (
              <span
                aria-hidden
                data-testid={`model-card-usage-delta-${window.id}`}
                className={cn(
                  "absolute inset-y-0 block box-border",
                  remaining === 0 ? "rounded-md" : "rounded-r-md",
                )}
                style={{
                  left: `${remaining}%`,
                  width: `${clampedThreadUsed}%`,
                  minWidth: "4px",
                  border: `1px solid color-mix(in oklch, ${color} 80%, transparent)`,
                  backgroundImage: `repeating-linear-gradient(135deg, color-mix(in oklch, ${color} 45%, transparent) 0 1.5px, transparent 1.5px 5px)`,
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

function PoolContextBuildUpBar({
  coverage,
  color,
}: {
  readonly coverage: ThreadPoolContextCoverage;
  readonly color: string;
}) {
  const gt = useGT();
  const statusLabel =
    coverage.nativeTurns === 0
      ? gt("Handoff on send")
      : coverage.turnsBehind === 0
        ? gt("Up to date")
        : gt("{covered}/{total} turns", {
            covered: coverage.coveredTurns,
            total: coverage.totalTurns,
          });
  const ariaLabel = gt("Thread context: {status}", { status: statusLabel });

  return (
    <div className="flex flex-col gap-1 px-2.5" data-testid="model-card-context-buildup">
      <div className="flex items-center justify-between gap-2 text-2xs leading-none">
        <span className="truncate text-muted-foreground">{gt("Context")}</span>
        <span className="shrink-0 font-medium text-foreground tabular-nums">{statusLabel}</span>
      </div>
      <SharedTooltipTrigger
        render={
          <div
            tabIndex={0}
            aria-label={ariaLabel}
            className="flex h-4 w-full gap-px overflow-hidden rounded-md bg-muted outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          />
        }
        label={
          <div className="flex flex-col gap-0.5">
            <span className="text-foreground">
              {gt("{native} of {total} turns run in this pool", {
                native: coverage.nativeTurns,
                total: coverage.totalTurns,
              })}
            </span>
            {coverage.handoffTurns > 0 ? (
              <span className="text-muted-foreground">
                {gt("{handoff} earlier turns included via handoff", {
                  handoff: coverage.handoffTurns,
                })}
              </span>
            ) : null}
            {coverage.turnsBehind > 0 ? (
              <span className="text-muted-foreground">
                {gt("{behind} newer turns not yet in context", {
                  behind: coverage.turnsBehind,
                })}
              </span>
            ) : (
              <span className="text-muted-foreground">{gt("Up to date with thread")}</span>
            )}
          </div>
        }
      >
        {coverage.segments.map((segment) => (
          <span
            key={segment.runId}
            aria-hidden
            data-context-segment={segment.kind}
            className="h-full flex-1"
            style={
              segment.kind === "native"
                ? { backgroundColor: color, opacity: 0.5 }
                : segment.kind === "handoff"
                  ? {
                      backgroundImage: `repeating-linear-gradient(135deg, color-mix(in oklch, ${color} 45%, transparent) 0 1.5px, transparent 1.5px 5px)`,
                    }
                  : undefined
            }
          />
        ))}
      </SharedTooltipTrigger>
    </div>
  );
}

/**
 * Quota pool panels for every pool used in the thread history plus the currently selected pool.
 * Opening one collapses the others when more than one pool is present.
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
  const selectedPoolKey =
    pools.find((pool) => pool.isSelected)?.poolKey ?? pools[0]?.poolKey ?? null;
  const [expandedPoolKey, setExpandedPoolKey] = useState<string | null>(null);
  if (pools.length === 0) return null;
  if (pools.length === 1) {
    const only = pools[0]!;
    return (
      <ThreadDetailsModelCard
        {...props}
        providerEntry={only.providerEntry}
        selectedModel={only.selectedModel}
        poolTitle={only.poolTitle}
        inThreadHistory={only.inThreadHistory}
        isSelected={only.isSelected}
        contextCoverage={only.contextCoverage}
      />
    );
  }
  const activeExpandedKey =
    expandedPoolKey !== null && pools.some((pool) => pool.poolKey === expandedPoolKey)
      ? expandedPoolKey
      : selectedPoolKey;
  return (
    <div className="flex min-h-0 min-w-0 flex-col gap-2.5" data-thread-details-model-cards>
      {pools.map((pool) => (
        <ThreadDetailsModelCard
          key={pool.poolKey}
          {...props}
          providerEntry={pool.providerEntry}
          selectedModel={pool.selectedModel}
          poolTitle={pool.poolTitle}
          inThreadHistory={pool.inThreadHistory}
          isSelected={pool.isSelected}
          isEditingQueuedRun={pool.isSelected ? props.isEditingQueuedRun : false}
          mcpServers={pool.isSelected ? props.mcpServers : []}
          runtimeModeLimits={pool.isSelected ? props.runtimeModeLimits : []}
          contextCoverage={pool.contextCoverage}
          collapsed={activeExpandedKey !== pool.poolKey}
          onExpand={() => setExpandedPoolKey(pool.poolKey)}
        />
      ))}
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
  inThreadHistory = false,
  isSelected = true,
  contextCoverage = null,
  collapsed = false,
  onExpand,
}: ThreadDetailsModelCardProps) {
  const gt = useGT();
  const m = useMessages();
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
  useLiveProviderUsageRefresh({
    environmentId,
    instanceId: provider?.instanceId ?? null,
    includeSharedSources:
      provider !== null &&
      (instanceHubs(provider, sources).length > 0 ||
        resolveThreadHttpQuotas(provider.instanceId, sources).length > 0),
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
      return auth.label ?? gt("Authenticated", { $context: "provider auth status" });
    }
    if (auth.status === "unauthenticated") {
      return gt("Signed out", { $context: "provider auth status" });
    }
    return auth.label ?? gt("Auth unknown", { $context: "provider auth status" });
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
        gt("Provider version is incompatible", { $context: "provider health advisory" })
      );
    }
    if (provider.status === "error" || provider.status === "warning") {
      return (
        provider.message ??
        provider.unavailableReason ??
        gt("Provider needs attention", { $context: "provider health advisory" })
      );
    }
    if (
      provider.versionAdvisory?.status === "behind_latest" &&
      provider.versionAdvisory.latestVersion
    ) {
      return gt("Update available ({version})", {
        version: provider.versionAdvisory.latestVersion,
      });
    }
    return null;
  })();
  const advisoryTone =
    provider.status === "error" || provider.compatibilityAdvisory?.status === "broken"
      ? "error"
      : "warning";

  const resolvedLimits = resolveThreadDetailsLimits(
    provider.instanceId,
    selectedModel,
    providers,
    sources,
    now,
  );
  const httpQuotas = resolveThreadHttpQuotas(provider.instanceId, sources);
  const poolTitle = poolTitleProp ?? resolveQuotaPoolDescriptor(providerEntry, selectedModel).title;
  const rawDisplayWindows: ReadonlyArray<ServerProviderUsageWindow> = (() => {
    const out: ServerProviderUsageWindow[] = [];
    if (resolvedLimits?.kind === "instance" && limitsNotice(resolvedLimits.limits) === null) {
      out.push(...resolvedLimits.limits.windows);
    } else if (resolvedLimits?.kind === "pool") {
      for (const poolWindow of resolvedLimits.windows) {
        out.push({
          id: poolWindow.id,
          kind: poolWindow.kind,
          label: poolWindow.label,
          usedPercent: Math.max(0, Math.min(100, 100 - poolWindow.remainingPercent)),
        });
      }
    }
    for (const quota of httpQuotas) {
      out.push(quota.window);
    }
    return out;
  })();
  const displayWindows = filterDisplayWindowsForPool(provider, selectedModel, rawDisplayWindows);
  const isSignedOut = auth.status === "unauthenticated";

  const usageUnavailableReason = (() => {
    if (displayWindows.length > 0 || isSignedOut) return null;
    if (resolvedLimits?.kind === "instance") {
      const notice = limitsNotice(resolvedLimits.limits, m);
      if (notice !== null) return notice;
    }
    return gt("{provider} doesn't expose usage limits.", { provider: providerEntry.displayName });
  })();

  const resetCredits = provider.usageLimits?.resetCredits;
  const externalUsage = provider.usageLimits?.externalUsage;
  const hasContextBar = contextCoverage !== null && contextCoverage.totalTurns > 0;
  const hasUsageSection =
    displayWindows.length > 0 ||
    hasContextBar ||
    usageUnavailableReason !== null ||
    Boolean(resetCredits && resetCredits.availableCount > 0) ||
    Boolean(externalUsage);

  const usageHeaderSummary = (() => {
    if (displayWindows.length === 0) {
      return usageUnavailableReason !== null ? gt("Unknown") : "";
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
      ? gt("{provider} doesn't expose its configured MCP servers.", {
          provider: providerEntry.displayName,
        })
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
      ? gt("{provider} doesn't expose skills or commands.", {
          provider: providerEntry.displayName,
        })
      : null;

  const statusChips: string[] = [];
  if (inThreadHistory) {
    statusChips.push(gt("Thread history"));
  }
  if (isSelected) {
    if (isEditingQueuedRun) {
      statusChips.push(gt("Queued edit"));
    } else if (inThreadHistory || onExpand !== undefined) {
      statusChips.push(gt("Selected"));
    }
  }
  const hasMultipleStatusChips = statusChips.length > 1;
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

  if (collapsed) {
    return (
      <div
        className="dropdown-glass isolate min-w-0 shrink-0 overflow-hidden rounded-2xl p-1.5"
        data-thread-details-model-card
        data-collapsed="true"
      >
        <button
          type="button"
          aria-label={gt("Show {pool} details", { pool: poolTitle })}
          aria-expanded={false}
          onClick={onExpand}
          className="flex min-h-8 w-full cursor-pointer items-center gap-2 rounded-md py-1 ps-2 pe-2.5 text-left text-xs font-medium outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70"
        >
          {providerIcon}
          <span className="flex min-w-0 flex-1 flex-col items-start gap-1">
            <span className="w-full truncate text-left text-xs font-medium text-muted-foreground">
              {poolTitle}
            </span>
            {hasMultipleStatusChips ? (
              <>
                <span className="flex w-full min-w-0 flex-wrap items-center gap-1">
                  {statusChips.map((chip) => (
                    <ModelCardChip key={chip}>{chip}</ModelCardChip>
                  ))}
                </span>
                {usageHeaderSummary ? (
                  <span className="w-full truncate text-2xs text-muted-foreground tabular-nums">
                    {usageHeaderSummary}
                  </span>
                ) : null}
              </>
            ) : (
              <span className="flex w-full min-w-0 items-center gap-1.5">
                {statusChips.map((chip) => (
                  <ModelCardChip key={chip}>{chip}</ModelCardChip>
                ))}
                {usageHeaderSummary ? (
                  <span className="truncate text-2xs text-muted-foreground tabular-nums">
                    {usageHeaderSummary}
                  </span>
                ) : null}
              </span>
            )}
          </span>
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
    >
      <ScrollArea scrollFade observeContent className="min-h-0">
        <div className="flex flex-col">
          <ThreadDetailsSection
            headingId="thread-details-model-header"
            title={gt("Model and provider")}
            separated={false}
            showHeading={false}
          >
            <div className="flex flex-col">
              <button
                type="button"
                aria-label={gt("Pool details: {pool}", { pool: poolTitle })}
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
                        {gt("Version {version}", { version })}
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
                      {gt("Starts a new session on next send")}
                    </span>
                  ) : switchesProvider || switchesModel ? (
                    <span className="text-2xs leading-snug text-muted-foreground">
                      {gt("Switches on next send")}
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
                          ariaLabel={gt("Toggle account email visibility")}
                          revealTooltip={gt("Click to reveal email")}
                          hideTooltip={gt("Click to hide email")}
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
                        {gt("Sign in")}
                      </ThreadDetailsControl>
                    ) : null}
                  </div>
                </div>
              ) : null}
            </div>
          </ThreadDetailsSection>

          {hasUsageSection ? (
            <ThreadDetailsSection
              headingId="thread-details-model-usage-heading"
              title={gt("Usage")}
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
                  {gt("Usage")}
                </CollapsibleSectionHeader>

                {usageExpanded ? (
                  <div className="mt-1.5 flex flex-col gap-2 pb-0.5">
                    {displayWindows.map((window) => {
                      const threadUsedPercent = sumThreadUsedPercentForWindow({
                        provider,
                        window,
                        runs: threadRuns,
                      });
                      return (
                        <UsageLimitBarRow
                          key={window.id}
                          window={window}
                          color={accentColor}
                          now={now}
                          threadUsedPercent={threadUsedPercent}
                        />
                      );
                    })}

                    {displayWindows.length === 0 && usageUnavailableReason !== null ? (
                      <div
                        className="flex items-center justify-between gap-2 px-2.5 text-2xs leading-none"
                        data-testid="model-card-usage-unknown"
                      >
                        <span className="truncate text-muted-foreground">{gt("Usage limits")}</span>
                        <SharedTooltipTrigger
                          render={
                            <span
                              tabIndex={0}
                              className="shrink-0 cursor-default rounded-sm font-medium text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                            />
                          }
                          label={usageUnavailableReason}
                        >
                          {gt("Unknown")}
                        </SharedTooltipTrigger>
                      </div>
                    ) : null}

                    {hasContextBar && contextCoverage !== null ? (
                      <PoolContextBuildUpBar coverage={contextCoverage} color={accentColor} />
                    ) : null}

                    {resetCredits && resetCredits.availableCount > 0 ? (
                      <Link
                        to="/usage"
                        className="flex h-6 min-w-0 items-center gap-2 rounded-lg px-2.5 text-xs text-muted-foreground outline-none hover:bg-black/[0.035] hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring dark:hover:bg-white/[0.08]"
                      >
                        <RotateCcwIcon className="size-3.5 shrink-0" aria-hidden />
                        <span className="min-w-0 flex-1 truncate">
                          {gt(
                            "{count, plural, one {{count} reset credit} other {{count} reset credits}}",
                            { count: resetCredits.availableCount },
                          )}
                        </span>
                      </Link>
                    ) : null}

                    {externalUsage ? (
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
          ) : null}

          {isSelected ? (
            <>
              {mcpUnavailableReason !== null ? (
                <UnknownCapabilitySection
                  headingId="thread-details-provider-mcp-heading"
                  title={gt("MCP servers")}
                  reason={mcpUnavailableReason}
                  testId="thread-details-provider-mcp-unknown"
                />
              ) : (
                <ThreadDetailsMcpSection
                  headingId="thread-details-provider-mcp-heading"
                  title={gt("MCP servers")}
                  servers={providerMcpServers}
                />
              )}

              {skillsCommandsUnavailableReason !== null ? (
                <UnknownCapabilitySection
                  headingId="thread-details-skills-commands-heading"
                  title={gt("Skills · Commands")}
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
              title={gt("Provider restrictions")}
              limits={providerModeLimits}
            />
          ) : null}
        </div>
      </ScrollArea>
    </div>
  );
}
