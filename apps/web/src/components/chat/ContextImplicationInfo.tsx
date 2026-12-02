import { ProviderDriverKind, type ModelSelection } from "@t3tools/contracts";
import {
  areModelSelectionsVisiblyEqual,
  type QueuedRunContextImplication,
} from "@t3tools/client-runtime/handoff";
import { T, useGT, Var } from "gt-react";
import { ArrowRightIcon, ArrowRightLeftIcon, EraserIcon, RotateCcwIcon } from "lucide-react";

import { useComposerDraftStore, type ComposerThreadTarget } from "../../composerDraftStore";
import { shouldShowInstanceBadge, type ProviderInstanceEntry } from "../../providerInstances";
import { cn } from "~/lib/utils";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import type { ChatComposerProps } from "./ChatComposer";
import { getTriggerDisplayModelName } from "./providerIconUtils";
import { ProviderInstanceIcon, providerTextColor } from "./ProviderInstanceIcon";
import { useApplyThreadModelPick } from "./useApplyThreadModelPick";

export function resolveSelectionDisplay(
  selection: ModelSelection,
  entries: ReadonlyArray<ProviderInstanceEntry>,
) {
  const entry = entries.find((candidate) => candidate.instanceId === selection.instanceId);
  const model = entry?.models.find((candidate) => candidate.slug === selection.model);
  const modelLabel =
    model !== undefined ? getTriggerDisplayModelName(model, entry?.driverKind) : selection.model;
  const providerLabel = entry?.displayName ?? selection.instanceId;
  const showInstanceBadge = entry !== undefined && shouldShowInstanceBadge(entry, entries);
  return { entry, modelLabel, providerLabel, showInstanceBadge };
}

export function ContextImplicationInfo(props: {
  readonly implication: QueuedRunContextImplication;
  readonly entries: ReadonlyArray<ProviderInstanceEntry>;
  readonly align?: "start" | "center" | "end";
  readonly size?: "badge" | "composer";
  readonly dataSlot?: string;
  readonly className?: string;
}) {
  const gt = useGT();
  const source = resolveSelectionDisplay(props.implication.from, props.entries);
  const target = resolveSelectionDisplay(props.implication.to, props.entries);
  const sourceDriver =
    source.entry?.driverKind ?? ProviderDriverKind.make(props.implication.from.instanceId);
  const targetDriver =
    target.entry?.driverKind ?? ProviderDriverKind.make(props.implication.to.instanceId);
  const sourceColor = providerTextColor(sourceDriver);
  const targetColor = providerTextColor(targetDriver);
  const isFreshSession = props.implication.kind === "fresh_session";
  const isComposer = props.size === "composer";

  return (
    <Tooltip>
      <TooltipTrigger
        delay={150}
        render={
          <span
            data-slot={props.dataSlot ?? "queued-context-info"}
            aria-label={gt`Context implications`}
            className={cn(
              "inline-flex shrink-0 items-center gap-1 rounded-full border border-border/70 bg-muted/50 font-medium leading-none text-muted-foreground transition-colors hover:bg-accent hover:text-foreground",
              isComposer ? "h-6 px-2 text-xs" : "px-1.5 py-0.5 text-2xs",
              props.className,
            )}
          />
        }
      >
        {isFreshSession ? (
          <EraserIcon aria-hidden className="size-3 shrink-0" />
        ) : (
          <ArrowRightLeftIcon aria-hidden className="size-3 shrink-0" />
        )}
        <span>
          <T context="chip showing context handoff status">Context</T>
        </span>
      </TooltipTrigger>
      <TooltipPopup side="top" align={props.align ?? "start"} className="max-w-72 text-start">
        <div className="flex flex-col gap-1.5 py-0.5 text-xs">
          <div className="flex items-center gap-1.5 font-medium text-foreground">
            {isFreshSession ? (
              <EraserIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
            ) : (
              <ArrowRightLeftIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
            )}
            <span>
              {props.implication.kind === "fresh_session" ? (
                <T>New session</T>
              ) : props.implication.kind === "delta_handoff" ? (
                <T>Delta context handoff</T>
              ) : (
                <T>Context handoff</T>
              )}
            </span>
          </div>
          {!isFreshSession ? (
            <div className="flex flex-wrap items-center gap-1.5 text-2xs">
              <span className="inline-flex items-center gap-1">
                <ProviderInstanceIcon
                  driverKind={sourceDriver}
                  displayName={source.providerLabel}
                  accentColor={source.entry?.accentColor}
                  acpRegistryAgentId={source.entry?.acpRegistryAgentId}
                  acpRegistryIconUrl={source.entry?.acpRegistryIconUrl}
                  showBadge={source.showInstanceBadge}
                  size="compact"
                  iconClassName="size-3"
                  indicatorBackground="var(--popover)"
                />
                <span
                  className={cn("font-medium", sourceColor.className)}
                  style={sourceColor.style}
                >
                  {source.modelLabel}
                </span>
              </span>
              <ArrowRightIcon aria-hidden className="size-3 shrink-0 text-muted-foreground" />
              <span className="inline-flex items-center gap-1">
                <ProviderInstanceIcon
                  driverKind={targetDriver}
                  displayName={target.providerLabel}
                  accentColor={target.entry?.accentColor}
                  acpRegistryAgentId={target.entry?.acpRegistryAgentId}
                  acpRegistryIconUrl={target.entry?.acpRegistryIconUrl}
                  showBadge={target.showInstanceBadge}
                  size="compact"
                  iconClassName="size-3"
                  indicatorBackground="var(--popover)"
                />
                <span
                  className={cn("font-medium", targetColor.className)}
                  style={targetColor.style}
                >
                  {target.modelLabel}
                </span>
              </span>
            </div>
          ) : null}
          {props.implication.kind === "fresh_session" ? (
            <p className="leading-relaxed text-muted-foreground">
              <T>This prompt starts a fresh session without earlier conversation context.</T>
            </p>
          ) : props.implication.kind === "delta_handoff" ? (
            <p className="leading-relaxed text-muted-foreground">
              <T>
                Will summarize new additions to this conversation since{" "}
                <Var>{target.providerLabel}</Var> was last used.
              </T>
            </p>
          ) : (
            <div className="flex flex-col gap-1.5 leading-relaxed text-muted-foreground">
              <p>
                <T>
                  Will summarize the conversation up to this point to hand off to{" "}
                  <Var>{target.providerLabel}</Var>.
                </T>
              </p>
              <p>
                <T>
                  Prompt caching will start fresh for <Var>{target.providerLabel}</Var>.
                </T>
              </p>
            </div>
          )}
        </div>
      </TooltipPopup>
    </Tooltip>
  );
}

export function ComposerQueueModelControls(props: {
  readonly routeKind: ChatComposerProps["routeKind"];
  readonly composerDraftTarget?: ComposerThreadTarget | undefined;
  readonly isEditingQueuedMessage: boolean;
  readonly contextImplication: QueuedRunContextImplication | null;
  readonly precedingModelSelection: ModelSelection | null;
  readonly selectedModelSelection: ModelSelection;
  readonly multipleModelsEnabled: boolean;
  readonly multipleModelSelections: ChatComposerProps["multipleModelSelections"];
  readonly lockedProvider: ChatComposerProps["lockedProvider"];
  readonly lockedContinuationGroupKey: string | null;
  readonly providerInstanceEntries: ReadonlyArray<ProviderInstanceEntry>;
  readonly providerCatalogPending: boolean;
  readonly isSendBusy: boolean;
  readonly composerControlsCollapsed: boolean;
  readonly getModelDisabledReason: ChatComposerProps["getModelDisabledReason"];
}) {
  const gt = useGT();
  const applyThreadModelPick = useApplyThreadModelPick();
  const {
    routeKind,
    composerDraftTarget,
    isEditingQueuedMessage,
    contextImplication,
    precedingModelSelection,
    selectedModelSelection,
    multipleModelsEnabled,
    multipleModelSelections,
    lockedProvider,
    lockedContinuationGroupKey,
    providerInstanceEntries,
    providerCatalogPending,
    isSendBusy,
    composerControlsCollapsed,
    getModelDisabledReason,
  } = props;

  const precedingEntry =
    precedingModelSelection !== null
      ? providerInstanceEntries.find(
          (entry) => entry.instanceId === precedingModelSelection.instanceId,
        )
      : undefined;
  const precedingProviderLocked =
    precedingEntry !== undefined &&
    lockedProvider !== null &&
    (precedingEntry.driverKind !== lockedProvider ||
      (lockedContinuationGroupKey !== null &&
        precedingEntry.continuationGroupKey !== lockedContinuationGroupKey));
  const showRevertModelButton =
    precedingModelSelection !== null &&
    (!multipleModelsEnabled || multipleModelSelections === null) &&
    precedingEntry !== undefined &&
    precedingEntry.enabled &&
    precedingEntry.isAvailable &&
    !precedingProviderLocked &&
    getModelDisabledReason(precedingModelSelection.instanceId, precedingModelSelection.model) ===
      null &&
    !areModelSelectionsVisiblyEqual(
      precedingModelSelection,
      selectedModelSelection,
      providerInstanceEntries.map((entry) => ({
        instanceId: entry.instanceId,
        models: entry.models,
      })),
    );
  const precedingDisplay =
    showRevertModelButton && precedingModelSelection !== null
      ? resolveSelectionDisplay(precedingModelSelection, providerInstanceEntries)
      : null;
  const revertLabel =
    precedingDisplay !== null ? gt`Revert to ${{ model: precedingDisplay.modelLabel }}` : null;
  const handleRevertModelSelection = () => {
    if (!precedingModelSelection || !composerDraftTarget) return;
    const nextModelSelection: ModelSelection =
      precedingModelSelection.options && precedingModelSelection.options.length > 0
        ? {
            instanceId: precedingModelSelection.instanceId,
            model: precedingModelSelection.model,
            options: [...precedingModelSelection.options],
          }
        : {
            instanceId: precedingModelSelection.instanceId,
            model: precedingModelSelection.model,
          };
    const store = useComposerDraftStore.getState();
    store.setModelSelection(composerDraftTarget, nextModelSelection, {
      explicit: true,
      replaceOptions: true,
    });
    if (!isEditingQueuedMessage) {
      store.setStickyModelSelection(nextModelSelection);
      if (routeKind === "server") applyThreadModelPick(composerDraftTarget);
    }
  };

  return (
    <>
      {showRevertModelButton && revertLabel !== null ? (
        <Tooltip>
          <TooltipTrigger
            delay={150}
            render={
              <button
                type="button"
                data-slot="composer-revert-model"
                aria-label={revertLabel}
                disabled={providerCatalogPending || isSendBusy}
                onPointerDown={(event) => event.preventDefault()}
                onClick={handleRevertModelSelection}
                className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-full border border-border/70 bg-muted/50 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-50"
              />
            }
          >
            <RotateCcwIcon aria-hidden="true" className="size-3 shrink-0" />
          </TooltipTrigger>
          <TooltipPopup side="top" align={composerControlsCollapsed ? "start" : "end"}>
            {revertLabel}
          </TooltipPopup>
        </Tooltip>
      ) : null}
      {contextImplication !== null ? (
        <ContextImplicationInfo
          implication={contextImplication}
          entries={providerInstanceEntries}
          align={composerControlsCollapsed ? "start" : "end"}
          size="composer"
          dataSlot="composer-context-info"
        />
      ) : null}
    </>
  );
}
