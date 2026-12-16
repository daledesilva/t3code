import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  resolveThreadListStatus,
  type ThreadListStatus,
} from "@t3tools/client-runtime/state/thread-status";
import { mSource, msg } from "gt-react";
import type { MessageResolver } from "../../i18n/messages";

export type FollowOnQueueThreadInput = Pick<
  EnvironmentThreadShell,
  | "id"
  | "environmentId"
  | "title"
  | "branch"
  | "createdAt"
  | "deletedAt"
  | "archivedAt"
  | "startAfterThreadId"
  | "hasPendingApprovals"
  | "hasPendingUserInput"
  | "pendingSubagentRequest"
  | "pendingGuestMessageCount"
  | "runtime"
  | "blockedOnThreadWait"
>;

export interface FollowOnQueueItem {
  readonly id: ThreadId;
  readonly environmentId: EnvironmentId;
  readonly title: string;
  readonly branch: string | null;
  readonly isRunning: boolean;
  readonly status: ThreadListStatus;
  readonly startAfterThreadId: ThreadId | null;
}

export interface FollowOnQueueLists {
  readonly beforeQueue: ReadonlyArray<FollowOnQueueItem>;
  readonly afterQueue: ReadonlyArray<FollowOnQueueItem>;
}

export interface FollowOnQueueServerUpdate {
  readonly threadId: ThreadId;
  readonly startAfterThreadId: ThreadId | null;
  readonly kind: "set" | "reorder" | "clear";
}

export interface FollowOnQueuePlan {
  readonly nextPriorThreadId: ThreadId | null;
  readonly serverUpdates: ReadonlyArray<FollowOnQueueServerUpdate>;
}

const ACTIVE_RUN_STATUSES = new Set(["preparing", "starting", "running", "waiting"]);

/** An existing conversation can wait on another thread only while it has no active run. */
export function existingThreadCanQueueBehindPredecessor(
  runtimeStatus: string | null | undefined,
): boolean {
  return runtimeStatus == null || !ACTIVE_RUN_STATUSES.has(runtimeStatus);
}

export function isSidebarThreadEligibleForFollowOnQueue(thread: FollowOnQueueThreadInput): boolean {
  if (thread.deletedAt !== null || thread.archivedAt !== null) return false;
  const status = resolveThreadListStatus(thread);
  const runtimeBusy =
    thread.runtime !== null &&
    ["preparing", "queued", "starting", "running", "waiting", "idle"].includes(
      thread.runtime.status,
    );
  return (
    runtimeBusy ||
    status === "working" ||
    status === "preparing" ||
    status === "waiting" ||
    thread.startAfterThreadId !== null
  );
}

/** Components pass `useMessages()` so the fallback title follows a language switch. */
export function toFollowOnQueueItem(
  thread: FollowOnQueueThreadInput,
  resolve: MessageResolver = mSource,
): FollowOnQueueItem {
  const status = resolveThreadListStatus(thread);
  return {
    id: thread.id,
    environmentId: thread.environmentId,
    title: thread.title.trim() || resolve(msg("Untitled thread")),
    branch: thread.branch ?? null,
    // A run blocked on input or approval is still active, and the server will not queue it behind another thread.
    isRunning:
      status === "working" ||
      status === "preparing" ||
      !existingThreadCanQueueBehindPredecessor(thread.runtime?.status),
    status,
    startAfterThreadId: thread.startAfterThreadId ?? null,
  };
}

export function buildFollowOnQueueLists(input: {
  readonly threads: ReadonlyArray<FollowOnQueueThreadInput>;
  readonly priorThreadId: ThreadId | null;
  readonly currentThreadId?: ThreadId | null | undefined;
  readonly resolve?: MessageResolver | undefined;
}): FollowOnQueueLists {
  const { threads, priorThreadId, currentThreadId = null, resolve = mSource } = input;
  if (priorThreadId === null) {
    return { beforeQueue: [], afterQueue: [] };
  }

  const activeThreads = threads.filter(
    (thread) => thread.deletedAt === null && thread.archivedAt === null,
  );
  const byId = new Map(activeThreads.map((thread) => [thread.id, thread]));
  const priorThread = byId.get(priorThreadId);
  if (!priorThread) {
    return { beforeQueue: [], afterQueue: [] };
  }

  const visited = new Set<ThreadId>();
  if (currentThreadId !== null) {
    visited.add(currentThreadId);
  }

  const beforeChainReversed: FollowOnQueueItem[] = [];
  let cursor: FollowOnQueueThreadInput | undefined = priorThread;
  while (cursor !== undefined && !visited.has(cursor.id)) {
    visited.add(cursor.id);
    beforeChainReversed.push(toFollowOnQueueItem(cursor, resolve));
    cursor = cursor.startAfterThreadId != null ? byId.get(cursor.startAfterThreadId) : undefined;
  }
  const beforeQueue = beforeChainReversed.reverse();

  const followersByPredecessor = new Map<ThreadId, FollowOnQueueThreadInput[]>();
  for (const thread of activeThreads) {
    if (thread.startAfterThreadId == null || thread.id === currentThreadId) continue;
    const list = followersByPredecessor.get(thread.startAfterThreadId) ?? [];
    list.push(thread);
    followersByPredecessor.set(thread.startAfterThreadId, list);
  }
  for (const list of followersByPredecessor.values()) {
    list.sort(
      (left, right) =>
        left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id),
    );
  }

  const afterQueue: FollowOnQueueItem[] = [];
  const queueSeeds: ThreadId[] = [
    priorThreadId,
    ...(currentThreadId !== null ? [currentThreadId] : []),
  ];
  while (queueSeeds.length > 0) {
    const nextParentId = queueSeeds.shift()!;
    const followers = followersByPredecessor.get(nextParentId) ?? [];
    for (const follower of followers) {
      if (visited.has(follower.id)) continue;
      visited.add(follower.id);
      afterQueue.push(toFollowOnQueueItem(follower, resolve));
      queueSeeds.push(follower.id);
    }
  }

  return { beforeQueue, afterQueue };
}

type FollowOnQueueLinks = ReadonlyMap<ThreadId, ThreadId | null>;

/** The start-after link of every thread the queue shows, plus the viewed thread's own. */
function queueLinks(input: {
  readonly beforeQueue: ReadonlyArray<FollowOnQueueItem>;
  readonly afterQueue: ReadonlyArray<FollowOnQueueItem>;
  readonly currentThreadId: ThreadId | null;
  readonly extraItems?: ReadonlyArray<FollowOnQueueItem>;
}): FollowOnQueueLinks {
  const items = [...input.beforeQueue, ...input.afterQueue, ...(input.extraItems ?? [])];
  const links = new Map(items.map((item) => [item.id, item.startAfterThreadId]));
  // The viewed thread waits on the last thread before it.
  if (input.currentThreadId !== null) {
    links.set(input.currentThreadId, input.beforeQueue.at(-1)?.id ?? null);
  }
  return links;
}

/**
 * Commands that turn `links` into `chain`, each planned against the links the previous ones
 * leave. The server splices on every start-after command: the thread's followers re-link to
 * its old predecessor and the target's followers re-link behind it. So these must run one at
 * a time, in order; a command per changed link, or two at once, can orphan a thread or loop.
 */
function planChainSplices(input: {
  readonly links: FollowOnQueueLinks;
  readonly chain: ReadonlyArray<ThreadId>;
  readonly detachedThreadId?: ThreadId | undefined;
}): ReadonlyArray<FollowOnQueueServerUpdate> {
  const startAfter = new Map(input.links);
  const updates: FollowOnQueueServerUpdate[] = [];
  const followersOf = (threadId: ThreadId) =>
    Array.from(startAfter).flatMap(([id, prior]) => (prior === threadId ? [id] : []));
  const splice = (threadId: ThreadId, target: ThreadId | null) => {
    const previous = startAfter.get(threadId) ?? null;
    const targetFollowers = target === null ? [] : followersOf(target);
    for (const follower of followersOf(threadId)) startAfter.set(follower, previous);
    for (const follower of targetFollowers) {
      if (follower !== threadId) startAfter.set(follower, threadId);
    }
    startAfter.set(threadId, target);
    updates.push({
      threadId,
      startAfterThreadId: target,
      kind: target === null ? "clear" : previous === null ? "set" : "reorder",
    });
  };

  const detached = input.detachedThreadId;
  if (detached !== undefined && (startAfter.get(detached) ?? null) !== null) {
    splice(detached, null);
  }
  input.chain.forEach((threadId, index) => {
    const previous = startAfter.get(threadId) ?? null;
    // The head keeps a predecessor outside the queue, but not one the queue shows or removed.
    const target =
      index > 0
        ? input.chain[index - 1]!
        : previous !== null && startAfter.has(previous)
          ? null
          : previous;
    if (previous !== target) splice(threadId, target);
  });
  return updates;
}

function chainIds(
  before: ReadonlyArray<FollowOnQueueItem>,
  currentThreadId: ThreadId | null,
  after: ReadonlyArray<FollowOnQueueItem>,
): ReadonlyArray<ThreadId> {
  return [
    ...before.map((item) => item.id),
    ...(currentThreadId !== null ? [currentThreadId] : []),
    ...after.map((item) => item.id),
  ];
}

/**
 * Removes one thread from the queue. It stops following anything, and the threads on either
 * side of it are re-linked. `nextPriorThreadId` is the new last thread before the viewed thread,
 * or `null` when nothing is left to follow.
 */
export function planFollowOnQueueRemove(input: {
  readonly beforeQueue: ReadonlyArray<FollowOnQueueItem>;
  readonly afterQueue: ReadonlyArray<FollowOnQueueItem>;
  readonly removedThreadId: ThreadId;
  /** The viewed thread once sent; a draft is not on the server. */
  readonly currentThreadId?: ThreadId | null | undefined;
}): FollowOnQueuePlan | null {
  const { beforeQueue, afterQueue, removedThreadId, currentThreadId = null } = input;
  if (![...beforeQueue, ...afterQueue].some((item) => item.id === removedThreadId)) return null;

  const nextBefore = beforeQueue.filter((item) => item.id !== removedThreadId);
  const nextAfter = afterQueue.filter((item) => item.id !== removedThreadId);
  const nextPriorThreadId = nextBefore.at(-1)?.id ?? null;
  return {
    nextPriorThreadId,
    serverUpdates: planChainSplices({
      links: queueLinks({ beforeQueue, afterQueue, currentThreadId }),
      chain: chainIds(nextBefore, currentThreadId, nextAfter),
      detachedThreadId: removedThreadId,
    }),
  };
}

/**
 * Reorders an item within or across `beforeQueue` and `afterQueue`.
 * The running head (when `beforeQueue[0]?.isRunning` is true) stays at index 0.
 */
export function planFollowOnQueueReorder(input: {
  readonly beforeQueue: ReadonlyArray<FollowOnQueueItem>;
  readonly afterQueue: ReadonlyArray<FollowOnQueueItem>;
  readonly movedThreadId: ThreadId;
  readonly targetList: "before" | "after";
  readonly targetIndex: number;
  /** The viewed thread once sent; a draft is not on the server. */
  readonly currentThreadId?: ThreadId | null | undefined;
}): FollowOnQueuePlan | null {
  const { beforeQueue, afterQueue, movedThreadId, targetList, targetIndex } = input;
  const currentThreadId = input.currentThreadId ?? null;
  const movedItem = [...beforeQueue, ...afterQueue].find((item) => item.id === movedThreadId);
  if (!movedItem) return null;

  const runningHead = beforeQueue[0]?.isRunning === true ? beforeQueue[0] : null;
  if (runningHead !== null && movedItem.id === runningHead.id) {
    // The running thread is already executing and must remain at the head of the queue.
    return null;
  }

  const nextBefore = beforeQueue.filter((item) => item.id !== movedThreadId);
  const nextAfter = afterQueue.filter((item) => item.id !== movedThreadId);

  if (targetList === "before") {
    const minIndex = runningHead !== null && nextBefore[0]?.id === runningHead.id ? 1 : 0;
    const clampedIndex = Math.max(minIndex, Math.min(targetIndex, nextBefore.length));
    nextBefore.splice(clampedIndex, 0, movedItem);
  } else {
    const clampedIndex = Math.max(0, Math.min(targetIndex, nextAfter.length));
    nextAfter.splice(clampedIndex, 0, movedItem);
  }

  if (nextBefore.length === 0) {
    return null;
  }

  return {
    nextPriorThreadId: nextBefore.at(-1)?.id ?? null,
    serverUpdates: planChainSplices({
      links: queueLinks({ beforeQueue, afterQueue, currentThreadId }),
      chain: chainIds(nextBefore, currentThreadId, nextAfter),
    }),
  };
}

/**
 * Plans the effect of dropping a sidebar thread into `beforeQueue` at `insertIndex`
 * (`0` = above the first item, `beforeQueue.length` = below the last item / onto empty dropzone).
 */
export function planSidebarDropIntoFollowOnQueue(input: {
  readonly beforeQueue: ReadonlyArray<FollowOnQueueItem>;
  readonly afterQueue: ReadonlyArray<FollowOnQueueItem>;
  readonly droppedThread: FollowOnQueueItem;
  readonly insertIndex: number;
  /** The viewed thread once sent; a draft is not on the server. */
  readonly currentThreadId?: ThreadId | null | undefined;
}): FollowOnQueuePlan {
  const { beforeQueue, afterQueue, droppedThread, insertIndex } = input;
  const currentThreadId = input.currentThreadId ?? null;
  const unchanged = { nextPriorThreadId: beforeQueue.at(-1)?.id ?? null, serverUpdates: [] };

  if ([...beforeQueue, ...afterQueue].some((item) => item.id === droppedThread.id)) {
    const existingBeforeIndex = beforeQueue.findIndex((item) => item.id === droppedThread.id);
    const adjustedIndex =
      existingBeforeIndex !== -1 && existingBeforeIndex < insertIndex
        ? insertIndex - 1
        : insertIndex;
    return (
      planFollowOnQueueReorder({
        beforeQueue,
        afterQueue,
        movedThreadId: droppedThread.id,
        targetList: "before",
        targetIndex: adjustedIndex,
        currentThreadId,
      }) ?? unchanged
    );
  }

  const runningHead = beforeQueue[0]?.isRunning === true ? beforeQueue[0] : null;
  // A running thread can only head the queue; dropped anywhere else, the viewed thread waits on it alone.
  const nextBefore =
    droppedThread.isRunning && !(runningHead === null && insertIndex === 0)
      ? [droppedThread]
      : beforeQueue.toSpliced(
          Math.max(runningHead !== null ? 1 : 0, Math.min(insertIndex, beforeQueue.length)),
          0,
          droppedThread,
        );
  return {
    nextPriorThreadId: nextBefore.at(-1)?.id ?? droppedThread.id,
    serverUpdates: planChainSplices({
      links: queueLinks({ beforeQueue, afterQueue, currentThreadId, extraItems: [droppedThread] }),
      chain: chainIds(nextBefore, currentThreadId, afterQueue),
    }),
  };
}

/**
 * Resolves the insertion index (`0..itemMidpoints.length`) for a pointer over the
 * enlarged follow-on thread drop area, or `null` once it is at or below `dropAreaBottom`
 * (the top of the composer). Anything between the last item and that line drops at the end.
 */
export function resolveFollowOnDropSlotIndex(input: {
  readonly pointerY: number;
  readonly itemMidpoints: ReadonlyArray<number>;
  readonly dropAreaBottom: number | null;
}): number | null {
  const { pointerY, itemMidpoints, dropAreaBottom } = input;
  if (itemMidpoints.length === 0) return 0;
  if (dropAreaBottom !== null && pointerY > dropAreaBottom) {
    return null;
  }
  for (let index = 0; index < itemMidpoints.length; index += 1) {
    if (pointerY < itemMidpoints[index]!) {
      return index;
    }
  }
  return itemMidpoints.length;
}
