import {
  resolveTimelineMinimapPreview,
  type TimelineMinimapItem,
  type TimelineMinimapUsage,
} from "./timelineMinimapItems";
import {
  useImperativeHandle,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent,
  type Ref,
} from "react";
import { normalizeProviderAccentColor } from "@t3tools/client-runtime/state/provider-instance-display";
import {
  formatRunUsageUsedPercent,
  paceRemainingPercent,
  type RunUsageLimitWindowDelta,
} from "@t3tools/shared/usageLimits";
import { T, useGT } from "gt-react";
import { ChevronDownIcon, ChevronUpIcon } from "lucide-react";
import { isElectron } from "~/env";
import { setMinimapAudioActive, useMinimapAudioSync } from "./minimapAudioSync";
import { Button } from "../ui/button";
import {
  resolveTimelineMinimapHasPersistentGutter,
  resolveTimelineMinimapHeightStyle,
  resolveTimelineMinimapIndexFromPointer,
  resolveTimelineMinimapMarkCount,
  resolveTimelineMinimapMarkIndex,
  resolveTimelineMinimapTopPercent,
  TIMELINE_MINIMAP_MIN_ITEMS,
} from "./MessagesTimeline.logic";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { barColor } from "../usage/UsageLimits";
import { cn } from "~/lib/utils";
import { getDocumentActivity, subscribeDocumentActivity } from "~/lib/documentActivity";
import { observeResize } from "~/lib/observeResize";
import { COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS } from "~/workspaceTitlebar";

function observeSyncedWave(wave: HTMLSpanElement | null) {
  return observeMinimapWave(wave, true);
}

function observeMinimapWave(wave: HTMLSpanElement | null, sync = false) {
  const view = wave?.ownerDocument.defaultView;
  const rail = wave?.parentElement;
  if (!wave || !view || !rail) return;
  const motion = sync ? view.matchMedia("(prefers-reduced-motion: reduce)") : null;
  const update = () => {
    const { visible, focused } = getDocumentActivity(view);
    wave.hidden = !visible || !focused;
    if (motion)
      setMinimapAudioActive(
        rail,
        !wave.hidden && wave.hasAttribute("data-in-view") && !motion.matches,
      );
  };
  update();
  motion?.addEventListener("change", update);
  const unsubscribe = subscribeDocumentActivity(update, view);
  const observer = new view.IntersectionObserver((entries) => {
    wave.toggleAttribute("data-in-view", entries.at(-1)?.isIntersecting ?? false);
    update();
  });
  observer.observe(wave);
  return () => {
    motion?.removeEventListener("change", update);
    if (motion) setMinimapAudioActive(rail, false);
    unsubscribe();
    observer.takeRecords();
    observer.disconnect();
  };
}

// A release outside the window can skip `mouseup`, so the next button-free
// `mousemove` also counts.
function onMouseButtonsReleased(target: HTMLElement, onRelease: () => void): () => void {
  const view = target.ownerDocument.defaultView ?? window;
  const check = (event: globalThis.MouseEvent) => {
    if (event.buttons !== 0) return;
    stop();
    onRelease();
  };
  const stop = () => {
    view.removeEventListener("mouseup", check);
    view.removeEventListener("mousemove", check);
  };
  view.addEventListener("mouseup", check);
  view.addEventListener("mousemove", check);
  return stop;
}

export function TimelineMinimap({
  ref,
  gutter,
  items,
  stripMap,
  onWheel,
  onSelect,
}: {
  gutter: number;
  ref: Ref<{ setCurrentIndex(index: number | null): void; setAtEnd(atEnd: boolean): void }>;
  items: ReadonlyArray<TimelineMinimapItem>;
  stripMap: Map<string, HTMLSpanElement>;
  onWheel: (event: WheelEvent) => void;
  onSelect: (item: TimelineMinimapItem) => void;
}) {
  const gt = useGT();
  const [sync] = useMinimapAudioSync();
  const [activeIndex, setActiveIndex] = useState<number | null>(null);
  // Owned here, not by the timeline, so scroll and streaming re-render only the minimap.
  const [currentIndex, setCurrentIndex] = useState<number | null>(null);
  const [atEnd, setAtEnd] = useState(false);
  useImperativeHandle(ref, () => ({ setCurrentIndex, setAtEnd }));
  const wheelTargetRef = (node: HTMLDivElement | null) => {
    if (!node) return;
    node.addEventListener("wheel", onWheel, { passive: false });
    return () => node.removeEventListener("wheel", onWheel);
  };

  const [railHeight, setRailHeight] = useState(0);
  const railRef = (node: HTMLDivElement | null) => {
    if (!node) return;
    setRailHeight(node.getBoundingClientRect().height);
    return observeResize(node, ([entry]) => {
      if (entry) setRailHeight(entry.contentRect.height);
    });
  };

  const pressedOnStripRef = useRef(false);
  const [passThrough, setPassThrough] = useState(false);

  const resolvedActiveIndex =
    activeIndex !== null && activeIndex < items.length ? activeIndex : null;
  const activeItem = resolveTimelineMinimapPreview(
    resolvedActiveIndex === null ? null : (items[resolvedActiveIndex] ?? null),
  );
  const hasPersistentGutter = resolveTimelineMinimapHasPersistentGutter(gutter);
  // The arrows fit at 46px, even when the rail still needs hover to appear.
  const hasNavigationRoom = gutter >= 46;
  const navigationInteractive = hasNavigationRoom && !passThrough;
  const activeTopPercent =
    resolvedActiveIndex === null
      ? 0
      : resolveTimelineMinimapTopPercent(resolvedActiveIndex, items.length);
  const resolvedCurrentIndex =
    currentIndex !== null && currentIndex >= 0 && currentIndex < items.length ? currentIndex : null;
  const previousItem =
    resolvedCurrentIndex === null ? null : (items[resolvedCurrentIndex - 1] ?? null);
  const nextItem =
    resolvedCurrentIndex === null || atEnd ? null : (items[resolvedCurrentIndex + 1] ?? null);

  // A rail too short for every item groups neighbours onto one strip; the pointer and
  // keyboard still resolve single items.
  const markCount = resolveTimelineMinimapMarkCount(items.length, railHeight);
  const marks: TimelineMinimapItem[][] = Array.from({ length: markCount }, () => []);
  for (const [index, item] of items.entries()) {
    marks[resolveTimelineMinimapMarkIndex(index, items.length, markCount)]?.push(item);
  }
  const activeMarkIndex =
    resolvedActiveIndex === null
      ? null
      : resolveTimelineMinimapMarkIndex(resolvedActiveIndex, items.length, markCount);

  const resolveActiveIndexFromPointer = (event: MouseEvent<HTMLElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    return resolveTimelineMinimapIndexFromPointer({
      itemCount: items.length,
      railTop: rect.top,
      railHeight: rect.height,
      pointerY: event.clientY,
    });
  };

  const updateActiveIndexFromPointer = (event: MouseEvent<HTMLElement>) => {
    const nextIndex = resolveActiveIndexFromPointer(event);
    setActiveIndex(nextIndex);
  };

  const moveActiveIndex = (delta: number) => {
    setActiveIndex((current) => {
      const base = current ?? resolvedCurrentIndex ?? 0;
      return Math.max(0, Math.min(items.length - 1, base + delta));
    });
  };

  if (items.length < TIMELINE_MINIMAP_MIN_ITEMS) {
    return null;
  }

  return (
    <div
      className={cn(
        "pointer-events-none absolute bottom-0 left-0 top-[calc(-1*var(--chat-header-height,0px))] z-40",
        hasPersistentGutter
          ? "opacity-100"
          : "hidden opacity-0 transition-opacity duration-150 hover:opacity-100 focus-within:opacity-100 [@media(pointer:fine)]:block",
      )}
      data-testid="timeline-minimap"
      style={{ width: gutter }}
      data-persistent-gutter={hasPersistentGutter ? "true" : "false"}
      ref={wheelTargetRef}
    >
      <div
        className={cn(
          "grid h-full w-full items-center select-none",
          // Keep the arrows clear of the collapsed sidebar handle, which ends at x=24px.
          hasNavigationRoom && "grid-cols-[minmax(0,max-content)_minmax(1rem,1fr)]",
        )}
      >
        {hasNavigationRoom ? (
          <span
            className={cn(
              "pl-(--workspace-gutter-start) [[data-panel-animations=true]_&]:motion-safe:transition-[padding-left] [[data-panel-animations=true]_&]:motion-safe:duration-(--panel-animation-duration) [[data-panel-animations=true]_&]:motion-safe:ease-out",
              COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS,
            )}
          />
        ) : null}
        <div
          className={cn(
            "relative w-full",
            hasNavigationRoom ? "max-w-10" : "max-w-2",
            gutter > 0 && !passThrough ? "pointer-events-auto" : "pointer-events-none",
          )}
          ref={railRef}
          onMouseDown={(event) => {
            if (pressedOnStripRef.current) return;
            pressedOnStripRef.current = true;
            onMouseButtonsReleased(event.currentTarget, () => {
              pressedOnStripRef.current = false;
            });
          }}
          onMouseMove={(event) => {
            if (event.buttons === 0 || pressedOnStripRef.current || passThrough) return;
            setPassThrough(true);
            onMouseButtonsReleased(event.currentTarget, () => setPassThrough(false));
          }}
          style={{ height: resolveTimelineMinimapHeightStyle(items.length) }}
        >
          <TimelineMinimapNavigationButton
            direction="previous"
            disabled={previousItem === null}
            interactive={navigationInteractive}
            onClick={() => {
              if (previousItem) onSelect(previousItem);
            }}
          />
          <button
            aria-label={gt`Jump to message: ${{ text: activeItem?.userText ?? gt`User message` }}`}
            className="absolute inset-y-0 left-0 w-full cursor-pointer bg-transparent before:absolute before:inset-x-0 before:-inset-y-1 before:content-[''] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70"
            onBlur={() => setActiveIndex(null)}
            onClick={(event) => {
              const nextIndex = resolveActiveIndexFromPointer(event);
              const selectedItem = nextIndex === null ? null : (items[nextIndex] ?? null);
              if (selectedItem) {
                onSelect(selectedItem);
              }
              event.currentTarget.blur();
            }}
            onFocus={() => setActiveIndex((current) => current ?? resolvedCurrentIndex ?? 0)}
            // Capture so Escape dismisses the preview before embedded side-chat bubble listeners.
            onKeyDownCapture={(event) => {
              if (event.key !== "Escape" || activeItem === null || event.defaultPrevented) return;
              if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
              event.preventDefault();
              event.stopPropagation();
              setActiveIndex(null);
            }}
            onKeyDown={(event) => {
              if (event.key === "ArrowDown") {
                event.preventDefault();
                moveActiveIndex(1);
              } else if (event.key === "ArrowUp") {
                event.preventDefault();
                moveActiveIndex(-1);
              } else if (event.key === "Home") {
                event.preventDefault();
                setActiveIndex(0);
              } else if (event.key === "End") {
                event.preventDefault();
                setActiveIndex(items.length - 1);
              } else if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                if (activeItem) {
                  onSelect(activeItem);
                }
              }
            }}
            onMouseLeave={() => setActiveIndex(null)}
            onMouseMove={(event) => {
              if (event.buttons !== 0 && !pressedOnStripRef.current) return;
              updateActiveIndexFromPointer(event);
            }}
            onMouseDown={(event) => event.preventDefault()}
            type="button"
          >
            {hasPersistentGutter && railHeight > 0 ? (
              <span
                aria-hidden="true"
                ref={isElectron && sync ? observeSyncedWave : observeMinimapWave}
                className="minimap-wave pointer-events-none absolute -inset-y-px right-0 left-[min(0.5rem,33.333%)] max-w-3 overflow-hidden"
                style={{ maskSize: `100% ${railHeight / (markCount - 1)}px` }}
              />
            ) : null}
            {marks.map((markItems, index) => {
              const top = `${resolveTimelineMinimapTopPercent(index, markCount)}%`;
              const activeDistance =
                activeMarkIndex === null ? null : Math.abs(index - activeMarkIndex);
              return (
                // Compositor-friendly on purpose: in-view state and the hover
                // fisheye animate constantly (every scroll tick and streaming
                // update flips a band of strips), so the strip animates only
                // transform and opacity.
                <span
                  aria-hidden="true"
                  className={cn(
                    "pointer-events-none absolute left-0 h-0.5 w-6 origin-left -translate-y-1/2 rounded-full transition-transform duration-150 after:absolute after:inset-0 after:rounded-full after:bg-foreground/55 after:opacity-0 after:transition-opacity after:duration-150 data-[in-view=true]:after:opacity-100",
                    hasNavigationRoom && "max-w-full",
                    activeDistance === 0 ? "bg-muted-foreground/60" : "bg-muted-foreground/25",
                    activeDistance === 0
                      ? "scale-x-100"
                      : activeDistance === 1
                        ? "scale-x-[0.667]"
                        : activeDistance === 2
                          ? "scale-x-[0.417]"
                          : "scale-x-[0.333]",
                  )}
                  data-in-view="false"
                  data-minimap-strip
                  key={markItems[0]?.id ?? index}
                  ref={(node) => {
                    if (!node) return;
                    for (const item of markItems) stripMap.set(item.id, node);
                    return () => {
                      for (const item of markItems) {
                        if (stripMap.get(item.id) === node) stripMap.delete(item.id);
                      }
                    };
                  }}
                  style={
                    {
                      top,
                      "--beat": `var(--beat-${5 - Math.abs((index % 10) - 5)}, 0.333)`,
                    } as CSSProperties
                  }
                />
              );
            })}
            {activeItem ? (
              // Display-only: it overlaps the message column, and the strip keeps tracking beneath it.
              <span
                className="pointer-events-none absolute left-8 w-80 -translate-y-1/2"
                style={{ top: `${activeTopPercent}%` }}
              >
                <span className="dropdown-glass block rounded-xl p-3 text-left text-popover-foreground shadow-xl shadow-black/25">
                  <span className="block max-w-full overflow-hidden text-ellipsis whitespace-nowrap text-sm font-medium leading-5">
                    {activeItem.userText ?? <T>User message</T>}
                  </span>
                  {activeItem.assistantText ? (
                    <span
                      className="mt-1 max-h-[3.75rem] overflow-hidden text-muted-foreground text-sm leading-5"
                      style={{
                        display: "-webkit-box",
                        WebkitBoxOrient: "vertical",
                        WebkitLineClamp: 3,
                      }}
                    >
                      {activeItem.assistantText}
                    </span>
                  ) : null}
                  {activeItem.usage &&
                  (activeItem.usage.windows.length > 0 ||
                    activeItem.usage.unavailable !== undefined) ? (
                    <TimelineMinimapUsageBars usage={activeItem.usage} />
                  ) : null}
                </span>
              </span>
            ) : null}
          </button>
          <TimelineMinimapNavigationButton
            direction="next"
            disabled={nextItem === null}
            interactive={navigationInteractive}
            onClick={() => {
              if (nextItem) onSelect(nextItem);
            }}
          />
        </div>
      </div>
    </div>
  );
}

function TimelineMinimapUsageBars({ usage }: { readonly usage: TimelineMinimapUsage }) {
  const gt = useGT();
  const color = normalizeProviderAccentColor(usage.accentColor) ?? barColor(usage.driver);
  if (usage.windows.length === 0 && usage.unavailable) {
    const reason =
      usage.unavailable.kind === "unsupported"
        ? (usage.unavailable.message ??
          gt`${{ provider: usage.providerLabel }} doesn't expose usage limits.`)
        : usage.unavailable.kind === "probeFailed"
          ? (usage.unavailable.message ??
            gt`${{ provider: usage.providerLabel }} didn't return usage limits for this turn.`)
          : gt`Usage limits weren't recorded for this turn.`;
    return (
      <span
        className="mt-2.5 flex flex-col gap-1 border-t border-border/60 pt-2.5"
        data-testid="timeline-minimap-usage"
      >
        <span className="flex items-center justify-between gap-2 text-2xs font-medium text-muted-foreground">
          <span className="flex min-w-0 items-center gap-1.5">
            <ProviderInstanceIcon
              driverKind={usage.driver}
              displayName={usage.providerLabel}
              accentColor={usage.accentColor}
              indicatorBackground="var(--popover)"
              className="size-3.5"
              iconClassName="size-3 text-foreground/80"
            />
            <span className="truncate">{usage.providerLabel}</span>
          </span>
          <span className="shrink-0 font-normal text-muted-foreground">{gt`Unknown`}</span>
        </span>
        <span className="text-2xs leading-snug text-muted-foreground/85">{reason}</span>
      </span>
    );
  }
  return (
    <span
      className="mt-2.5 flex flex-col gap-2 border-t border-border/60 pt-2.5"
      data-testid="timeline-minimap-usage"
    >
      <span className="flex items-center gap-1.5 text-2xs font-medium text-muted-foreground">
        <ProviderInstanceIcon
          driverKind={usage.driver}
          displayName={usage.providerLabel}
          accentColor={usage.accentColor}
          indicatorBackground="var(--popover)"
          className="size-3.5"
          iconClassName="size-3 text-foreground/80"
        />
        <span className="truncate">{usage.providerLabel}</span>
      </span>
      {usage.windows.map((window) => (
        <TimelineMinimapUsageBarRow key={window.id} window={window} color={color} />
      ))}
    </span>
  );
}

function TimelineMinimapUsageBarRow({
  window,
  color,
}: {
  readonly window: RunUsageLimitWindowDelta;
  readonly color: string;
}) {
  const gt = useGT();
  const timeLeft =
    window.afterAtMs > 0 ? paceRemainingPercent(window.windowAfter, window.afterAtMs) : null;
  const paceTickLeft = timeLeft !== null ? `clamp(3px, ${timeLeft}%, calc(100% - 3px))` : null;
  const paceGapStyle =
    paceTickLeft !== null
      ? {
          clipPath: `polygon(-1px -1px, calc(${paceTickLeft} - 3px) -1px, calc(${paceTickLeft} - 3px) calc(100% + 1px), calc(${paceTickLeft} + 3px) calc(100% + 1px), calc(${paceTickLeft} + 3px) -1px, calc(100% + 1px) -1px, calc(100% + 1px) calc(100% + 1px), -1px calc(100% + 1px))`,
        }
      : undefined;

  return (
    <span className="flex flex-col gap-1" data-testid={`timeline-minimap-usage-bar-${window.id}`}>
      <span className="flex items-center justify-between gap-2 text-2xs leading-none">
        <span className="truncate text-muted-foreground">{window.label}</span>
        <span className="shrink-0 font-medium text-foreground tabular-nums">
          {gt`${{ used: formatRunUsageUsedPercent(window.usedDelta) }}% used`}
        </span>
      </span>
      <span className="relative block h-4 w-full rounded-md bg-muted">
        <span className="absolute inset-0 block overflow-hidden rounded-md">
          <span className="absolute inset-0 block" style={paceGapStyle}>
            {window.remainingAfter > 0 ? (
              <span
                aria-hidden="true"
                data-testid="timeline-minimap-usage-remaining"
                className={cn(
                  "absolute inset-y-0 left-0 block opacity-35",
                  window.usedDelta > 0 ? "rounded-l-md" : "rounded-md",
                )}
                style={{ width: `${window.remainingAfter}%`, backgroundColor: color }}
              />
            ) : null}
            {window.usedDelta > 0 ? (
              <span
                aria-hidden="true"
                data-testid="timeline-minimap-usage-delta"
                className={cn(
                  "absolute inset-y-0 block box-border",
                  window.remainingAfter === 0 ? "rounded-md" : "rounded-r-md",
                )}
                style={{
                  left: `${window.remainingAfter}%`,
                  width: `${window.usedDelta}%`,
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
            aria-hidden="true"
            className="absolute inset-y-0.5 block w-0.5 -translate-x-1/2 rounded-full bg-foreground"
            style={{ left: paceTickLeft }}
          />
        ) : null}
      </span>
    </span>
  );
}

function TimelineMinimapNavigationButton({
  direction,
  disabled,
  interactive,
  onClick,
}: {
  direction: "previous" | "next";
  disabled: boolean;
  interactive: boolean;
  onClick: () => void;
}) {
  const gt = useGT();
  const previous = direction === "previous";
  const label = previous ? gt`Previous turn` : gt`Next turn`;
  const Icon = previous ? ChevronUpIcon : ChevronDownIcon;

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            className={cn(
              "absolute left-1 z-10 inline-flex -translate-x-1/2 opacity-0 transition-opacity duration-150 hover:opacity-100 focus-within:opacity-100",
              interactive ? "pointer-events-auto" : "pointer-events-none",
              previous ? "bottom-[calc(100%+6px)]" : "top-[calc(100%+6px)]",
            )}
          />
        }
      >
        <Button
          aria-label={label}
          disabled={disabled}
          onClick={onClick}
          size="icon-micro"
          type="button"
          variant="ghost-muted"
        >
          <Icon className="size-4 text-foreground/90" />
        </Button>
      </TooltipTrigger>
      <TooltipPopup side={previous ? "top" : "bottom"}>{label}</TooltipPopup>
    </Tooltip>
  );
}
