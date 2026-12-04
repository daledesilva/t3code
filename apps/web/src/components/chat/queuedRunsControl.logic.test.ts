import { ProviderInstanceId, RunId } from "@t3tools/contracts";
import { createModelSelection } from "@t3tools/shared/model";
import { describe, expect, it } from "vite-plus/test";
import {
  advanceComposerQueueModelGuard,
  buildQueueSortableEntries,
  planQueueDragEnd,
  queueStopEntryId,
} from "./queuedRunsControl.logic";

const run1 = RunId.make("run-1");
const run2 = RunId.make("run-2");
const run3 = RunId.make("run-3");

function makeItem(runId: RunId, stopsBefore = false) {
  return { key: runId, runId, stopsBefore };
}

describe("planQueueDragEnd", () => {
  it("moves a Stops here divider down past the next message", () => {
    const entries = buildQueueSortableEntries({
      items: [makeItem(run1), makeItem(run2, true), makeItem(run3)],
      hasActiveRun: true,
    });
    const plan = planQueueDragEnd({
      entries,
      activeId: queueStopEntryId(run2),
      overId: run2,
    });
    expect(plan).toEqual({
      orderedRunIds: [run1, run2, run3],
      stopBeforeRunIds: [run3],
      reorderRun: null,
      stopChanges: [
        { runId: run2, held: false },
        { runId: run3, held: true },
      ],
    });
  });

  it("moves a Stops here divider up before the first message", () => {
    const entries = buildQueueSortableEntries({
      items: [makeItem(run1), makeItem(run2, true), makeItem(run3)],
      hasActiveRun: true,
    });
    const plan = planQueueDragEnd({
      entries,
      activeId: queueStopEntryId(run2),
      overId: run1,
    });
    expect(plan).toEqual({
      orderedRunIds: [run1, run2, run3],
      stopBeforeRunIds: [run1],
      reorderRun: null,
      stopChanges: [
        { runId: run2, held: false },
        { runId: run1, held: true },
      ],
    });
  });

  it("clamps a Stops here divider before the last message when dragged to the end", () => {
    const entries = buildQueueSortableEntries({
      items: [makeItem(run1), makeItem(run2, true), makeItem(run3)],
      hasActiveRun: true,
    });
    const plan = planQueueDragEnd({
      entries,
      activeId: queueStopEntryId(run2),
      overId: run3,
    });
    expect(plan).toEqual({
      orderedRunIds: [run1, run2, run3],
      stopBeforeRunIds: [run3],
      reorderRun: null,
      stopChanges: [
        { runId: run2, held: false },
        { runId: run3, held: true },
      ],
    });
  });

  it("does not allow dragging a Queue interrupted divider at position 0", () => {
    const entries = buildQueueSortableEntries({
      items: [makeItem(run1, true), makeItem(run2)],
      hasActiveRun: false,
    });
    expect(
      planQueueDragEnd({
        entries,
        activeId: queueStopEntryId(run1),
        overId: run2,
      }),
    ).toBeNull();
  });

  it("reorders a queued message and updates stop_before if dragged across a divider", () => {
    const entries = buildQueueSortableEntries({
      items: [makeItem(run1), makeItem(run2, true), makeItem(run3)],
      hasActiveRun: true,
    });
    const plan = planQueueDragEnd({
      entries,
      activeId: run2,
      overId: run1,
    });
    expect(plan).toEqual({
      orderedRunIds: [run2, run1, run3],
      stopBeforeRunIds: [run3],
      reorderRun: { runId: run2, beforeRunId: run1 },
      stopChanges: [
        { runId: run2, held: false },
        { runId: run3, held: true },
      ],
    });
  });
});

describe("advanceComposerQueueModelGuard", () => {
  const modelA = createModelSelection(ProviderInstanceId.make("claudeAgent"), "claude-opus");
  const modelB = createModelSelection(ProviderInstanceId.make("codex"), "gpt-5.4");

  it("preserves the composer model when a queued run starts with a different model", () => {
    const initial = advanceComposerQueueModelGuard(
      {
        threadKey: "",
        queuedRunIds: [],
        lastComposerModelSelection: null,
        preservedModelSelection: null,
      },
      {
        threadKey: "env:t1",
        activeRunId: run1,
        queuedRunIds: [run2],
        composerModelSelectionExplicit: false,
        composerDraftModelSelection: null,
        threadModelSelection: modelA,
      },
    );
    expect(initial.preservedModelSelection).toBeNull();
    expect(initial.lastComposerModelSelection).toEqual(modelA);

    const afterAdvance = advanceComposerQueueModelGuard(initial, {
      threadKey: "env:t1",
      activeRunId: run2,
      queuedRunIds: [],
      composerModelSelectionExplicit: false,
      composerDraftModelSelection: null,
      threadModelSelection: modelB,
    });
    expect(afterAdvance.preservedModelSelection).toEqual(modelA);
    expect(afterAdvance.lastComposerModelSelection).toEqual(modelA);
  });

  it("clears preservation once the explicit draft selection takes over", () => {
    const preserved = {
      threadKey: "env:t1",
      queuedRunIds: [],
      lastComposerModelSelection: modelA,
      preservedModelSelection: modelA,
    };
    const afterCommit = advanceComposerQueueModelGuard(preserved, {
      threadKey: "env:t1",
      activeRunId: run2,
      queuedRunIds: [],
      composerModelSelectionExplicit: true,
      composerDraftModelSelection: modelA,
      threadModelSelection: modelB,
    });
    expect(afterCommit.preservedModelSelection).toBeNull();
    expect(afterCommit.lastComposerModelSelection).toEqual(modelA);
  });
});
