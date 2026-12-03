import {
  DndContext,
  type DragEndEvent,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import { restrictToVerticalAxis } from "@dnd-kit/modifiers";
import {
  SortableContext,
  arrayMove,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ThreadStructure } from "@t3tools/client-runtime/state/models";
import { deriveThreadQueueWorkflowState } from "@t3tools/client-runtime/state/thread-workflows";
import type { EnvironmentId, ScopedThreadRef, ThreadId } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { useNavigate } from "@tanstack/react-router";
import { CircleDashedIcon, CircleDotDashedIcon, GripVerticalIcon } from "lucide-react";
import { T, useGT } from "gt-react";
import { type RefObject, useEffect, useRef, useState } from "react";

import { cn } from "~/lib/utils";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { buildThreadRouteParams } from "../../threadRoutes";
import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { type FollowOnQueueItem, planFollowOnQueueReorder } from "./followOnQueue.logic";
import type { EditQueuedRunRequest } from "./QueuedRunsControl";
import { threadContextDropTargetProps, useThreadContextDrop } from "./threadContextDrag";
import { TimelineSystemDivider } from "./TimelineSystemDivider";

// Threads waiting to open their first queued prompt in edit mode after being unqueued.
const pendingFirstQueuedRunEditsAtom = Atom.make<Readonly<Record<string, true>>>({}).pipe(
  Atom.withLabel("web-pending-first-queued-run-edits"),
);

export function requestEditFirstQueuedRun(threadRef: ScopedThreadRef): void {
  const key = scopedThreadKey(threadRef);
  const current = appAtomRegistry.get(pendingFirstQueuedRunEditsAtom);
  if (current[key]) return;
  appAtomRegistry.set(pendingFirstQueuedRunEditsAtom, { ...current, [key]: true });
}

function consumePendingFirstQueuedRunEdit(threadKey: string): boolean {
  const current = appAtomRegistry.get(pendingFirstQueuedRunEditsAtom);
  if (!current[threadKey]) return false;
  const { [threadKey]: _removed, ...rest } = current;
  appAtomRegistry.set(pendingFirstQueuedRunEditsAtom, rest);
  return true;
}

export function usePendingFirstQueuedRunEdit(input: {
  readonly routeThreadKey: string;
  readonly activeThreadId: ThreadId | null;
  readonly serverProjection: ThreadStructure | null;
  readonly beginEdit: (request: EditQueuedRunRequest) => void;
}) {
  const { routeThreadKey, activeThreadId, serverProjection, beginEdit } = input;
  const pendingFirstQueuedRunEdits = useAtomValue(pendingFirstQueuedRunEditsAtom);
  const hasPendingFirstQueuedRunEdit = pendingFirstQueuedRunEdits[routeThreadKey] === true;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- consumes a sidebar unqueue request to open the first queued prompt in edit mode once projection loads
  useEffect(() => {
    if (!hasPendingFirstQueuedRunEdit || activeThreadId === null || serverProjection === null) {
      return;
    }
    if (!consumePendingFirstQueuedRunEdit(routeThreadKey)) return;
    const firstQueued = deriveThreadQueueWorkflowState(serverProjection).queuedRuns.find(
      (entry) => entry.context?.guest === undefined,
    );
    if (!firstQueued) return;
    beginEdit({
      runId: firstQueued.run.id,
      messageId: firstQueued.run.userMessageId,
      text: firstQueued.text,
      attachments: firstQueued.attachments,
    });
  }, [activeThreadId, beginEdit, hasPendingFirstQueuedRunEdit, routeThreadKey, serverProjection]);
}

function QueueDropSlot({
  environmentId,
  slotKey,
  label,
  empty = false,
  controlledActive,
  onDropThreads,
}: {
  readonly environmentId: EnvironmentId;
  readonly slotKey: string;
  readonly label?: string | undefined;
  readonly empty?: boolean | undefined;
  /** When set, the parent thread-area drop overlay owns hit testing and drives active highlight. */
  readonly controlledActive?: boolean | undefined;
  readonly onDropThreads: (refs: ReadonlyArray<ScopedThreadRef>) => void;
}) {
  const gt = useGT();
  const ref = useRef<HTMLDivElement | null>(null);
  const isControlled = controlledActive !== undefined;
  useThreadContextDrop(ref, environmentId, slotKey, (refs) => {
    if (isControlled) return;
    onDropThreads(refs);
  });
  const dropProps = isControlled
    ? { "data-thread-context-over": controlledActive ? "true" : undefined }
    : threadContextDropTargetProps();

  if (empty) {
    return (
      <div
        ref={ref}
        {...dropProps}
        data-testid="follow-on-queue-empty-dropzone"
        className="flex items-center justify-center rounded-lg border border-dashed border-border/80 bg-card/50 px-3 py-2.5 text-xs text-muted-foreground transition-colors data-[thread-context-over=true]:border-primary data-[thread-context-over=true]:bg-primary/8 data-[thread-context-over=true]:text-foreground"
      >
        {label ?? gt`Drop here to complete prior`}
      </div>
    );
  }

  return (
    <div
      ref={ref}
      {...dropProps}
      data-testid={`follow-on-queue-drop-slot-${slotKey}`}
      className="group/drop-slot relative flex h-3 items-center justify-center transition-all data-[thread-context-over=true]:h-6"
    >
      <div className="h-0.5 w-full rounded-full bg-border/50 transition-colors group-data-[thread-context-over=true]/drop-slot:h-1 group-data-[thread-context-over=true]/drop-slot:bg-primary" />
    </div>
  );
}

function SortableQueueItemRow({
  item,
  canReorder,
  isDragActive,
  onRemove,
}: {
  readonly item: FollowOnQueueItem;
  readonly canReorder: boolean;
  readonly isDragActive: boolean;
  readonly onRemove?: ((threadId: ThreadId) => void) | undefined;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const disabled = !canReorder || item.isRunning;
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: item.id,
    disabled,
    animateLayoutChanges: () => false,
  });
  // The grip keeps keyboard reordering; the row only starts pointer drags so Enter on its buttons still acts.
  const { onKeyDown: _rowKeyDown, ...rowListeners } = listeners ?? {};

  return (
    <li
      ref={setNodeRef}
      style={{
        transform: CSS.Translate.toString(transform),
        transition: isDragging || !isDragActive ? undefined : transition,
      }}
      data-follow-on-queue-item="true"
      data-testid={`follow-on-queue-item-${item.id}`}
      data-running={item.isRunning ? "true" : "false"}
      className={cn(
        "group/queue-item flex items-center gap-2 rounded-md border border-border/60 bg-card/75 px-2.5 text-xs transition-colors",
        !isDragActive && "hover:bg-accent/50",
        !disabled && "touch-none cursor-grab active:cursor-grabbing",
        onRemove ? "py-1" : "py-1.5",
        isDragging && "relative z-10 bg-background opacity-90 shadow-md",
      )}
      {...(disabled ? {} : rowListeners)}
    >
      {canReorder ? (
        <button
          type="button"
          aria-label={gt`Reorder ${{ title: item.title }}`}
          disabled={disabled}
          className={cn(
            "inline-flex shrink-0 items-center text-muted-foreground/60 outline-none",
            disabled
              ? "cursor-default opacity-30"
              : "cursor-grab hover:text-foreground active:cursor-grabbing",
          )}
          {...attributes}
          {...listeners}
        >
          <GripVerticalIcon aria-hidden className="size-3.5" />
        </button>
      ) : null}

      {/* A button, not a link: dnd-kit only stops the click after a drag, so a link would still navigate natively. */}
      <button
        type="button"
        onClick={() =>
          void navigate({
            to: "/$environmentId/$threadId",
            params: buildThreadRouteParams(scopeThreadRef(item.environmentId, item.id)),
          })
        }
        className={cn(
          "min-w-0 flex-1 truncate text-start font-medium text-foreground outline-none hover:underline focus-visible:underline",
          !disabled && "cursor-grab active:cursor-grabbing",
        )}
      >
        {item.title}
      </button>

      {item.isRunning ? (
        <span className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-info-foreground">
          <CircleDashedIcon aria-hidden className="size-3 shrink-0" />
          <T>Working</T>
        </span>
      ) : (
        <span className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-muted-foreground">
          <CircleDotDashedIcon aria-hidden className="size-3 shrink-0" />
          <T>Waiting</T>
        </span>
      )}

      {onRemove ? (
        <Button
          size="micro"
          variant="ghost-muted"
          aria-label={gt`Remove ${{ title: item.title }} from the queue`}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={() => onRemove(item.id)}
        >
          <T>Remove</T>
        </Button>
      ) : null}
    </li>
  );
}

export function FollowOnWaitingDivider() {
  const gt = useGT();
  return (
    <div className="mb-3" data-testid="follow-on-waiting-divider">
      <TimelineSystemDivider label={gt`Waiting`} icon={CircleDotDashedIcon} />
    </div>
  );
}

export function FollowOnQueueSection({
  section,
  environmentId,
  beforeQueue,
  afterQueue,
  isSidebarDragging = false,
  activeDropSlotIndex,
  listRef,
  canOperate = true,
  newThread = false,
  hasQueuedTurns = false,
  onRemoveItem,
  onReorderQueue,
  onDropSidebarThread,
}: {
  readonly section: "before" | "after";
  readonly environmentId: EnvironmentId;
  readonly beforeQueue: ReadonlyArray<FollowOnQueueItem>;
  readonly afterQueue: ReadonlyArray<FollowOnQueueItem>;
  readonly isSidebarDragging?: boolean | undefined;
  /** Controlled by ChatView's full-thread drop overlay when dragging a sidebar thread. */
  readonly activeDropSlotIndex?: number | null | undefined;
  readonly listRef?: RefObject<HTMLOListElement | null> | undefined;
  readonly canOperate?: boolean | undefined;
  /** The viewed thread is an unsent draft, which changes how the queue tooltips read. */
  readonly newThread?: boolean | undefined;
  /** The thread already has a queued prompt with a Send now button directly below this list. */
  readonly hasQueuedTurns?: boolean | undefined;
  readonly onRemoveItem?: ((threadId: ThreadId) => void) | undefined;
  /** Resolves false when the reorder did not apply, so the dropped order is released. */
  readonly onReorderQueue: (input: {
    readonly movedThreadId: ThreadId;
    readonly targetList: "before" | "after";
    readonly targetIndex: number;
  }) => Promise<boolean>;
  readonly onDropSidebarThread?:
    | ((refs: ReadonlyArray<ScopedThreadRef>, insertIndex: number) => void)
    | undefined;
}) {
  const gt = useGT();
  const serverItems = section === "before" ? beforeQueue : afterQueue;
  const sensors = useSensors(
    // A click stays a click. Moving the pointer starts the reorder.
    useSensor(PointerSensor, { activationConstraint: { distance: 8 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const [isDragActive, setIsDragActive] = useState(false);
  // Holds the dropped order while the start-after updates land, so the row never jumps back.
  const [optimisticOrder, setOptimisticOrder] = useState<ReadonlyArray<ThreadId> | null>(null);
  const serverOrder = serverItems.map((item) => item.id);
  if (
    optimisticOrder !== null &&
    (optimisticOrder.join("\0") === serverOrder.join("\0") ||
      optimisticOrder.length !== serverOrder.length ||
      !optimisticOrder.every((id) => serverOrder.includes(id)))
  ) {
    setOptimisticOrder(null);
  }
  const items =
    optimisticOrder === null
      ? serverItems
      : optimisticOrder.flatMap((id) => serverItems.filter((item) => item.id === id));

  if (section === "before" && items.length === 0 && !isSidebarDragging) {
    return null;
  }
  if (section === "after" && items.length === 0) {
    return null;
  }

  const title = section === "before" ? gt`Wait for...` : gt`Then run...`;
  const hint =
    section === "before"
      ? newThread
        ? gt`Your new thread waits until these threads finish.`
        : gt`This thread waits until these threads finish.`
      : newThread
        ? gt`These threads run after your new thread finishes.`
        : gt`These threads run after this thread finishes.`;
  const hideSingleRemoveForSendNow = section === "before" && hasQueuedTurns && items.length === 1;
  const removeItem = canOperate && !hideSingleRemoveForSendNow ? onRemoveItem : undefined;
  const itemIds = items.map((item) => item.id);
  const movableItemCount = items.filter((item) => !item.isRunning).length;
  const canReorder = canOperate && movableItemCount > 1;
  const usesControlledOverlay = activeDropSlotIndex !== undefined;

  const handleDragEnd = (event: DragEndEvent) => {
    // The plan reads the server's order, so a second drop waits for the first to land.
    if (event.over === null || event.active.id === event.over.id || optimisticOrder !== null) {
      return;
    }
    const activeId = String(event.active.id) as ThreadId;
    const overId = String(event.over.id) as ThreadId;
    const fromIndex = items.findIndex((item) => item.id === activeId);
    const overIndex = items.findIndex((item) => item.id === overId);
    if (fromIndex === -1 || overIndex === -1) return;
    // The running head stays first, as planFollowOnQueueReorder enforces.
    const targetIndex = Math.max(items[0]?.isRunning ? 1 : 0, overIndex);
    const plan = planFollowOnQueueReorder({
      beforeQueue,
      afterQueue,
      movedThreadId: activeId,
      targetList: section,
      targetIndex,
    });
    if (!plan) return;
    const nextOrder = arrayMove(
      items.map((item) => item.id),
      fromIndex,
      targetIndex,
    );
    setOptimisticOrder(nextOrder);
    void onReorderQueue({
      movedThreadId: activeId,
      targetList: section,
      targetIndex,
    }).then((applied) => {
      if (!applied) setOptimisticOrder((current) => (current === nextOrder ? null : current));
    });
  };

  return (
    <div
      data-testid={`follow-on-queue-${section}`}
      className={cn(
        "mx-auto w-full max-w-4xl",
        isSidebarDragging && usesControlledOverlay ? "pointer-events-none" : "pointer-events-auto",
      )}
    >
      <div className="mb-1.5 flex items-center gap-2 px-0.5">
        <Tooltip>
          <TooltipTrigger
            render={<span className="cursor-default text-xs font-medium text-muted-foreground" />}
          >
            {title}
          </TooltipTrigger>
          <TooltipPopup side="top">{hint}</TooltipPopup>
        </Tooltip>
      </div>

      {section === "before" && items.length === 0 ? (
        <QueueDropSlot
          environmentId={environmentId}
          slotKey="empty-0"
          label={gt`Drop here to complete prior`}
          empty
          controlledActive={usesControlledOverlay ? activeDropSlotIndex === 0 : undefined}
          onDropThreads={(refs) => onDropSidebarThread?.(refs, 0)}
        />
      ) : (
        <DndContext
          sensors={sensors}
          collisionDetection={closestCenter}
          modifiers={[restrictToVerticalAxis]}
          onDragStart={() => setIsDragActive(true)}
          onDragEnd={(event) => {
            setIsDragActive(false);
            handleDragEnd(event);
          }}
          onDragCancel={() => setIsDragActive(false)}
        >
          <SortableContext items={itemIds} strategy={verticalListSortingStrategy}>
            {section === "before" && isSidebarDragging && onDropSidebarThread ? (
              <QueueDropSlot
                environmentId={environmentId}
                slotKey="before-0"
                controlledActive={usesControlledOverlay ? activeDropSlotIndex === 0 : undefined}
                onDropThreads={(refs) => onDropSidebarThread(refs, 0)}
              />
            ) : null}
            <ol ref={listRef} aria-label={title} className="flex flex-col gap-1">
              {items.map((item, index) => (
                <div key={item.id} className="flex flex-col gap-1">
                  <SortableQueueItemRow
                    item={item}
                    canReorder={canReorder}
                    isDragActive={isDragActive}
                    onRemove={removeItem}
                  />
                  {section === "before" && isSidebarDragging && onDropSidebarThread ? (
                    <QueueDropSlot
                      environmentId={environmentId}
                      slotKey={`before-${index + 1}`}
                      controlledActive={
                        usesControlledOverlay ? activeDropSlotIndex === index + 1 : undefined
                      }
                      onDropThreads={(refs) => onDropSidebarThread(refs, index + 1)}
                    />
                  ) : null}
                </div>
              ))}
            </ol>
          </SortableContext>
        </DndContext>
      )}
    </div>
  );
}
