import { arrayMove } from "@dnd-kit/sortable";
import type { ModelSelection, RunId } from "@t3tools/contracts";
import { modelSelectionsEqual } from "@t3tools/shared/model";

export interface QueueSortableMessageEntry<TItem> {
  readonly kind: "message";
  readonly id: string;
  readonly runId: RunId | null;
  readonly item: TItem;
}

export interface QueueSortableStopEntry {
  readonly kind: "stop";
  readonly id: string;
  readonly beforeRunId: RunId;
  readonly stoppedAtDivider: boolean;
}

export type QueueSortableEntry<TItem> = QueueSortableMessageEntry<TItem> | QueueSortableStopEntry;

export function queueStopEntryId(beforeRunId: RunId): string {
  return `stop:${beforeRunId}`;
}

export function buildQueueSortableEntries<
  TItem extends {
    readonly key: string;
    readonly runId: RunId | null;
    readonly stopsBefore: boolean;
  },
>(input: {
  readonly items: ReadonlyArray<TItem>;
  readonly hasActiveRun: boolean;
}): ReadonlyArray<QueueSortableEntry<TItem>> {
  const entries: Array<QueueSortableEntry<TItem>> = [];
  for (let position = 0; position < input.items.length; position += 1) {
    const item = input.items[position]!;
    if (item.stopsBefore && item.runId !== null) {
      entries.push({
        kind: "stop",
        id: queueStopEntryId(item.runId),
        beforeRunId: item.runId,
        stoppedAtDivider: position === 0 && !input.hasActiveRun,
      });
    }
    entries.push({
      kind: "message",
      id: item.key,
      runId: item.runId,
      item,
    });
  }
  return entries;
}

export interface QueueDragPlan {
  readonly orderedRunIds: ReadonlyArray<RunId>;
  readonly stopBeforeRunIds: ReadonlyArray<RunId>;
  readonly reorderRun: { readonly runId: RunId; readonly beforeRunId: RunId | null } | null;
  readonly stopChanges: ReadonlyArray<{ readonly runId: RunId; readonly held: boolean }>;
}

/**
 * Computes the resulting message order and `stop_before` hold changes after dragging
 * either a queued message or a "Stops here" divider within the flattened queue list.
 */
export function planQueueDragEnd<TItem>(input: {
  readonly entries: ReadonlyArray<QueueSortableEntry<TItem>>;
  readonly activeId: string;
  readonly overId: string;
}): QueueDragPlan | null {
  const { entries, activeId, overId } = input;
  if (activeId === overId) return null;
  const oldIndex = entries.findIndex((entry) => entry.id === activeId);
  const newIndex = entries.findIndex((entry) => entry.id === overId);
  if (oldIndex === -1 || newIndex === -1 || oldIndex === newIndex) return null;

  const activeEntry = entries[oldIndex]!;
  if (activeEntry.kind === "stop" && activeEntry.stoppedAtDivider) return null;
  if (activeEntry.kind === "message" && activeEntry.runId === null) return null;

  const currentRunIds = entries.flatMap((entry) =>
    entry.kind === "message" && entry.runId !== null ? [entry.runId] : [],
  );
  const currentStopSet = new Set(
    entries.flatMap((entry) => (entry.kind === "stop" ? [entry.beforeRunId] : [])),
  );

  const reorderedEntries = arrayMove([...entries], oldIndex, newIndex);
  const nextRunIds = reorderedEntries.flatMap((entry) =>
    entry.kind === "message" && entry.runId !== null ? [entry.runId] : [],
  );

  // Resolve each stop divider to the next queued run after it (clamping to the last run if dropped at the end).
  const nextStopSet = new Set<RunId>();
  const lastRunId = nextRunIds.at(-1) ?? null;
  for (let index = 0; index < reorderedEntries.length; index += 1) {
    const entry = reorderedEntries[index]!;
    if (entry.kind !== "stop") continue;
    let targetRunId: RunId | null = null;
    for (let cursor = index + 1; cursor < reorderedEntries.length; cursor += 1) {
      const candidate = reorderedEntries[cursor]!;
      if (candidate.kind === "message" && candidate.runId !== null) {
        targetRunId = candidate.runId;
        break;
      }
    }
    const resolvedRunId = targetRunId ?? lastRunId;
    if (resolvedRunId !== null) {
      nextStopSet.add(resolvedRunId);
    }
  }

  let reorderRun: QueueDragPlan["reorderRun"] = null;
  if (activeEntry.kind === "message" && activeEntry.runId !== null) {
    const oldMsgIndex = currentRunIds.indexOf(activeEntry.runId);
    const newMsgIndex = nextRunIds.indexOf(activeEntry.runId);
    if (oldMsgIndex !== -1 && newMsgIndex !== -1 && oldMsgIndex !== newMsgIndex) {
      reorderRun = {
        runId: activeEntry.runId,
        beforeRunId: nextRunIds[newMsgIndex + 1] ?? null,
      };
    }
  }

  const stopChanges: Array<{ readonly runId: RunId; readonly held: boolean }> = [];
  for (const runId of currentStopSet) {
    if (!nextStopSet.has(runId)) {
      stopChanges.push({ runId, held: false });
    }
  }
  for (const runId of nextStopSet) {
    if (!currentStopSet.has(runId)) {
      stopChanges.push({ runId, held: true });
    }
  }

  if (reorderRun === null && stopChanges.length === 0) return null;

  return {
    orderedRunIds: nextRunIds,
    stopBeforeRunIds: [...nextStopSet],
    reorderRun,
    stopChanges,
  };
}

export interface ComposerQueueModelGuardState {
  readonly threadKey: string;
  readonly queuedRunIds: ReadonlyArray<RunId>;
  readonly lastComposerModelSelection: ModelSelection | null;
  readonly preservedModelSelection: ModelSelection | null;
}

/**
 * Keeps the composer's current model selection from jumping to a newly started queued run's
 * defined model when the thread advances through its internal queue.
 */
export function advanceComposerQueueModelGuard(
  prev: ComposerQueueModelGuardState,
  input: {
    readonly threadKey: string;
    readonly activeRunId: RunId | null;
    readonly queuedRunIds: ReadonlyArray<RunId>;
    readonly composerModelSelectionExplicit: boolean;
    readonly composerDraftModelSelection: ModelSelection | null;
    readonly threadModelSelection: ModelSelection | null;
  },
): ComposerQueueModelGuardState {
  const {
    threadKey,
    activeRunId,
    queuedRunIds,
    composerModelSelectionExplicit,
    composerDraftModelSelection,
    threadModelSelection,
  } = input;
  const effectiveDisplayed =
    (composerModelSelectionExplicit ? composerDraftModelSelection : null) ?? threadModelSelection;

  if (prev.threadKey !== threadKey) {
    return {
      threadKey,
      queuedRunIds,
      lastComposerModelSelection: effectiveDisplayed,
      preservedModelSelection: null,
    };
  }

  if (composerModelSelectionExplicit) {
    return {
      threadKey,
      queuedRunIds,
      lastComposerModelSelection: effectiveDisplayed,
      preservedModelSelection: null,
    };
  }

  const queuedRunJustStarted = activeRunId !== null && prev.queuedRunIds.includes(activeRunId);
  if (
    queuedRunJustStarted &&
    prev.lastComposerModelSelection !== null &&
    threadModelSelection !== null &&
    !modelSelectionsEqual(prev.lastComposerModelSelection, threadModelSelection)
  ) {
    return {
      threadKey,
      queuedRunIds,
      lastComposerModelSelection: prev.lastComposerModelSelection,
      preservedModelSelection: prev.lastComposerModelSelection,
    };
  }

  if (
    prev.preservedModelSelection !== null &&
    threadModelSelection !== null &&
    !modelSelectionsEqual(prev.preservedModelSelection, threadModelSelection)
  ) {
    return {
      threadKey,
      queuedRunIds,
      lastComposerModelSelection: prev.preservedModelSelection,
      preservedModelSelection: prev.preservedModelSelection,
    };
  }

  return {
    threadKey,
    queuedRunIds,
    lastComposerModelSelection: effectiveDisplayed,
    preservedModelSelection: null,
  };
}

function optionalModelSelectionsEqual(
  left: ModelSelection | null,
  right: ModelSelection | null,
): boolean {
  if (left === right) return true;
  if (left === null || right === null) return false;
  return modelSelectionsEqual(left, right);
}

export function composerQueueModelGuardStatesEqual(
  left: ComposerQueueModelGuardState,
  right: ComposerQueueModelGuardState,
): boolean {
  return (
    left.threadKey === right.threadKey &&
    left.queuedRunIds.length === right.queuedRunIds.length &&
    left.queuedRunIds.every((id, index) => id === right.queuedRunIds[index]) &&
    optionalModelSelectionsEqual(
      left.lastComposerModelSelection,
      right.lastComposerModelSelection,
    ) &&
    optionalModelSelectionsEqual(left.preservedModelSelection, right.preservedModelSelection)
  );
}
