import { EnvironmentId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import {
  buildFollowOnQueueLists,
  existingThreadCanQueueBehindPredecessor,
  type FollowOnQueueThreadInput,
  planFollowOnQueueRemove,
  planFollowOnQueueReorder,
  planSidebarDropIntoFollowOnQueue,
  resolveFollowOnDropSlotIndex,
  toFollowOnQueueItem,
} from "./followOnQueue.logic";

const environmentId = EnvironmentId.make("environment-local");

function makeQueueThread(
  overrides: Omit<Partial<FollowOnQueueThreadInput>, "id"> & { id: string },
): FollowOnQueueThreadInput {
  return {
    environmentId,
    title: overrides.title ?? `Thread ${overrides.id}`,
    branch: "main",
    createdAt: "2026-03-09T10:00:00.000Z",
    deletedAt: null,
    archivedAt: null,
    startAfterThreadId: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    pendingSubagentRequest: null,
    pendingGuestMessageCount: 0,
    blockedOnThreadWait: false,
    runtime: {
      status: "idle",
      providerName: "Codex",
      providerInstanceId: ProviderInstanceId.make("codex"),
      activeRunId: null,
      lastError: null,
      updatedAt: "2026-03-09T10:00:00.000Z",
    },
    ...overrides,
    id: ThreadId.make(overrides.id),
  };
}

describe("existingThreadCanQueueBehindPredecessor", () => {
  it("accepts an idle conversation and rejects one with an active run", () => {
    expect(existingThreadCanQueueBehindPredecessor(null)).toBe(true);
    expect(existingThreadCanQueueBehindPredecessor(undefined)).toBe(true);
    expect(existingThreadCanQueueBehindPredecessor("idle")).toBe(true);
    expect(existingThreadCanQueueBehindPredecessor("queued")).toBe(true);
    expect(existingThreadCanQueueBehindPredecessor("failed")).toBe(true);
    expect(existingThreadCanQueueBehindPredecessor("preparing")).toBe(false);
    expect(existingThreadCanQueueBehindPredecessor("starting")).toBe(false);
    expect(existingThreadCanQueueBehindPredecessor("running")).toBe(false);
    expect(existingThreadCanQueueBehindPredecessor("waiting")).toBe(false);
  });
});

describe("buildFollowOnQueueLists", () => {
  it("splits the queue into beforeQueue (up to prior) and afterQueue (followers after prior)", () => {
    const threadA = makeQueueThread({
      id: "thread-a",
      title: "Thread A",
      createdAt: "2026-03-09T10:00:00.000Z",
      runtime: {
        status: "running",
        providerName: "Codex",
        providerInstanceId: ProviderInstanceId.make("codex"),
        activeRunId: "run-a" as never,
        lastError: null,
        updatedAt: "2026-03-09T10:00:00.000Z",
      },
    });
    const threadB = makeQueueThread({
      id: "thread-b",
      title: "Thread B",
      createdAt: "2026-03-09T10:01:00.000Z",
      startAfterThreadId: threadA.id,
    });
    const threadC = makeQueueThread({
      id: "thread-c",
      title: "Thread C",
      createdAt: "2026-03-09T10:02:00.000Z",
      startAfterThreadId: threadB.id,
    });

    // Injecting a new draft after Thread A puts [A] in beforeQueue and [B, C] in afterQueue.
    const fromA = buildFollowOnQueueLists({
      threads: [threadA, threadB, threadC],
      priorThreadId: threadA.id,
    });
    expect(fromA.beforeQueue.map((item) => item.id)).toEqual([threadA.id]);
    expect(fromA.beforeQueue[0]?.isRunning).toBe(true);
    expect(fromA.afterQueue.map((item) => item.id)).toEqual([threadB.id, threadC.id]);
    expect(fromA.afterQueue.every((item) => !item.isRunning)).toBe(true);

    // Injecting a new draft after Thread B puts [A, B] in beforeQueue and [C] in afterQueue.
    const fromB = buildFollowOnQueueLists({
      threads: [threadA, threadB, threadC],
      priorThreadId: threadB.id,
    });
    expect(fromB.beforeQueue.map((item) => item.id)).toEqual([threadA.id, threadB.id]);
    expect(fromB.afterQueue.map((item) => item.id)).toEqual([threadC.id]);
  });

  it("keeps a head blocked on user input first, since its run is still active", () => {
    const threadA = makeQueueThread({
      id: "thread-a",
      hasPendingUserInput: true,
      runtime: {
        status: "waiting",
        providerName: "Codex",
        providerInstanceId: ProviderInstanceId.make("codex"),
        activeRunId: "run-a" as never,
        lastError: null,
        updatedAt: "2026-03-09T10:00:00.000Z",
      },
    });
    const threadB = makeQueueThread({ id: "thread-b", startAfterThreadId: threadA.id });
    const lists = buildFollowOnQueueLists({
      threads: [threadA, threadB],
      priorThreadId: threadB.id,
    });
    expect(lists.beforeQueue[0]?.isRunning).toBe(true);
    expect(
      planFollowOnQueueReorder({
        ...lists,
        movedThreadId: threadB.id,
        targetList: "before",
        targetIndex: 0,
      })?.serverUpdates,
    ).toEqual([]);
  });

  it("excludes currentThreadId when building lists for an already-created waiting thread", () => {
    const threadA = makeQueueThread({
      id: "thread-a",
      runtime: {
        status: "running",
        providerName: "Codex",
        providerInstanceId: ProviderInstanceId.make("codex"),
        activeRunId: "run-a" as never,
        lastError: null,
        updatedAt: "2026-03-09T10:00:00.000Z",
      },
    });
    const threadCurrent = makeQueueThread({
      id: "thread-current",
      startAfterThreadId: threadA.id,
    });
    const threadC = makeQueueThread({
      id: "thread-c",
      startAfterThreadId: threadCurrent.id,
    });

    const lists = buildFollowOnQueueLists({
      threads: [threadA, threadCurrent, threadC],
      priorThreadId: threadA.id,
      currentThreadId: threadCurrent.id,
    });
    expect(lists.beforeQueue.map((item) => item.id)).toEqual([threadA.id]);
    expect(lists.afterQueue.map((item) => item.id)).toEqual([threadC.id]);
  });
});

describe("planFollowOnQueueReorder", () => {
  const threadA = toFollowOnQueueItem(
    makeQueueThread({
      id: "thread-a",
      runtime: {
        status: "running",
        providerName: "Codex",
        providerInstanceId: ProviderInstanceId.make("codex"),
        activeRunId: "run-a" as never,
        lastError: null,
        updatedAt: "2026-03-09T10:00:00.000Z",
      },
    }),
  );
  const threadB = toFollowOnQueueItem(
    makeQueueThread({
      id: "thread-b",
      startAfterThreadId: threadA.id,
    }),
  );
  const threadC = toFollowOnQueueItem(
    makeQueueThread({
      id: "thread-c",
      startAfterThreadId: threadB.id,
    }),
  );

  it("reorders waiting threads within beforeQueue and keeps the running head first", () => {
    const plan = planFollowOnQueueReorder({
      beforeQueue: [threadA, threadB, threadC],
      afterQueue: [],
      movedThreadId: threadC.id,
      targetList: "before",
      targetIndex: 0,
    });

    // One splice: the server re-links B behind C itself.
    expect(plan).toEqual({
      nextPriorThreadId: threadB.id,
      serverUpdates: [{ threadId: threadC.id, startAfterThreadId: threadA.id, kind: "reorder" }],
    });
  });

  it("moves a thread between beforeQueue and afterQueue to reposition the draft", () => {
    const plan = planFollowOnQueueReorder({
      beforeQueue: [threadA, threadB],
      afterQueue: [threadC],
      movedThreadId: threadB.id,
      targetList: "after",
      targetIndex: 0,
    });

    expect(plan).toEqual({
      nextPriorThreadId: threadA.id,
      serverUpdates: [],
    });
  });

  it("does not allow moving the running head", () => {
    expect(
      planFollowOnQueueReorder({
        beforeQueue: [threadA, threadB],
        afterQueue: [],
        movedThreadId: threadA.id,
        targetList: "before",
        targetIndex: 1,
      }),
    ).toBeNull();
  });
});

describe("planFollowOnQueueRemove", () => {
  const threadA = toFollowOnQueueItem(
    makeQueueThread({
      id: "thread-a",
      runtime: {
        status: "running",
        providerName: "Codex",
        providerInstanceId: ProviderInstanceId.make("codex"),
        activeRunId: "run-a" as never,
        lastError: null,
        updatedAt: "2026-03-09T10:00:00.000Z",
      },
    }),
  );
  const threadB = toFollowOnQueueItem(
    makeQueueThread({ id: "thread-b", startAfterThreadId: threadA.id }),
  );
  const threadC = toFollowOnQueueItem(
    makeQueueThread({ id: "thread-c", startAfterThreadId: threadB.id }),
  );

  it("removes the running head and detaches the next thread so it starts on its own", () => {
    expect(
      planFollowOnQueueRemove({
        beforeQueue: [threadA, threadB],
        afterQueue: [],
        removedThreadId: threadA.id,
      }),
    ).toEqual({
      nextPriorThreadId: threadB.id,
      serverUpdates: [{ threadId: threadB.id, startAfterThreadId: null, kind: "clear" }],
    });
  });

  it("removes the last waiting thread and leaves the one before it as the prior", () => {
    expect(
      planFollowOnQueueRemove({
        beforeQueue: [threadA, threadB],
        afterQueue: [],
        removedThreadId: threadB.id,
      }),
    ).toEqual({
      nextPriorThreadId: threadA.id,
      serverUpdates: [{ threadId: threadB.id, startAfterThreadId: null, kind: "clear" }],
    });
  });

  it("re-links a sent thread behind the new head when the running head is removed", () => {
    const current = ThreadId.make("thread-current");
    // Clearing B alone would splice the sent thread back onto the removed head.
    expect(
      planFollowOnQueueRemove({
        beforeQueue: [threadA, threadB],
        afterQueue: [],
        removedThreadId: threadA.id,
        currentThreadId: current,
      })?.serverUpdates,
    ).toEqual([
      { threadId: threadB.id, startAfterThreadId: null, kind: "clear" },
      { threadId: current, startAfterThreadId: threadB.id, kind: "reorder" },
    ]);
  });

  it("removes the only thread, leaving nothing to follow", () => {
    expect(
      planFollowOnQueueRemove({
        beforeQueue: [threadA],
        afterQueue: [],
        removedThreadId: threadA.id,
      }),
    ).toEqual({ nextPriorThreadId: null, serverUpdates: [] });
  });

  it("removes a thread from the afterQueue and re-links the thread behind it", () => {
    const plan = planFollowOnQueueRemove({
      beforeQueue: [threadA],
      afterQueue: [threadB, threadC],
      removedThreadId: threadB.id,
    });

    // Clearing B splices C back onto A on the server.
    expect(plan).toEqual({
      nextPriorThreadId: threadA.id,
      serverUpdates: [{ threadId: threadB.id, startAfterThreadId: null, kind: "clear" }],
    });
  });

  it("ignores a thread that is not in the queue", () => {
    expect(
      planFollowOnQueueRemove({
        beforeQueue: [threadA],
        afterQueue: [],
        removedThreadId: threadC.id,
      }),
    ).toBeNull();
  });
});

describe("planSidebarDropIntoFollowOnQueue", () => {
  const threadA = toFollowOnQueueItem(
    makeQueueThread({
      id: "thread-a",
      runtime: {
        status: "running",
        providerName: "Codex",
        providerInstanceId: ProviderInstanceId.make("codex"),
        activeRunId: "run-a" as never,
        lastError: null,
        updatedAt: "2026-03-09T10:00:00.000Z",
      },
    }),
  );
  const threadB = toFollowOnQueueItem(
    makeQueueThread({
      id: "thread-b",
      startAfterThreadId: threadA.id,
    }),
  );
  const threadD = toFollowOnQueueItem(
    makeQueueThread({
      id: "thread-d",
      startAfterThreadId: null,
    }),
  );

  it("sets nextPriorThreadId when dropping onto an empty queue", () => {
    expect(
      planSidebarDropIntoFollowOnQueue({
        beforeQueue: [],
        afterQueue: [],
        droppedThread: threadA,
        insertIndex: 0,
      }),
    ).toEqual({
      nextPriorThreadId: threadA.id,
      serverUpdates: [],
    });
  });

  it("inserts a waiting thread between existing queue items", () => {
    const plan = planSidebarDropIntoFollowOnQueue({
      beforeQueue: [threadA, threadB],
      afterQueue: [],
      droppedThread: threadD,
      insertIndex: 1,
    });

    // Setting D behind A splices B behind D on the server.
    expect(plan).toEqual({
      nextPriorThreadId: threadB.id,
      serverUpdates: [{ threadId: threadD.id, startAfterThreadId: threadA.id, kind: "set" }],
    });
  });
});

describe("resolveFollowOnDropSlotIndex", () => {
  it("always returns 0 when the queue is empty", () => {
    expect(
      resolveFollowOnDropSlotIndex({
        pointerY: 900,
        itemMidpoints: [],
        dropAreaBottom: null,
      }),
    ).toBe(0);
  });

  it("maps pointers anywhere above, between, or below items down to the composer", () => {
    const input = { itemMidpoints: [200, 260], dropAreaBottom: 500 };
    expect(resolveFollowOnDropSlotIndex({ ...input, pointerY: 10 })).toBe(0);
    expect(resolveFollowOnDropSlotIndex({ ...input, pointerY: 230 })).toBe(1);
    expect(resolveFollowOnDropSlotIndex({ ...input, pointerY: 320 })).toBe(2);
    expect(resolveFollowOnDropSlotIndex({ ...input, pointerY: 480 })).toBe(2);
    expect(resolveFollowOnDropSlotIndex({ ...input, pointerY: 520 })).toBeNull();
  });
});
