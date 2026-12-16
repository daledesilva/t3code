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
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  resolveQueuedRunSelectionDiffs,
  type QueuedRunSelectionDiff,
} from "@t3tools/client-runtime/handoff";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  deriveThreadQueueWorkflowState,
  queuedRunMoves,
} from "@t3tools/client-runtime/state/thread-workflows";
import {
  assistantCitationsToPlainText,
  collectAssistantCitations,
} from "@t3tools/shared/assistantCitations";
import { isSlashCommand } from "@t3tools/shared/composerTrigger";
import {
  isAttachmentOnlyBootstrapPrompt,
  replaceComposerContextReferences,
} from "@t3tools/shared/composerContextReferences";
import { composerFileLinksToPlainText } from "@t3tools/shared/composerInlineTokens";
import {
  parseGoalCommand,
  ProviderDriverKind,
  type ChatAttachment as ContractChatAttachment,
  type EnvironmentId,
  type KeybindingShortcut,
  type MessageId,
  type ModelSelection,
  type RunId,
  type ServerProvider,
  type ThreadId,
} from "@t3tools/contracts";
import { resolveUserMessagePresentation } from "@t3tools/client-runtime/user-message";
import { Link } from "@tanstack/react-router";
import {
  ArrowUpIcon,
  CalendarClockIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  CircleStopIcon,
  Clock3Icon,
  MessagesSquareIcon,
  LinkIcon,
  PencilIcon,
  PlayIcon,
  XIcon,
} from "lucide-react";
import * as DateTime from "effect/DateTime";
import { msg, T, useGT, useMessages, plural, part } from "gt-react";
import { errorDisplayMessage, thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  Children,
  useId,
  useImperativeHandle,
  useRef,
  useState,
  type ReactNode,
  type Ref,
} from "react";

import { useAssetUrls } from "../../assets/assetUrls";
import {
  applyProviderInstanceSettings,
  deriveProviderInstanceEntries,
} from "../../providerInstances";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "../../state/server";
import { threadEnvironment } from "../../state/threads";
import { useQuietThreadProjection, useQuietThreadShell } from "../../state/entities";
import { useEnvironment } from "../../state/environments";
import { useAtomCommand } from "../../state/use-atom-command";
import { isImageAttachment, type ChatImageAttachment, type ChatMessage } from "../../types";
import { cn } from "~/lib/utils";
import { markdownProseDirection } from "~/textDirection";
import { trimMessageText } from "@t3tools/shared/model";
import { formatShortcutKeyParts, formatShortcutLabel } from "../../keybindings";
import { Button, InlineButton } from "../ui/button";
import { Kbd, KbdGroup } from "../ui/kbd";
import { toastManager } from "../ui/toast";

import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import type { TimestampFormat } from "@t3tools/contracts/settings";
import { ContextImplicationInfo, resolveSelectionDisplay } from "./ContextImplicationInfo";
import { AssistantCitationChip } from "./AssistantCitationChip";
import { GuestMessageName } from "./guestMessageStyle";
import { MessageCopyButton } from "./MessageCopyButton";
import { promptLinkFor } from "../promptLinks/copyPromptLink";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";
import { TimelineRowTimestamp } from "./TimelineRowParts";
import { TimelineSystemDivider } from "./TimelineSystemDivider";
import { FoldedMessageHeader, useScheduledTaskTitle } from "./TimelineUserMessageRow";
import { buildExpandedImagePreview, type ExpandedImagePreview } from "./ExpandedImagePreview";
import {
  QueuedRunInlineComposer,
  type QueuedRunInlineEditorContext,
} from "./QueuedRunInlineComposer";
import { buildQueueSortableEntries, planQueueDragEnd } from "./queuedRunsControl.logic";

export interface EditQueuedRunRequest {
  readonly runId: RunId;
  readonly messageId: MessageId;
  readonly text: string;
  readonly attachments: ReadonlyArray<ContractChatAttachment>;
  readonly modelSelection?: ModelSelection;
}

export interface QueuedRunsControlHandle {
  steerNext: (repeat: boolean) => boolean;
  editLatest: (repeat: boolean) => boolean;
}

type ThreadQueueProjection = Parameters<typeof deriveThreadQueueWorkflowState>[0];

function queuedImageResources(projection: ThreadQueueProjection | undefined) {
  if (!projection) return [];
  return deriveThreadQueueWorkflowState(projection).queuedRuns.flatMap(({ attachments }) =>
    attachments.flatMap((attachment) =>
      isImageAttachment(attachment)
        ? [{ _tag: "attachment" as const, attachmentId: attachment.id }]
        : [],
    ),
  );
}

export function QueuedRunsControl({
  ref,
  ...props
}: {
  readonly ref?: Ref<QueuedRunsControlHandle>;
  readonly canOperateThread: boolean;
  readonly steerShortcut?: KeybindingShortcut | null;
  readonly editShortcutLabel?: string | null;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly optimisticMessages: ReadonlyArray<
    Pick<ChatMessage, "id" | "inputIntent" | "text" | "attachments">
  >;
  readonly editingRunId: RunId | null;
  /** Set while editing is unavailable (for example, a read-only connection). */
  readonly editBlockedReason: string | null;
  readonly onEditQueuedRun: (request: EditQueuedRunRequest) => void;
  readonly inlineEditor?: QueuedRunInlineEditorContext | null;
  readonly timestampFormat: TimestampFormat;
  readonly onOpenThread: (threadId: ThreadId, environmentId?: EnvironmentId) => void;
  readonly onImageExpand: (preview: ExpandedImagePreview) => void;
  readonly canResume?: boolean;
  readonly isResuming?: boolean;
  readonly workspaceMissing?: boolean;
  readonly onResume?: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const steerShortcutLabel = props.steerShortcut ? formatShortcutLabel(props.steerShortcut) : null;
  const steerShortcutKeyParts = props.steerShortcut
    ? formatShortcutKeyParts(props.steerShortcut)
    : null;
  const projection = useQuietThreadProjection(
    scopeThreadRef(props.environmentId, props.threadId),
  )?.projection;
  const providers =
    useAtomValue(serverEnvironment.providersValueAtom(props.environmentId)) ??
    EMPTY_SERVER_PROVIDERS;
  const promote = useAtomCommand(threadEnvironment.promoteQueuedRun);
  const resume = useAtomCommand(threadEnvironment.resumeThreadQueue);
  const cancel = useAtomCommand(threadEnvironment.cancelQueuedRun);
  const reorder = useAtomCommand(threadEnvironment.reorderQueuedRun);
  const merge = useAtomCommand(threadEnvironment.mergeQueuedRuns);
  const hold = useAtomCommand(threadEnvironment.holdQueuedRun);
  const sensors = useSensors(
    // A click stays a click. Moving the pointer starts moving a queue stop.
    useSensor(PointerSensor, { activationConstraint: { distance: 8 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const queueListId = useId();
  const [busyRunId, setBusyRunId] = useState<RunId | null>(null);
  const [isDraggingAny, setIsDraggingAny] = useState(false);
  const [optimisticQueue, setOptimisticQueue] = useState<{
    readonly targetSignature: string;
    readonly orderedRunIds: ReadonlyArray<RunId>;
    readonly stopBeforeRunIds: ReadonlySet<RunId>;
  } | null>(null);
  const dragMutationInFlightRef = useRef(false);
  const steerInFlightRef = useRef(false);
  // Run-only acknowledgements can resurrect pending rows after cancellation or startup.
  const acknowledgedMessageIds = new Set((projection?.messages ?? []).map((message) => message.id));
  const queuedImageAttachmentResources = queuedImageResources(projection);
  const queuedImageAttachmentUrls = useAssetUrls(
    props.environmentId,
    queuedImageAttachmentResources,
  );
  const workflow = projection ? deriveThreadQueueWorkflowState(projection, messages) : null;
  const serverQueued = workflow?.queuedRuns ?? [];
  const serverQueueSignature = serverQueued
    .map(
      ({ run }) =>
        `${run.id}:${run.queueHoldReasons?.includes("stop_before") === true ? "1" : "0"}`,
    )
    .join("\0");
  const serverRunIdSet = new Set(serverQueued.map(({ run }) => run.id));
  const activeOptimisticQueue =
    optimisticQueue !== null &&
    serverQueueSignature !== optimisticQueue.targetSignature &&
    optimisticQueue.orderedRunIds.length === serverQueued.length &&
    optimisticQueue.orderedRunIds.every((id) => serverRunIdSet.has(id))
      ? optimisticQueue
      : null;
  const queued = (() => {
    if (activeOptimisticQueue === null) return serverQueued;
    const byId = new Map(serverQueued.map((entry) => [entry.run.id, entry] as const));
    const ordered: Array<(typeof serverQueued)[number]> = [];
    for (const runId of activeOptimisticQueue.orderedRunIds) {
      const entry = byId.get(runId);
      if (entry) {
        ordered.push(entry);
        byId.delete(runId);
      }
    }
    for (const remaining of byId.values()) ordered.push(remaining);
    return ordered;
  })();
  const selectionDiffs = resolveQueuedRunSelectionDiffs(projection, queued, providers, messages);
  const activeRun = workflow?.activeRun ?? null;
  const canSendRun = (startsOwnTurn: boolean, stopBlocksPromotion = false) =>
    !props.workspaceMissing &&
    (workflow?.canSendNow === true ||
      (workflow?.canPromoteToSteer === true &&
        !stopBlocksPromotion &&
        (!startsOwnTurn || workflow.promoteSkipsCompaction === true)));
  const queuedImageUrlById = new Map(
    queuedImageAttachmentUrls.flatMap((url, index) => {
      const resource = queuedImageAttachmentResources[index];
      return url && resource ? [[resource.attachmentId, url] as const] : [];
    }),
  );
  const optimisticQueued = props.optimisticMessages.filter(
    (message) => message.inputIntent === "queued_turn" && !acknowledgedMessageIds.has(message.id),
  );
  const items = [
    ...queued.map(({ run, text, attachments, context, message }, serverIndex) => ({
      key: run.id,
      message,
      runId: run.id,
      messageId: run.userMessageId,
      modelSelection: run.modelSelection,
      selectionDiff: selectionDiffs[serverIndex] ?? null,
      stopsBefore:
        activeOptimisticQueue !== null
          ? activeOptimisticQueue.stopBeforeRunIds.has(run.id)
          : run.queueHoldReasons?.includes("stop_before") === true,
      startsOwnTurn: queued[serverIndex]!.startsOwnTurn,
      stopBlocksPromotion: queued[serverIndex]!.stopBlocksPromotion,
      serverIndex,
      text,
      // A guest's message keeps the guest's words; the owner can cancel it, not rewrite it.
      editable: context?.guest === undefined,
      attachments,
      thumbnails: attachments.filter(isImageAttachment).map<ChatImageAttachment>((attachment) => {
        const previewUrl = queuedImageUrlById.get(attachment.id);
        return {
          ...attachment,
          type: "image",
          ...(previewUrl ? { previewUrl } : {}),
        };
      }),
      pending: false,
    })),
    ...optimisticQueued.map((message) => ({
      key: message.id,
      message: undefined,
      runId: null,
      messageId: null,
      modelSelection: undefined,
      selectionDiff: null,
      stopsBefore: false,
      startsOwnTurn: false,
      stopBlocksPromotion: false,
      serverIndex: null,
      text: message.text,
      editable: true,
      attachments: [] as ReadonlyArray<ContractChatAttachment>,
      thumbnails: (message.attachments ?? []).filter(isImageAttachment),
      pending: true,
    })),
  ];

  const sendQueuedMessage = async (queuedRunId: RunId) => {
    const startsOwnTurn = queued.some(
      (entry) => entry.run.id === queuedRunId && entry.startsOwnTurn,
    );
    if (!canSendRun(startsOwnTurn) || steerInFlightRef.current) return;
    steerInFlightRef.current = true;
    setBusyRunId(queuedRunId);
    const result = workflow?.canSendNow
      ? await resume({
          environmentId: props.environmentId,
          input: { threadId: props.threadId, runId: queuedRunId },
        })
      : activeRun !== null
        ? await promote({
            environmentId: props.environmentId,
            input: { threadId: props.threadId, queuedRunId, targetRunId: activeRun.id },
          })
        : null;
    steerInFlightRef.current = false;
    setBusyRunId(null);
    if (result?._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: messages(msg("Could not send queued message")),
        description:
          error instanceof Error
            ? (thrownErrorMessage(error, messages) ?? error.message)
            : messages(msg("An error occurred.")),
      });
    }
  };

  useImperativeHandle(ref, () => ({
    steerNext(repeat) {
      const next = queued[0];
      if (!next) return optimisticQueued.length > 0;
      // Keep the chord whenever a queued head exists, even if blocked or being edited,
      // so it cannot fall through to submit the composer draft or insert a line break.
      if (
        next.run.id === props.editingRunId ||
        !canSendRun(next.startsOwnTurn, next.stopBlocksPromotion)
      ) {
        return true;
      }
      if (!repeat && busyRunId === null) void sendQueuedMessage(next.run.id);
      return true;
    },
    // Leave the key to caret navigation while editing.
    editLatest(repeat) {
      const latest = queued.at(-1);
      if (
        !latest ||
        latest.context?.guest !== undefined ||
        props.editingRunId !== null ||
        props.editBlockedReason !== null ||
        busyRunId !== null
      ) {
        return false;
      }
      if (!repeat) {
        props.onEditQueuedRun({
          runId: latest.run.id,
          messageId: latest.run.userMessageId,
          text: latest.text,
          attachments: latest.attachments,
          ...(latest.run.modelSelection === undefined
            ? {}
            : { modelSelection: latest.run.modelSelection }),
        });
      }
      return true;
    },
  }));

  if (items.length === 0) return null;

  const remove = async (runId: RunId) => {
    setOptimisticQueue(null);
    setBusyRunId(runId);
    await cancel({
      environmentId: props.environmentId,
      input: { threadId: props.threadId, runId },
    });
    setBusyRunId(null);
  };

  const mergeQueuedMessages = async (targetRunId: RunId, sourceRunId: RunId) => {
    setOptimisticQueue(null);
    setBusyRunId(targetRunId);
    await merge({
      environmentId: props.environmentId,
      input: { threadId: props.threadId, targetRunId, sourceRunId },
    });
    setBusyRunId(null);
  };

  const move = async (runId: RunId, beforeRunId: RunId | null) => {
    setOptimisticQueue(null);
    setBusyRunId(runId);
    const result = await reorder({
      environmentId: props.environmentId,
      input: { threadId: props.threadId, runId, beforeRunId },
    });
    setBusyRunId(null);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      toastManager.add({
        type: "error",
        title:
          errorDisplayMessage(squashAtomCommandFailure(result), messages) ??
          messages(msg("An error occurred.")),
      });
    }
  };

  const setStopBeforeQueuedRun = async (queuedRunId: RunId, held: boolean) => {
    setOptimisticQueue(null);
    setBusyRunId(queuedRunId);
    const result = await hold({
      environmentId: props.environmentId,
      input: {
        threadId: props.threadId,
        runId: queuedRunId,
        reason: "stop_before",
        held,
      },
    });
    setBusyRunId((current) => (current === queuedRunId ? null : current));
    if (result?._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      toastManager.add({
        type: "error",
        title: held ? gt`Could not stop queue here` : gt`Could not cancel queue stop`,
        description: thrownErrorMessage(squashAtomCommandFailure(result), messages),
      });
    }
  };

  const queueEntries = buildQueueSortableEntries({
    items,
    hasActiveRun: activeRun !== null,
  });
  const canReorder = queued.length > 1;
  const sortableIds = queueEntries.map((entry) => entry.id);

  const handleDragEnd = (event: DragEndEvent) => {
    if (
      event.over === null ||
      event.active.id === event.over.id ||
      busyRunId !== null ||
      dragMutationInFlightRef.current
    ) {
      return;
    }
    const plan = planQueueDragEnd({
      entries: queueEntries,
      activeId: String(event.active.id),
      overId: String(event.over.id),
    });
    if (plan === null) return;

    const stopBeforeRunIds = new Set(plan.stopBeforeRunIds);
    const targetSignature = plan.orderedRunIds
      .map((runId) => `${runId}:${stopBeforeRunIds.has(runId) ? "1" : "0"}`)
      .join("\0");
    const optimisticNext = {
      targetSignature,
      orderedRunIds: plan.orderedRunIds,
      stopBeforeRunIds,
    };
    setOptimisticQueue(optimisticNext);

    dragMutationInFlightRef.current = true;
    void (async () => {
      let failed = false;
      for (const change of plan.stopChanges) {
        const result = await hold({
          environmentId: props.environmentId,
          input: {
            threadId: props.threadId,
            runId: change.runId,
            reason: "stop_before",
            held: change.held,
          },
        });
        if (result?._tag === "Failure") {
          failed = true;
          if (!isAtomCommandInterrupted(result)) {
            toastManager.add({
              type: "error",
              title: change.held ? gt`Could not stop queue here` : gt`Could not cancel queue stop`,
              description: thrownErrorMessage(squashAtomCommandFailure(result), messages),
            });
          }
        }
      }
      dragMutationInFlightRef.current = false;
      if (failed) {
        setOptimisticQueue((current) => (current === optimisticNext ? null : current));
      }
    })();
  };

  return (
    <section
      aria-label={gt`${plural(
        { count: items.length },
        {
          one: part`${{ count: items.length }} queued message`,
          other: part`${{ count: items.length }} queued messages`,
        },
      )}`}
      data-thread-queue="true"
      // Anchors the sr-only live region; unanchored, it escapes the timeline scroller and makes the chat column scroll.
      className="relative mx-auto flex w-full max-w-(--chat-content-max-width) flex-col gap-2 pt-8 pb-4"
    >
      <span className="sr-only" aria-live="polite">
        {gt`${plural(
          { count: items.length },
          {
            one: part`${{ count: items.length }} queued`,
            other: part`${{ count: items.length }} queued`,
          },
        )}`}
      </span>
      <DndContext
        sensors={sensors}
        collisionDetection={closestCenter}
        modifiers={[restrictToVerticalAxis]}
        onDragStart={() => setIsDraggingAny(true)}
        onDragEnd={(event) => {
          setIsDraggingAny(false);
          handleDragEnd(event);
        }}
        onDragCancel={() => setIsDraggingAny(false)}
      >
        <SortableContext items={sortableIds} strategy={verticalListSortingStrategy}>
          <ol className="flex flex-col items-end gap-0.5" id={queueListId}>
            {queueEntries.map((entry) => {
              if (entry.kind === "stop") {
                return (
                  <SortableQueueStopDivider
                    key={entry.id}
                    id={entry.id}
                    stoppedAtDivider={entry.stoppedAtDivider}
                    canReorder={canReorder && !entry.stoppedAtDivider}
                    disabled={busyRunId !== null}
                    isDragActive={isDraggingAny}
                    canResume={props.canResume}
                    isResuming={props.isResuming}
                    onResume={props.onResume}
                    onCancel={() => {
                      void setStopBeforeQueuedRun(entry.beforeRunId, false);
                    }}
                  />
                );
              }
              const item = entry.item;
              const position = items.indexOf(item);
              const previewText = isAttachmentOnlyBootstrapPrompt(item.text)
                ? ""
                : trimMessageText(
                    composerFileLinksToPlainText(
                      replaceComposerContextReferences(item.text, (reference) => reference.label),
                    ),
                  );
              const isEditing = item.runId !== null && item.runId === props.editingRunId;
              // The server decides on the agent's text, and a goal command can stop the turn.
              const sentText = {
                text: item.message?.text ?? item.text,
                attachments: item.attachments,
              };
              const movesCommandFirst =
                isSlashCommand(sentText) && parseGoalCommand(sentText) === null;
              const nextItem = items[position + 1];
              const canMergeWithNext =
                nextItem !== undefined &&
                item.runId !== null &&
                nextItem.runId !== null &&
                item.editable &&
                nextItem.editable;
              const sendNowControl =
                canSendRun(item.startsOwnTurn, item.stopBlocksPromotion) && !isEditing ? (
                  <SharedTooltipTrigger
                    render={<span className="flex shrink-0" />}
                    label={
                      item.serverIndex === 0 && steerShortcutLabel
                        ? workflow?.canSendNow
                          ? gt`Start a turn with this message (${{ shortcut: steerShortcutLabel }})`
                          : workflow?.promoteSkipsCompaction
                            ? gt`Skip compaction and send this message (${{ shortcut: steerShortcutLabel }})`
                            : movesCommandFirst
                              ? gt`Move this command to the front of the queue (${{ shortcut: steerShortcutLabel }})`
                              : gt`Send into the current turn (${{ shortcut: steerShortcutLabel }})`
                        : workflow?.canSendNow
                          ? gt`Start a turn with this message`
                          : workflow?.promoteSkipsCompaction
                            ? gt`Skip compaction and send this message`
                            : movesCommandFirst
                              ? gt`Move this command to the front of the queue`
                              : gt`Send into the current turn`
                    }
                  >
                    <Button
                      size="xs"
                      variant="ghost-muted"
                      disabled={item.runId === null || busyRunId !== null}
                      onClick={() => {
                        if (item.runId !== null) {
                          void sendQueuedMessage(item.runId);
                        }
                      }}
                    >
                      <ArrowUpIcon />
                      <T>Send now</T>
                      {item.serverIndex === 0 && steerShortcutKeyParts ? (
                        <span aria-hidden className="inline-flex pointer-coarse:hidden">
                          <KbdGroup>
                            {steerShortcutKeyParts.map((part, index) => (
                              <Kbd key={index === steerShortcutKeyParts.length - 1 ? "key" : part}>
                                {part === "Enter" ? "\u21b5" : part}
                              </Kbd>
                            ))}
                          </KbdGroup>
                        </span>
                      ) : null}
                    </Button>
                  </SharedTooltipTrigger>
                ) : null;
              const canEdit =
                !isEditing &&
                item.runId !== null &&
                item.messageId !== null &&
                item.editable &&
                busyRunId === null &&
                props.editBlockedReason === null;
              const editQueuedMessage = canEdit
                ? () => {
                    if (item.runId === null || item.messageId === null) return;
                    props.onEditQueuedRun({
                      runId: item.runId,
                      messageId: item.messageId,
                      text: item.text,
                      attachments: item.attachments,
                      ...(item.modelSelection === undefined
                        ? {}
                        : { modelSelection: item.modelSelection }),
                    });
                  }
                : null;
              const removeControl =
                item.runId === null ? null : (
                  <SharedTooltipTrigger
                    render={
                      <Button
                        size="icon-xs"
                        variant="ghost-muted"
                        aria-label={gt`Remove queued message`}
                        disabled={busyRunId !== null}
                        onClick={() => {
                          if (item.runId !== null) void remove(item.runId);
                        }}
                      />
                    }
                    label={
                      <>
                        <T>Remove from queue</T>
                      </>
                    }
                  >
                    <XIcon />
                  </SharedTooltipTrigger>
                );
              const mergeControl = canMergeWithNext ? (
                <SharedTooltipTrigger
                  render={<span className="flex shrink-0" />}
                  label={
                    <>
                      <T>Merge with next queued message</T>
                    </>
                  }
                >
                  <Button
                    size="xs"
                    variant="ghost-muted"
                    disabled={
                      busyRunId !== null ||
                      props.editingRunId === item.runId ||
                      props.editingRunId === nextItem.runId
                    }
                    onClick={() => {
                      if (item.runId !== null && nextItem.runId !== null) {
                        void mergeQueuedMessages(item.runId, nextItem.runId);
                      }
                    }}
                  >
                    <MergeQueuedMessagesIcon />
                    <T>Merge</T>
                  </Button>
                </SharedTooltipTrigger>
              ) : null;
              const moveControls =
                props.canOperateThread &&
                item.serverIndex !== null &&
                queued.length > 1 &&
                !isEditing ? (
                  <span className="flex flex-col">
                    {queuedRunMoves(queued, item.serverIndex, messages).map(
                      ({ id, title, beforeRunId }) => (
                        <SharedTooltipTrigger
                          key={id}
                          render={
                            <Button
                              size="icon-xs"
                              variant="ghost-muted"
                              aria-label={title}
                              disabled={busyRunId !== null || beforeRunId === undefined}
                              onClick={() => {
                                if (item.runId === null || beforeRunId === undefined) return;
                                void move(item.runId, beforeRunId);
                              }}
                            />
                          }
                          label={title}
                        >
                          {id === "moveUp" ? <ChevronUpIcon /> : <ChevronDownIcon />}
                        </SharedTooltipTrigger>
                      ),
                    )}
                  </span>
                ) : null;
              const canStopHere = item.runId !== null && !item.stopsBefore;
              const stopHereControl = canStopHere ? (
                <SharedTooltipTrigger
                  render={<span className="flex shrink-0" />}
                  label={
                    <>
                      <T>Stop the queue before this message</T>
                    </>
                  }
                >
                  <Button
                    size="xs"
                    variant="ghost-muted"
                    disabled={busyRunId !== null}
                    onClick={() => {
                      if (item.runId !== null) {
                        void setStopBeforeQueuedRun(item.runId, true);
                      }
                    }}
                  >
                    <CircleStopIcon className="text-destructive" />
                    <T>Stop here</T>
                  </Button>
                </SharedTooltipTrigger>
              ) : null;
              return (
                <SortableQueuedMessageItem
                  key={entry.id}
                  id={entry.id}
                  position={position}
                  total={items.length}
                  isEditing={isEditing}
                  isDragActive={isDraggingAny}
                  reserveStopHereRow={canReorder}
                  stopHereControl={isEditing ? null : stopHereControl}
                >
                  {isEditing &&
                  item.runId !== null &&
                  props.inlineEditor &&
                  props.inlineEditor.editDraftTarget !== null ? (
                    <QueuedRunInlineComposer
                      key={item.runId}
                      environmentId={props.environmentId}
                      runId={item.runId}
                      draftTarget={props.inlineEditor.editDraftTarget}
                      isPausedOnEditing={
                        item.serverIndex === 0 &&
                        activeRun === null &&
                        props.inlineEditor.phase !== "running"
                      }
                      editorContext={props.inlineEditor}
                    />
                  ) : (
                    <QueuedMessage
                      environmentId={props.environmentId}
                      providers={providers}
                      selectionDiff={item.selectionDiff}
                      message={item.message}
                      previewText={previewText}
                      thumbnails={item.thumbnails}
                      isEditing={isEditing}
                      timestampFormat={props.timestampFormat}
                      onOpenThread={props.onOpenThread}
                      onEdit={editQueuedMessage}
                      onImageExpand={props.onImageExpand}
                      editLabel={
                        props.editBlockedReason ??
                        (item.serverIndex === queued.length - 1 && props.editShortcutLabel
                          ? gt`Edit queued message (${{ shortcut: props.editShortcutLabel }})`
                          : gt`Edit queued message`)
                      }
                      leadingControl={sendNowControl}
                      moveControls={moveControls}
                      footerLeading={mergeControl}
                      removeControl={removeControl}
                    >
                      {item.pending ? (
                        <span className="flex items-center gap-1 px-1">
                          <Clock3Icon aria-hidden className="size-3" />
                          <T>Saving</T>
                        </span>
                      ) : null}
                    </QueuedMessage>
                  )}
                </SortableQueuedMessageItem>
              );
            })}
          </ol>
        </SortableContext>
      </DndContext>
    </section>
  );
}

function MetaDot() {
  return (
    <span aria-hidden className="px-1.5 text-muted-foreground/40">
      ·
    </span>
  );
}

function QueueDragGrip() {
  return (
    <span aria-hidden className="flex flex-col items-center gap-px">
      {Array.from({ length: 5 }, (_, row) => (
        <span key={row} className="flex gap-0.5">
          <span className="size-0.5 rounded-full bg-current" />
          <span className="size-0.5 rounded-full bg-current" />
        </span>
      ))}
    </span>
  );
}

function MergeQueuedMessagesIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="size-3.5"
    >
      <path d="M12 2v8" />
      <path d="m8 6 4 4 4-4" />
      <path d="M12 22v-8" />
      <path d="m8 18 4-4 4 4" />
    </svg>
  );
}

function SortableQueueStopDivider(props: {
  readonly id: string;
  readonly stoppedAtDivider: boolean;
  readonly canReorder: boolean;
  readonly disabled: boolean;
  readonly isDragActive: boolean;
  readonly canResume?: boolean | undefined;
  readonly isResuming?: boolean | undefined;
  readonly onResume?: (() => void) | undefined;
  readonly onCancel: () => void;
}) {
  const gt = useGT();
  const sortableDisabled = !props.canReorder || props.disabled || props.stoppedAtDivider;
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: props.id,
    disabled: sortableDisabled,
    animateLayoutChanges: () => false,
  });

  if (props.stoppedAtDivider) {
    return (
      <li
        ref={setNodeRef}
        role="presentation"
        className="w-full pb-2.5"
        data-slot="queue-stop-divider"
      >
        <TimelineSystemDivider
          label={gt`Queue interrupted`}
          detail={gt`Stopped by user`}
          icon={CircleStopIcon}
          iconClassName="text-destructive"
        />
        {props.canResume && props.onResume ? (
          <div className="mt-2 flex justify-end">
            <button
              type="button"
              data-slot="queue-resume-button"
              className="inline-flex h-8 shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-full bg-info/90 px-3 font-medium text-sm text-white shadow-xs shadow-info/24 inset-shadow-control-highlight transition-colors duration-150 hover:bg-info active:inset-shadow-control-pressed active:shadow-none disabled:pointer-events-none disabled:opacity-64 disabled:shadow-none [&_svg]:pointer-events-none"
              disabled={props.isResuming || props.disabled}
              onClick={props.onResume}
            >
              <PlayIcon aria-hidden="true" className="size-3.5 fill-current" />
              <T>Resume</T>
            </button>
          </div>
        ) : null}
      </li>
    );
  }

  return (
    <li
      ref={setNodeRef}
      style={{
        transform: CSS.Translate.toString(transform),
        transition: isDragging || !props.isDragActive ? undefined : transition,
      }}
      data-slot="queue-stop-divider"
      className={cn(
        "group/stop-divider relative w-full pb-2.5",
        !sortableDisabled && "touch-none cursor-grab active:cursor-grabbing",
        isDragging && "z-10 opacity-90",
      )}
      {...(sortableDisabled ? {} : listeners)}
    >
      {/* Shift visually up by 8px without changing li box height or margin, so the line sits midway between bubbles and dnd-kit drop geometry stays exact. */}
      <div className="relative group-not-first/stop-divider:-translate-y-2">
        <TimelineSystemDivider
          label={gt`Stops here`}
          icon={CircleStopIcon}
          iconClassName="text-destructive"
          detail={
            <InlineButton
              tone="muted"
              disabled={props.disabled}
              onPointerDown={(event) => event.stopPropagation()}
              onClick={props.onCancel}
            >
              <T>Cancel</T>
            </InlineButton>
          }
        />
        {!sortableDisabled ? (
          <div className="absolute start-full top-1/2 ms-1.5 -translate-y-1/2">
            <SharedTooltipTrigger
              render={<span className="flex size-6 cursor-grab active:cursor-grabbing" />}
              label={
                <>
                  <T>Drag to reorder</T>
                </>
              }
            >
              <button
                type="button"
                aria-label={gt`Reorder queue stop`}
                className="flex size-6 cursor-grab touch-none items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground active:cursor-grabbing"
                {...attributes}
                {...listeners}
              >
                <QueueDragGrip />
              </button>
            </SharedTooltipTrigger>
          </div>
        ) : null}
      </div>
    </li>
  );
}

function SortableQueuedMessageItem(props: {
  readonly id: string;
  readonly position: number;
  readonly total: number;
  readonly isEditing: boolean;
  readonly isDragActive: boolean;
  /** Sits above the message; stopping here puts the queue divider before it. */
  readonly stopHereControl: ReactNode;
  /** Every item keeps the row's height, so a drag release never swaps item heights between slots. */
  readonly reserveStopHereRow: boolean;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  // Messages move with Move up and Move down; they stay sortable only as drop slots for a queue stop.
  const { setNodeRef, transform, transition, isDragging } = useSortable({
    id: props.id,
    disabled: true,
    animateLayoutChanges: () => false,
  });

  return (
    <li
      ref={setNodeRef}
      style={{
        transform: CSS.Translate.toString(transform),
        transition: isDragging || !props.isDragActive ? undefined : transition,
      }}
      aria-label={gt`Queued message ${{ position: props.position + 1 }} of ${{ total: props.total }}, not sent`}
      aria-posinset={props.position + 1}
      aria-setsize={props.total}
      aria-current={props.isEditing ? "true" : undefined}
      className={cn(
        "relative flex w-full flex-col items-end",
        !props.isDragActive && "group/queued hover:z-10 focus-within:z-10",
        isDragging && "z-20 opacity-90",
      )}
    >
      {props.stopHereControl ? (
        // Overlays the previous item's footer on pointer-fine hover; coarse pointers keep it in flow since both rows stay visible.
        <div
          data-slot="queued-message-stop-here"
          className="pointer-events-none absolute inset-x-0 bottom-full flex h-6.5 items-center justify-end pb-0.5 opacity-0 transition-opacity duration-150 focus-within:pointer-events-auto focus-within:opacity-100 group-hover/queued:pointer-events-auto group-hover/queued:opacity-100 pointer-coarse:static pointer-coarse:mb-0.5 pointer-coarse:h-6 pointer-coarse:w-full pointer-coarse:pb-0 pointer-coarse:pointer-events-auto pointer-coarse:opacity-100 motion-reduce:transition-none"
        >
          {props.stopHereControl}
        </div>
      ) : props.reserveStopHereRow ? (
        <div
          aria-hidden
          data-slot="queued-message-stop-here"
          className="mb-0.5 hidden h-6 w-full pointer-coarse:block"
        />
      ) : null}
      {props.children}
    </li>
  );
}

type QueuedRunMessage = NonNullable<ThreadQueueProjection["messages"][number]>;

function QueuedMessageText({
  text,
  children,
}: {
  readonly text: string;
  readonly children?: ReactNode;
}) {
  const parts: ReactNode[] = [];
  let cursor = 0;
  for (const { citation, start, end } of collectAssistantCitations(text)) {
    parts.push(
      text.slice(cursor, start),
      <AssistantCitationChip key={start} citation={citation} />,
    );
    cursor = end;
  }
  parts.push(text.slice(cursor));
  const prose = parts.filter((part) => typeof part === "string").join(" ");
  return (
    <p className="whitespace-pre-wrap wrap-anywhere" dir={markdownProseDirection(prose)}>
      {parts}
      {children}
    </p>
  );
}

/** A queued turn wears its sent form's attribution; only the dashed edge and controls differ. */
function QueuedMessage(props: {
  readonly environmentId: EnvironmentId;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly selectionDiff: QueuedRunSelectionDiff | null;
  readonly message: QueuedRunMessage | undefined;
  readonly previewText: string;
  readonly thumbnails: ReadonlyArray<ChatImageAttachment>;
  readonly isEditing: boolean;
  readonly timestampFormat: TimestampFormat;
  readonly onOpenThread: (threadId: ThreadId, environmentId?: EnvironmentId) => void;
  readonly onEdit: (() => void) | null;
  readonly editLabel: string;
  readonly leadingControl?: ReactNode;
  readonly moveControls?: ReactNode;
  readonly footerLeading?: ReactNode;
  readonly removeControl?: ReactNode;
  readonly children: ReactNode;
  readonly onImageExpand: (preview: ExpandedImagePreview) => void;
}) {
  const gt = useGT();
  const presentation = props.message ? resolveUserMessagePresentation(props.message) : null;
  const attribution = presentation?.attribution ?? null;
  const scheduledTaskId = presentation?.scheduledTaskId;
  const senderThreadId = props.message?.senderThreadId;
  // A linked environment's agent sent it from a thread there.
  const senderRef =
    props.message?.linkedSender ??
    (senderThreadId === undefined ? null : scopeThreadRef(props.environmentId, senderThreadId));
  const [expanded, setExpanded] = useState(false);
  const taskTitle = useScheduledTaskTitle(props.environmentId, scheduledTaskId);
  const senderShell = useQuietThreadShell(attribution === "agent" ? senderRef : null);
  const linkedSenderEnvironment = useEnvironment(
    props.message?.linkedSender?.environmentId ?? null,
  );
  const senderTitle = senderShell?.title.trim() || props.message?.linkedSender?.title.trim();
  const summaryText =
    attribution === "automation" || attribution === "agent"
      ? assistantCitationsToPlainText(props.previewText).trim()
      : "";
  const fold =
    attribution === "automation"
      ? {
          icon: CalendarClockIcon,
          label: gt`Automation`,
          fitLabel: true,
          summary: taskTitle ?? summaryText.split(/\r?\n/, 1)[0] ?? "",
        }
      : attribution === "agent"
        ? {
            icon: MessagesSquareIcon,
            label:
              senderTitle ||
              gt({ context: "fallback name of the agent that sent a message" })`Agent`,
            fitLabel: !senderTitle,
            summary: summaryText.split(/\r?\n/).find((line) => line.trim()) ?? "",
          }
        : null;
  const bodyVisible = fold === null || expanded;
  const promptLink = promptLinkFor(props.previewText);
  const bubbleIsButton = props.onEdit !== null && fold === null;
  const hasPersistentFooter = Children.toArray(props.children).length > 0;

  return (
    <>
      {attribution === "t3code" ? (
        <p className="me-1 text-2xs text-muted-foreground/70">
          <T>Sent by T3 Code</T>
        </p>
      ) : null}
      {presentation?.guestName === undefined ? null : (
        <GuestMessageName name={presentation.guestName} />
      )}
      <div className="flex w-full flex-col items-end">
        <div
          className={cn(
            "relative flex w-full items-center justify-end gap-1.5",
            fold !== null && expanded && "w-full",
          )}
        >
          {props.leadingControl}
          {/* Dashed and unfilled: a turn that has not been sent yet. */}
          <div
            role={bubbleIsButton ? "button" : undefined}
            tabIndex={bubbleIsButton ? 0 : undefined}
            aria-label={bubbleIsButton ? gt`Edit queued message` : undefined}
            onClick={(event) => {
              if (!props.onEdit) return;
              const target = event.target;
              if (target instanceof Element && target.closest("button, a")) return;
              props.onEdit();
            }}
            onKeyDown={(event) => {
              if (!bubbleIsButton || event.target !== event.currentTarget) return;
              if (event.key !== "Enter" && event.key !== " ") return;
              event.preventDefault();
              props.onEdit?.();
            }}
            className={cn(
              "flex min-w-0 max-w-[80%] flex-col rounded-2xl border border-dashed text-start text-sm",
              props.onEdit && "cursor-pointer",
              props.isEditing
                ? "border-primary/60 text-foreground"
                : attribution === "guest"
                  ? "border-guest/50 text-muted-foreground"
                  : "border-muted-foreground/40 text-muted-foreground",
              fold === null && "px-3 py-2",
              fold !== null && expanded && "w-full",
            )}
          >
            {props.selectionDiff !== null ? (
              <div className={cn("self-start", fold !== null ? "px-3 pt-2" : "mb-1.5")}>
                <QueuedSelectionDiffBadge
                  environmentId={props.environmentId}
                  providers={props.providers}
                  diff={props.selectionDiff}
                />
              </div>
            ) : null}
            {fold ? (
              <FoldedMessageHeader
                icon={fold.icon}
                label={fold.label}
                fitLabel={fold.fitLabel}
                summary={fold.summary}
                expanded={expanded}
                onToggle={() => setExpanded((value) => !value)}
              />
            ) : null}
            {bodyVisible ? (
              <div
                className={cn(
                  "flex flex-col gap-2",
                  fold !== null && "max-h-96 overflow-auto px-3 pb-2",
                )}
              >
                {/* In full, like a sent turn: a queued message is read before it is sent. */}
                {props.previewText || props.onEdit ? (
                  <QueuedMessageText text={props.previewText}>
                    {props.onEdit ? (
                      <SharedTooltipTrigger
                        render={
                          <span className="ms-3 inline-block translate-y-px align-baseline leading-none text-muted-foreground" />
                        }
                        label={props.editLabel}
                      >
                        <PencilIcon
                          aria-hidden
                          className="block size-3.5"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth={1.75}
                        />
                      </SharedTooltipTrigger>
                    ) : null}
                  </QueuedMessageText>
                ) : null}
                {props.thumbnails.length > 0 ? (
                  <span className="flex flex-wrap items-center gap-1">
                    {props.thumbnails.map((thumbnail) => (
                      <button
                        key={thumbnail.id}
                        type="button"
                        aria-label={gt`Preview ${{ name: thumbnail.name }}`}
                        disabled={!thumbnail.previewUrl}
                        className="size-8 overflow-hidden rounded-md border border-border/70 bg-background enabled:cursor-zoom-in"
                        onPointerDown={(event) => event.preventDefault()}
                        onClick={() => {
                          const preview = buildExpandedImagePreview(props.thumbnails, thumbnail.id);
                          if (preview) props.onImageExpand(preview);
                        }}
                      >
                        {thumbnail.previewUrl ? (
                          <img
                            src={thumbnail.previewUrl}
                            alt={thumbnail.name}
                            className="size-full object-cover"
                          />
                        ) : (
                          <span
                            aria-label={thumbnail.name}
                            className="block size-full bg-muted/60"
                          />
                        )}
                      </button>
                    ))}
                  </span>
                ) : null}
              </div>
            ) : null}
          </div>
          {props.moveControls ? (
            <div className="absolute start-full top-1/2 ms-1.5 -translate-y-1/2 opacity-0 transition-opacity duration-150 pointer-coarse:opacity-100 focus-within:opacity-100 group-hover/queued:opacity-100 motion-reduce:transition-none">
              {props.moveControls}
            </div>
          ) : null}
        </div>
        {props.footerLeading ||
        props.message ||
        props.previewText ||
        props.removeControl ||
        hasPersistentFooter ? (
          // Reserve the footer slot so hovering a row never shifts adjacent items or triggers timeline footer-grow jumps.
          <div
            data-slot="queued-message-footer"
            className={cn(
              "mt-0.5 flex h-6 w-full items-center justify-end gap-1.5 text-xs text-muted-foreground transition-opacity duration-150 motion-reduce:transition-none",
              hasPersistentFooter
                ? "opacity-100"
                : "pointer-events-none opacity-0 pointer-coarse:pointer-events-auto pointer-coarse:opacity-100 focus-within:pointer-events-auto focus-within:opacity-100 group-hover/queued:pointer-events-auto group-hover/queued:opacity-100",
            )}
          >
            <div className="flex min-w-0 items-center justify-end">
              {props.footerLeading || props.message || props.previewText || props.removeControl ? (
                <span
                  className={cn(
                    "flex items-center",
                    hasPersistentFooter &&
                      "pointer-events-none opacity-0 transition-opacity duration-150 pointer-coarse:pointer-events-auto pointer-coarse:opacity-100 focus-within:pointer-events-auto focus-within:opacity-100 group-hover/queued:pointer-events-auto group-hover/queued:opacity-100",
                  )}
                >
                  <span className="flex items-center gap-1">
                    {attribution === "agent" &&
                    senderRef &&
                    // Only an environment this client is connected to can open the sender's thread there.
                    (props.message?.linkedSender === undefined ||
                      linkedSenderEnvironment !== null) ? (
                      <InlineButton
                        tone="muted"
                        onClick={() =>
                          props.onOpenThread(senderRef.threadId, senderRef.environmentId)
                        }
                      >
                        <T>Open thread</T>
                      </InlineButton>
                    ) : null}
                    {scheduledTaskId ? (
                      <InlineButton
                        tone="muted"
                        render={
                          <Link
                            to="/settings/scheduled-tasks"
                            search={{
                              environmentId: props.environmentId,
                              taskId: scheduledTaskId,
                            }}
                          />
                        }
                      >
                        <T>Open automation</T>
                      </InlineButton>
                    ) : null}
                    {props.message ? (
                      <TimelineRowTimestamp
                        createdAt={DateTime.formatIso(props.message.createdAt)}
                        timestampFormat={props.timestampFormat}
                        alwaysVisible
                      />
                    ) : null}
                    {props.previewText ? (
                      <MessageCopyButton text={props.previewText} variant="ghost" />
                    ) : null}
                    {promptLink !== null ? (
                      <MessageCopyButton
                        text={promptLink}
                        label={gt`Copy prompt link`}
                        icon={LinkIcon}
                        variant="ghost"
                      />
                    ) : null}
                  </span>
                  {props.footerLeading ? (
                    <>
                      <MetaDot />
                      {props.footerLeading}
                    </>
                  ) : null}
                  {props.removeControl ? (
                    <>
                      <MetaDot />
                      {props.removeControl}
                    </>
                  ) : null}
                </span>
              ) : null}
              {props.children}
            </div>
          </div>
        ) : null}
      </div>
    </>
  );
}

function QueuedSelectionDiffBadge(props: {
  readonly environmentId: EnvironmentId;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly diff: QueuedRunSelectionDiff;
}) {
  const settings = useAtomValue(serverEnvironment.settingsValueAtom(props.environmentId));
  const derived = deriveProviderInstanceEntries(props.providers);
  const entries = settings ? applyProviderInstanceSettings(derived, settings, null) : derived;
  const target = resolveSelectionDisplay(props.diff.to, entries);
  const textParts = [
    props.diff.modelChanged ? target.modelLabel : null,
    props.diff.effortLabel,
    props.diff.speedLabel,
  ].filter((part): part is string => part !== null && part.length > 0);
  const badgeText = textParts.join(" · ");
  const hasSelectionBadge = props.diff.providerChanged || badgeText.length > 0;
  const fullTooltip = [
    target.providerLabel,
    target.modelLabel,
    props.diff.effortLabel,
    props.diff.speedLabel,
  ]
    .filter((part): part is string => Boolean(part))
    .join(" · ");
  const driverKind = target.entry?.driverKind ?? ProviderDriverKind.make(props.diff.to.instanceId);

  return (
    <div data-slot="queued-selection-diff" className="flex max-w-full flex-wrap items-center gap-1">
      {hasSelectionBadge ? (
        <SharedTooltipTrigger
          render={
            <span
              data-slot="queued-model-badge"
              aria-label={fullTooltip}
              className={cn(
                "inline-flex min-w-0 max-w-full items-center gap-1 rounded-full border border-border/70 bg-muted/50 py-0.5 text-2xs font-medium leading-none text-foreground/80",
                badgeText ? "px-1.5" : "px-1",
              )}
            />
          }
          label={fullTooltip}
        >
          {props.diff.providerChanged ? (
            <ProviderInstanceIcon
              driverKind={driverKind}
              displayName={target.providerLabel}
              accentColor={target.entry?.accentColor}
              acpRegistryAgentId={target.entry?.acpRegistryAgentId}
              acpRegistryIconUrl={target.entry?.acpRegistryIconUrl}
              showBadge={target.showInstanceBadge}
              size="compact"
              iconClassName="size-3"
              indicatorBackground="var(--muted)"
            />
          ) : null}
          {badgeText ? <span className="truncate">{badgeText}</span> : null}
        </SharedTooltipTrigger>
      ) : null}
      {props.diff.contextImplication !== null ? (
        <ContextImplicationInfo
          implication={props.diff.contextImplication}
          entries={entries}
          align="start"
          size="badge"
        />
      ) : null}
    </div>
  );
}
