import { RegistryContext } from "@effect/atom-react";
import type { EnvironmentThreadState } from "@t3tools/client-runtime/state/threads";
import {
  CommandId,
  EnvironmentId,
  MessageId,
  OrchestrationV2DispatchCommandError,
  ThreadId,
} from "@t3tools/contracts";
import { serializeAssistantCitation } from "@t3tools/shared/assistantCitations";
import {
  formatComposerContextReference,
  toComposerContextId,
} from "@t3tools/shared/composerContextReferences";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import { AsyncResult, type Atom, AtomRegistry } from "effect/reactivity";
import { Profiler, useState, type ComponentProps } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

const state = vi.hoisted(() => ({
  threadState: null as unknown as Atom.Writable<AsyncResult.AsyncResult<EnvironmentThreadState>>,
  providers: null as unknown as Atom.Writable<ReadonlyArray<unknown>>,
  settings: null as unknown as Atom.Writable<unknown>,
  workflow: null as unknown,
  commandResult: undefined as unknown,
  commands: vi.fn<(value: unknown) => Promise<unknown>>(async () => undefined),
  commandCalls: 0,
}));

vi.mock(import("@t3tools/client-runtime/state/thread-workflows"), async (importOriginal) => ({
  ...(await importOriginal()),
  deriveThreadQueueWorkflowState: (() => state.workflow) as never,
}));

vi.mock(import("../../state/entities"), async (importOriginal) => ({
  ...(await importOriginal()),
  // The linked environment is connected, but its thread is not in the loaded shell.
  useQuietThreadShell: ((target: { readonly environmentId: string } | null) =>
    target === null || target.environmentId === "environment:linked"
      ? null
      : { title: "Release lead" }) as never,
}));

vi.mock(import("../../state/environments"), async (importOriginal) => ({
  ...(await importOriginal()),
  useEnvironment: ((environmentId: string | null) =>
    environmentId === "environment:linked" ? { environmentId } : null) as never,
}));

vi.mock(import("../../state/query"), async (importOriginal) => ({
  ...(await importOriginal()),
  useEnvironmentQuery: ((atom: unknown) => ({
    data: atom === null ? undefined : { tasks: [{ id: "task:webhook", title: "PR dispatcher" }] },
  })) as never,
}));

vi.mock(import("../../state/server"), async (importOriginal) => {
  const actual = await importOriginal();
  const { Atom } = await import("effect/reactivity");
  state.providers = Atom.make<ReadonlyArray<unknown>>([]).pipe(Atom.keepAlive);
  state.settings = Atom.make<unknown>(null).pipe(Atom.keepAlive);
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      providersValueAtom: () => state.providers,
      settingsValueAtom: () => state.settings,
    } as never,
  };
});

// The thread detail atoms are real, fed by one state atom the test writes.
vi.mock(import("../../state/threads"), async (importOriginal) => {
  const { createEnvironmentThreadDetailAtoms, EMPTY_ENVIRONMENT_THREAD_STATE } =
    await import("@t3tools/client-runtime/state/threads");
  const { AsyncResult, Atom } = await import("effect/reactivity");
  const Option = await import("effect/Option");
  const { makeThreadProjectionFixture } = await import("../../test-fixtures");
  state.threadState = Atom.make<AsyncResult.AsyncResult<EnvironmentThreadState>>(
    AsyncResult.success({
      ...EMPTY_ENVIRONMENT_THREAD_STATE,
      data: Option.some(makeThreadProjectionFixture()),
    }),
  ).pipe(Atom.keepAlive);
  return {
    ...(await importOriginal()),
    environmentThreadDetails: createEnvironmentThreadDetailAtoms(() => state.threadState),
  };
});

vi.mock(import("../../state/use-atom-command"), async (importOriginal) => ({
  ...(await importOriginal()),
  useAtomCommand: (() => async (value: unknown) => {
    state.commandCalls += 1;
    const result = await state.commands(value);
    return state.commandResult !== undefined ? state.commandResult : result;
  }) as never,
}));

vi.mock(import("../../state/session"), async (importOriginal) => ({
  ...(await importOriginal()),
  readEnvironmentScope: (() => true) as never,
}));

vi.mock(import("../../assets/assetUrls"), async (importOriginal) => ({
  ...(await importOriginal()),
  useAssetUrls: ((_environmentId: never, resources: ReadonlyArray<{ attachmentId: string }>) =>
    resources.map((resource) => `https://assets.test/${resource.attachmentId}`)) as never,
}));

import "~/index.css";
import { EMPTY_ENVIRONMENT_THREAD_STATE } from "@t3tools/client-runtime/state/threads";

import { act, render as renderUi } from "../../../test/render";
import { makeStreamingTimelineFixture, makeThreadProjectionFixture } from "../../test-fixtures";
import { ToastProvider } from "../ui/toast";
import { QueuedRunsControl, type QueuedRunsControlHandle } from "./QueuedRunsControl";
import { ExpandedImageDialog } from "./ExpandedImageDialog";
import type { ExpandedImagePreview } from "./ExpandedImagePreview";

function setup() {
  state.workflow = null;
  state.commands.mockReset();
  state.commands.mockImplementation(async () => state.commandResult);
  state.commandResult = undefined;
  state.commandCalls = 0;
}

const baseProps = {
  environmentId: "environment:test" as never,
  optimisticMessages: [],
  threadId: "thread:test" as never,
  editingRunId: null,
  editBlockedReason: null,
  onEditQueuedRun: () => undefined,
  timestampFormat: "locale",
  onOpenThread: () => undefined,
  onImageExpand: () => undefined,
} satisfies ComponentProps<typeof QueuedRunsControl>;

async function renderQueue(props: Partial<ComponentProps<typeof QueuedRunsControl>> = {}) {
  return renderUi(<QueuedRunsControl {...baseProps} {...props} />);
}

it("lays out mixed Hebrew and English queued text from right to left", async () => {
  setup();
  const text = "PR נפתח עם תיקון חשוב.";
  state.workflow = {
    activeRun: null,
    queuedRuns: [
      { run: { id: "run:queued", userMessageId: "message:queued" }, text, attachments: [] },
    ],
  };

  await using _screen = await renderQueue();

  const preview = page.getByText(text, { exact: true }).element();
  const textNode = preview.firstChild!;
  const range = document.createRange();
  range.setStart(textNode, 0);
  range.setEnd(textNode, 2);
  const openingWord = range.getBoundingClientRect();
  range.setStart(textNode, text.length - 1);
  range.setEnd(textNode, text.length);
  expect(range.getBoundingClientRect().right).toBeLessThan(openingWord.left);
});

it.each([false, true])(
  "opens queued images in the existing gallery, pending=%s",
  async (pending) => {
    setup();
    const attachments = ["first.png", "second.png"].map((name) => ({
      type: "image" as const,
      id: name,
      name,
      mimeType: "image/png",
      sizeBytes: 128,
    }));
    state.workflow = {
      activeRun: null,
      queuedRuns: pending
        ? []
        : [
            {
              run: { id: "run:queued", userMessageId: "message:queued" },
              text: "Later",
              attachments,
            },
          ],
    };
    function QueueWithGallery() {
      const [preview, setPreview] = useState<ExpandedImagePreview | null>(null);
      return (
        <>
          <QueuedRunsControl
            {...baseProps}
            optimisticMessages={
              pending
                ? [
                    {
                      id: MessageId.make("message:pending"),
                      inputIntent: "queued_turn",
                      text: "Later",
                      attachments: attachments.map((attachment) => ({
                        ...attachment,
                        previewUrl: `https://assets.test/${attachment.id}`,
                      })),
                    },
                  ]
                : []
            }
            onImageExpand={setPreview}
          />
          {preview ? (
            <ExpandedImageDialog preview={preview} onClose={() => setPreview(null)} />
          ) : null}
        </>
      );
    }
    await using _screen = await renderUi(<QueueWithGallery />);

    await page.getByRole("button", { name: "Preview second.png", exact: true }).click();
    await expect.element(page.getByRole("dialog")).toBeVisible();
    await expect.element(page.getByText("second.png (2/2)", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Previous media", exact: true }).click();
    await expect.element(page.getByText("first.png (1/2)", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Close image preview", exact: true }).click();
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
    await expect.element(page.getByText("Later", { exact: true })).toBeVisible();
  },
);

it("links queued assistant quotes to their source and preserves the citation when editing", async () => {
  setup();
  const quotedText = "Cache the parsed config per worktree.";
  const citation = {
    version: 1,
    environmentId: EnvironmentId.make("environment:linked"),
    threadId: ThreadId.make("thread:test"),
    messageId: MessageId.make("message:assistant"),
    text: quotedText,
    start: 0,
    end: quotedText.length,
    prefix: "",
    suffix: "",
  } as const;
  const quote = serializeAssistantCitation(citation);
  const comment = "What happens when a worktree is removed?";
  const commentedQuote = serializeAssistantCitation({ ...citation, comment });
  const quoteAndText = `About this decision:\n\n${commentedQuote}\n\nWhy per worktree?`;
  const inlineImage = formatComposerContextReference({
    kind: "image",
    contextId: toComposerContextId("header"),
    label: "header.png",
  });
  state.workflow = {
    activeRun: { id: "run:active" },
    canPromoteToSteer: true,
    queuedRuns: [
      {
        run: { id: "run:quote-and-text", userMessageId: "message:quote-and-text" },
        text: quoteAndText,
        attachments: [],
      },
      {
        run: { id: "run:inline-image", userMessageId: "message:inline-image" },
        text: `Make the header look like ${inlineImage} and keep the logo.`,
        attachments: [{ type: "image", id: "attachment:header", name: "header.png" }],
      },
    ],
  };
  const onEditQueuedRun = vi.fn();
  await using _screen = await renderQueue({
    onEditQueuedRun,
    optimisticMessages: [
      { id: MessageId.make("message:pending"), inputIntent: "queued_turn", text: quote },
    ],
  });

  const commentedChip = page.getByRole("link", { name: `View cited assistant text: ${comment}` });
  await expect.element(commentedChip).toBeVisible();
  expect(commentedChip.element().getAttribute("href")).toMatch(
    /^\/environment%3Alinked\/thread%3Atest#assistant-citation=/,
  );
  await expect
    .element(page.getByRole("link", { name: `View cited assistant text: ${quotedText}` }))
    .toBeVisible();
  await expect
    .element(
      page.getByText("Make the header look like header.png and keep the logo.", { exact: true }),
    )
    .toBeVisible();

  await page
    .getByText("About this decision:", { exact: false })
    .click({ position: { x: 4, y: 4 } });
  expect(onEditQueuedRun).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ text: quoteAndText }),
  );

  await expect
    .element(page.getByRole("button", { name: "Reorder queued message", exact: true }).first())
    .toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "Copy message", exact: true }).first())
    .toBeInTheDocument();
  await expect
    .element(page.getByRole("button", { name: "Copy prompt link", exact: true }).first())
    .toBeInTheDocument();
  await page.getByRole("button", { name: "Edit queued message", exact: true }).first().hover();
  await page.getByRole("button", { name: "Merge", exact: true }).first().click();
  expect(state.commands).toHaveBeenCalledExactlyOnceWith({
    environmentId: "environment:test",
    input: {
      threadId: "thread:test",
      targetRunId: "run:quote-and-text",
      sourceRunId: "run:inline-image",
    },
  });
});

it("shows who sent a queued message and folds automation and agent prompts", async () => {
  setup();
  const message = (id: string, fields: Record<string, unknown>) => ({
    id,
    role: "user",
    createdAt: DateTime.makeUnsafe("2026-10-27T12:00:00.000Z"),
    ...fields,
  });
  state.workflow = {
    activeRun: { id: "run:active" },
    canPromoteToSteer: true,
    queuedRuns: [
      [
        "run:automation",
        "GitHub labeled a pull request.\nFollow the runbook.",
        {
          createdBy: "agent",
          scheduledTaskId: "task:webhook",
        },
      ],
      [
        "run:agent",
        "Review finished.",
        {
          createdBy: "agent",
          creationSource: "provider",
          senderThreadId: "thread:lead",
        },
      ],
      [
        "run:linked",
        "Linked review finished.",
        {
          createdBy: "agent",
          creationSource: "mcp",
          linkedSender: {
            environmentId: "environment:linked",
            threadId: "thread:linked-lead",
            title: "Title when sent",
          },
        },
      ],
      [
        "run:server",
        "Continue where you left off.",
        {
          createdBy: "agent",
          creationSource: "server",
        },
      ],
    ].map(([runId, text, fields]) => ({
      run: { id: runId, userMessageId: `${runId}:message` },
      text,
      attachments: [],
      message: message(`${runId}:message`, { text, ...(fields as object) }),
    })),
  };
  const onOpenThread = vi.fn();
  await using _screen = await renderQueue({ onOpenThread });
  // All queued rows remain visible without collapsing behind a show-all button.
  await expect
    .element(page.getByRole("button", { name: "Show all 4 queued" }))
    .not.toBeInTheDocument();

  const automation = page.getByRole("button", { name: /PR dispatcher/ });
  await expect.element(automation).toHaveAttribute("aria-expanded", "false");
  await expect.element(page.getByText(/Follow the runbook/)).not.toBeInTheDocument();
  await automation.click();
  await expect.element(page.getByText(/Follow the runbook/)).toBeVisible();
  await expect.element(page.getByRole("link", { name: "Open automation" })).toBeInTheDocument();

  const releaseLead = page.getByRole("button", { name: /Release lead/ });
  await expect.element(releaseLead).toBeVisible();
  await releaseLead.hover();
  await page.getByRole("button", { name: "Open thread" }).nth(0).click();
  expect(onOpenThread).toHaveBeenCalledExactlyOnceWith("thread:lead", "environment:test");
  // A sender in a connected linked environment keeps the title it sent and opens there.
  const linkedSender = page.getByRole("button", { name: /Title when sent/ });
  await expect.element(linkedSender).toBeVisible();
  await linkedSender.hover();
  await page.getByRole("button", { name: "Open thread" }).nth(1).click();
  expect(onOpenThread).toHaveBeenLastCalledWith("thread:linked-lead", "environment:linked");

  await expect.element(page.getByText("Sent by T3 Code")).toBeVisible();
  await expect.element(page.getByText("Continue where you left off.")).toBeVisible();
});

it("stays inside the timeline scroller instead of growing the chat column", async () => {
  setup();
  state.workflow = {
    activeRun: { id: "run:active" },
    canPromoteToSteer: true,
    queuedRuns: [
      {
        run: { id: "run:queued", userMessageId: "message:queued" },
        text: "Later",
        attachments: [],
      },
    ],
  };
  // Mirrors ChatView: a scrollable column, a positioned wrapper, then a non-positioned scroller.
  await using screen = await renderUi(
    <div data-testid="column" style={{ height: 200, overflowY: "auto" }}>
      <div style={{ position: "relative", height: "100%" }}>
        <div style={{ height: "100%", overflowY: "auto" }}>
          <div style={{ height: 1000 }} />
          <QueuedRunsControl {...baseProps} />
        </div>
      </div>
    </div>,
  );
  await expect.element(page.getByText("Later", { exact: true })).toBeInTheDocument();
  const column = screen.getByTestId("column").element();
  expect(column.scrollHeight).toBe(column.clientHeight);
});

it("does not re-render while assistant text streams into the thread", async () => {
  setup();
  state.workflow = {
    activeRun: { id: "run:active" },
    canPromoteToSteer: true,
    canReorder: true,
    queuedRuns: [
      {
        run: { id: "run:queued", userMessageId: "message:queued" },
        text: "Run the tests next",
        attachments: [],
      },
    ],
  };
  const base = makeThreadProjectionFixture();
  // Each delta replaces only the streaming reply; every other item keeps its identity.
  const timeline = makeStreamingTimelineFixture().visibleTurnItems;
  const thread = (text: string, done = false) => {
    const items = timeline.map((entry) =>
      entry.item.type === "assistant_message" && entry.item.streaming
        ? {
            ...entry,
            item: done
              ? { ...entry.item, text, streaming: false, status: "completed" as const }
              : { ...entry.item, text },
          }
        : entry,
    );
    return AsyncResult.success<EnvironmentThreadState>({
      ...EMPTY_ENVIRONMENT_THREAD_STATE,
      data: Option.some({
        ...base,
        turnItems: items.map(({ item }) => item),
        visibleTurnItems: items,
      }),
    });
  };
  const registry = AtomRegistry.make();
  await using stack = new AsyncDisposableStack();
  stack.defer(() => registry.dispose());
  registry.set(state.threadState, thread("Hel"));
  let renders = 0;
  await using _screen = await renderUi(
    <RegistryContext.Provider value={registry}>
      <Profiler id="queue" onRender={() => (renders += 1)}>
        <QueuedRunsControl {...baseProps} />
      </Profiler>
    </RegistryContext.Provider>,
  );
  await expect.element(page.getByText("Run the tests next", { exact: true })).toBeVisible();
  const settled = renders;

  await act(() => registry.set(state.threadState, thread("Hello")));
  await act(() => registry.set(state.threadState, thread("Hello there")));
  expect(renders).toBe(settled);

  await act(() => registry.set(state.threadState, thread("Hello there", true)));
  expect(renders).toBeGreaterThan(settled);
});

it("tells the user why Send now was rejected", async () => {
  setup();
  const reason = "Target run run:active is stopping and cannot be steered.";
  state.workflow = {
    activeRun: { id: "run:active" },
    canPromoteToSteer: true,
    queuedRuns: [
      {
        run: { id: "run:queued", userMessageId: "message:queued" },
        text: "Follow up",
        attachments: [],
      },
    ],
  };
  state.commandResult = AsyncResult.failure(
    Cause.fail(
      new OrchestrationV2DispatchCommandError({
        commandId: CommandId.make("command:promote"),
        commandType: "queued-message.promote-to-steer",
        message: reason,
        detail: reason,
      }),
    ),
  );
  await using _screen = await renderUi(
    <ToastProvider timeout={0}>
      <QueuedRunsControl {...baseProps} />
    </ToastProvider>,
  );

  await page.getByRole("button", { name: "Send now" }).click();
  await vi.waitFor(() => expect(page.getByText(reason).element()).toBeVisible());
});

it("shows minimal top-left model diff badges and context implications only when relevant", async () => {
  setup();
  const { ProviderInstanceId } = await import("@t3tools/contracts");
  const codex = ProviderInstanceId.make("codex");
  const claude = ProviderInstanceId.make("claudeAgent");
  const base = makeThreadProjectionFixture();
  const registry = AtomRegistry.make();
  await using stack = new AsyncDisposableStack();
  stack.defer(() => registry.dispose());
  registry.set(
    state.threadState,
    AsyncResult.success<EnvironmentThreadState>({
      ...EMPTY_ENVIRONMENT_THREAD_STATE,
      data: Option.some({
        ...base,
        thread: {
          ...base.thread,
          modelSelection: { instanceId: codex, model: "gpt-5.4" },
        },
        runs: [
          {
            id: "run:active" as never,
            threadId: base.thread.id,
            ordinal: 1,
            providerInstanceId: codex,
            modelSelection: { instanceId: codex, model: "gpt-5.4" },
            providerThreadId: null,
            userMessageId: MessageId.make("message:active"),
            rootNodeId: null,
            activeAttemptId: null,
            status: "running",
            queuePosition: null,
            requestedAt: DateTime.makeUnsafe("2026-10-27T12:00:00.000Z"),
            startedAt: DateTime.makeUnsafe("2026-10-27T12:00:00.000Z"),
            completedAt: null,
            checkpointId: null,
            contextHandoffId: null,
          },
        ],
        providerThreads: [],
      }),
    }),
  );
  registry.set(state.providers, [
    {
      instanceId: codex,
      driver: "codex",
      displayName: "Codex",
      enabled: true,
      models: [
        {
          slug: "gpt-5.4",
          name: "GPT-5.4",
          isCustom: false,
          capabilities: {
            optionDescriptors: [
              {
                id: "reasoningEffort",
                label: "Reasoning effort",
                type: "select",
                role: "reasoning",
                options: [
                  { id: "medium", label: "Medium", isDefault: true },
                  { id: "high", label: "High" },
                ],
              },
            ],
          },
        },
      ],
    },
    {
      instanceId: claude,
      driver: "claudeAgent",
      displayName: "Claude",
      enabled: true,
      models: [
        {
          slug: "claude-opus-4-6",
          name: "Claude Opus 4.6",
          shortName: "Opus 4.6",
          isCustom: false,
          capabilities: null,
        },
      ],
    },
  ]);
  state.workflow = {
    activeRun: { id: "run:active" },
    canPromoteToSteer: true,
    queuedRuns: [
      {
        run: {
          id: "run:effort-only",
          userMessageId: "message:effort-only",
          modelSelection: {
            instanceId: codex,
            model: "gpt-5.4",
            options: [{ id: "reasoningEffort", value: "high" }],
          },
        },
        text: "Think harder",
        attachments: [],
      },
      {
        run: {
          id: "run:handoff",
          userMessageId: "message:handoff",
          modelSelection: { instanceId: claude, model: "claude-opus-4-6" },
        },
        text: "Switch to Claude",
        attachments: [],
      },
    ],
  };
  const onEditQueuedRun = vi.fn();
  await using screen = await renderUi(
    <RegistryContext.Provider value={registry}>
      <QueuedRunsControl {...baseProps} onEditQueuedRun={onEditQueuedRun} />
    </RegistryContext.Provider>,
  );

  // First queued item changed only thinking level: shows just "High" and no context info badge.
  const badges = screen.container.querySelectorAll('[data-slot="queued-model-badge"]');
  expect(badges).toHaveLength(2);
  expect(badges[0]?.textContent).toBe("High");
  expect(badges[1]?.textContent).toContain("Opus 4.6");

  // Only the cross-provider handoff item renders the hover-only Context chip.
  const infoChips = screen.container.querySelectorAll('[data-slot="queued-context-info"]');
  expect(infoChips).toHaveLength(1);
  expect(infoChips[0]?.textContent).toContain("Context");

  // Hovering the Context chip shows the context implications tooltip without triggering edit mode.
  const infoChip = page.getByLabelText("Context implications", { exact: true });
  await infoChip.hover();
  await expect.element(page.getByText("Context handoff", { exact: true })).toBeVisible();
  await expect
    .element(
      page.getByText(/Will summarize the conversation up to this point to hand off to Claude/),
    )
    .toBeVisible();
  expect(onEditQueuedRun).not.toHaveBeenCalled();

  // Clicking the bubble passes its modelSelection into edit mode.
  await page.getByText("Switch to Claude", { exact: true }).click();
  expect(onEditQueuedRun).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      runId: "run:handoff",
      modelSelection: { instanceId: claude, model: "claude-opus-4-6" },
    }),
  );
});

it("hides the Context handoff chip on the first queued item when no prior turn has run", async () => {
  setup();
  const { ProviderInstanceId } = await import("@t3tools/contracts");
  const claude = ProviderInstanceId.make("claudeAgent");
  const cursor = ProviderInstanceId.make("cursor");
  const firstRunId = "run:first-queued" as never;
  const base = makeThreadProjectionFixture();
  const registry = AtomRegistry.make();
  await using stack = new AsyncDisposableStack();
  stack.defer(() => registry.dispose());

  registry.set(
    state.threadState,
    AsyncResult.success<EnvironmentThreadState>({
      ...EMPTY_ENVIRONMENT_THREAD_STATE,
      data: Option.some({
        ...base,
        thread: {
          ...base.thread,
          modelSelection: { instanceId: claude, model: "claude-sonnet-5-5" },
        },
        runs: [
          {
            id: firstRunId,
            threadId: base.thread.id,
            ordinal: 1,
            providerInstanceId: cursor,
            modelSelection: { instanceId: cursor, model: "claude-sonnet-4-5" },
            providerThreadId: null,
            userMessageId: MessageId.make("message:first-queued"),
            rootNodeId: null,
            activeAttemptId: null,
            status: "queued",
            queuePosition: 1,
            requestedAt: DateTime.makeUnsafe("2026-10-27T12:00:00.000Z"),
            startedAt: null,
            completedAt: null,
            checkpointId: null,
            contextHandoffId: null,
          },
        ],
        visibleTurnItems: [
          {
            position: 0,
            visibility: "local",
            sourceThreadId: base.thread.id,
            sourceItemId: "item:first-queued" as never,
            item: {
              id: "item:first-queued" as never,
              threadId: base.thread.id,
              runId: firstRunId,
              nodeId: null,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal: 1,
              status: "completed",
              title: null,
              startedAt: null,
              completedAt: DateTime.makeUnsafe("2026-10-27T12:00:00.000Z"),
              updatedAt: DateTime.makeUnsafe("2026-10-27T12:00:00.000Z"),
              type: "user_message",
              createdBy: "user",
              creationSource: "web",
              providerThreadId: null,
              messageId: MessageId.make("message:first-queued"),
              inputIntent: "turn_start",
              text: "First prompt after prerequisite",
              attachments: [],
            },
          },
        ],
        providerThreads: [],
      }),
    }),
  );
  registry.set(state.providers, [
    {
      instanceId: claude,
      driver: "claudeAgent",
      displayName: "Claude",
      enabled: true,
      models: [
        {
          slug: "claude-sonnet-5-5",
          name: "Claude Sonnet 5.5",
          shortName: "Sonnet 5.5",
          isCustom: false,
          capabilities: null,
        },
      ],
    },
    {
      instanceId: cursor,
      driver: "cursor",
      displayName: "Cursor",
      enabled: true,
      models: [
        {
          slug: "claude-sonnet-4-5",
          name: "Claude Sonnet 4.5",
          shortName: "Sonnet 4.5",
          isCustom: false,
          capabilities: null,
        },
      ],
    },
  ]);
  state.workflow = {
    activeRun: null,
    canPromoteToSteer: false,
    queuedRuns: [
      {
        run: {
          id: firstRunId,
          userMessageId: "message:first-queued",
          modelSelection: { instanceId: cursor, model: "claude-sonnet-4-5" },
        },
        text: "First prompt after prerequisite",
        attachments: [],
      },
    ],
  };

  await using screen = await renderUi(
    <RegistryContext.Provider value={registry}>
      <QueuedRunsControl {...baseProps} />
    </RegistryContext.Provider>,
  );

  const badges = screen.container.querySelectorAll('[data-slot="queued-model-badge"]');
  expect(badges).toHaveLength(1);
  expect(badges[0]?.textContent).toContain("Sonnet 4.5");
  expect(screen.container.querySelectorAll('[data-slot="queued-context-info"]')).toHaveLength(0);
});

it("adds and cancels a Stops here divider between queued items", async () => {
  setup();
  state.workflow = {
    activeRun: { id: "run:active" },
    canPromoteToSteer: true,
    queuedRuns: [
      {
        run: { id: "run:first", userMessageId: "message:first" },
        text: "First queued prompt",
        attachments: [],
      },
      {
        run: { id: "run:second", userMessageId: "message:second" },
        text: "Second queued prompt",
        attachments: [],
      },
    ],
  };
  const registry = AtomRegistry.make();
  await using stack = new AsyncDisposableStack();
  stack.defer(() => registry.dispose());
  const screen = await renderUi(
    <RegistryContext.Provider value={registry}>
      <QueuedRunsControl {...baseProps} />
    </RegistryContext.Provider>,
  );
  stack.use(screen);

  // Stop here sits above every queued item, including the first.
  const stopAfterButtons = screen.container.querySelectorAll("button");
  const stopAfter = Array.from(stopAfterButtons).filter(
    (button) => button.textContent?.trim() === "Stop here",
  );
  expect(stopAfter).toHaveLength(2);
  await page.getByText("First queued prompt", { exact: true }).hover();
  await page.getByRole("button", { name: "Stop here", exact: true }).first().click();
  expect(state.commands).toHaveBeenCalledWith({
    environmentId: baseProps.environmentId,
    input: {
      threadId: baseProps.threadId,
      runId: "run:first",
      reason: "stop_before",
      held: true,
    },
  });

  state.commands.mockClear();
  await page.getByText("Second queued prompt", { exact: true }).hover();
  await page.getByRole("button", { name: "Stop here", exact: true }).nth(1).click();
  expect(state.commands).toHaveBeenCalledWith({
    environmentId: baseProps.environmentId,
    input: {
      threadId: baseProps.threadId,
      runId: "run:second",
      reason: "stop_before",
      held: true,
    },
  });

  // When the second item carries stop_before, render the Stops here divider with Cancel.
  state.commands.mockClear();
  state.workflow = {
    activeRun: { id: "run:active" },
    canPromoteToSteer: true,
    queuedRuns: [
      {
        run: { id: "run:first", userMessageId: "message:first" },
        text: "First queued prompt",
        attachments: [],
      },
      {
        run: {
          id: "run:second",
          userMessageId: "message:second",
          queueHeld: true,
          queueHoldReasons: ["stop_before"],
        },
        text: "Second queued prompt",
        attachments: [],
      },
    ],
  };
  await screen.rerender(
    <RegistryContext.Provider value={registry}>
      <QueuedRunsControl {...baseProps} />
    </RegistryContext.Provider>,
  );

  await expect.element(page.getByText("Stops here", { exact: true })).toBeVisible();
  expect(
    Array.from(screen.container.querySelectorAll("button")).filter(
      (button) => button.textContent?.trim() === "Stop here",
    ),
  ).toHaveLength(1);

  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  expect(state.commands).toHaveBeenCalledWith({
    environmentId: baseProps.environmentId,
    input: {
      threadId: baseProps.threadId,
      runId: "run:second",
      reason: "stop_before",
      held: false,
    },
  });

  // Once earlier items finish and the thread stops at the divider, show Queue interrupted · Stopped by user.
  state.workflow = {
    activeRun: null,
    canSendNow: true,
    canPromoteToSteer: false,
    queuedRuns: [
      {
        run: {
          id: "run:second",
          userMessageId: "message:second",
          queueHeld: true,
          queueHoldReasons: ["stop_before"],
        },
        text: "Second queued prompt",
        attachments: [],
      },
    ],
  };
  const onResume = vi.fn();
  await screen.rerender(
    <RegistryContext.Provider value={registry}>
      <QueuedRunsControl {...baseProps} canResume onResume={onResume} />
    </RegistryContext.Provider>,
  );

  await expect.element(page.getByText("Queue interrupted", { exact: true })).toBeVisible();
  await expect.element(page.getByText(/Stopped by user/)).toBeVisible();
  await expect.element(page.getByText("Stops here", { exact: true })).not.toBeInTheDocument();

  const resumeButton = screen.container.querySelector<HTMLButtonElement>(
    '[data-slot="queue-resume-button"]',
  );
  expect(resumeButton).not.toBeNull();
  expect(resumeButton?.className).toContain("bg-info/90");
  const divider = screen.container.querySelector('[data-slot="queue-stop-divider"]');
  expect(divider?.contains(resumeButton)).toBe(true);
  await page.getByRole("button", { name: "Resume", exact: true }).click();
  expect(onResume).toHaveBeenCalledOnce();
});

it("keeps queue item positions, height, and scroll offset stable on hover", async () => {
  setup();
  state.workflow = {
    activeRun: { id: "run:active" },
    canPromoteToSteer: true,
    queuedRuns: [
      {
        run: { id: "run:first", userMessageId: "message:first" },
        text: "First queued prompt",
        attachments: [],
      },
      {
        run: { id: "run:second", userMessageId: "message:second" },
        text: "Second queued prompt",
        attachments: [],
      },
      {
        run: { id: "run:third", userMessageId: "message:third" },
        text: "Third queued prompt",
        attachments: [],
      },
    ],
  };
  await using screen = await renderUi(
    <div data-testid="scroller" style={{ height: 480, overflowY: "auto" }}>
      <div data-testid="above" style={{ height: 220 }}>
        Above queue
      </div>
      <QueuedRunsControl {...baseProps} />
      <div data-testid="below" style={{ height: 120 }}>
        Below queue
      </div>
    </div>,
  );

  const scroller = screen.getByTestId("scroller").element();
  scroller.scrollTop = 40;

  const queueSection = screen.container.querySelector('[data-thread-queue="true"]')!;
  const items = Array.from(screen.container.querySelectorAll("li"));
  const above = screen.getByTestId("above").element();
  const below = screen.getByTestId("below").element();

  const snapshot = () => ({
    scrollTop: scroller.scrollTop,
    queueHeight: queueSection.getBoundingClientRect().height,
    aboveTop: above.getBoundingClientRect().top,
    belowTop: below.getBoundingClientRect().top,
    itemTops: items.map((item) => item.getBoundingClientRect().top),
  });

  const before = snapshot();
  await page.getByText("Second queued prompt", { exact: true }).hover();
  const afterHover = snapshot();
  expect(afterHover).toEqual(before);

  await page.getByText("Second queued prompt", { exact: true }).hover();
  const afterSwitchHover = snapshot();
  expect(afterSwitchHover).toEqual(before);
});

it("turns a clicked queued item into a full-width inline composer with save, cancel, and Escape", async () => {
  setup();
  const { ProviderInstanceId, RunId } = await import("@t3tools/contracts");
  const { DEFAULT_RESOLVED_KEYBINDINGS } = await import("@t3tools/shared/keybindings");
  const { DEFAULT_UNIFIED_SETTINGS } = await import("@t3tools/contracts/settings");
  const { queuedRunEditDraftId, useComposerDraftStore } = await import("../../composerDraftStore");
  const { scopeThreadRef } = await import("@t3tools/client-runtime/environment");
  const codex = ProviderInstanceId.make("codex");
  const claude = ProviderInstanceId.make("claudeAgent");
  const runId = RunId.make("run:inline");
  const queuedModelSelection = { instanceId: claude, model: "claude-opus-4-6" };
  const routeThreadRef = scopeThreadRef(baseProps.environmentId, baseProps.threadId);
  const editTarget = queuedRunEditDraftId(routeThreadRef, runId);
  const base = makeThreadProjectionFixture();
  const providers = [
    {
      instanceId: codex,
      driver: "codex" as const,
      displayName: "Codex",
      enabled: true,
      status: "ready" as const,
      installed: true,
      auth: { status: "authenticated" as const },
      checkedAt: "2026-10-27T12:00:00.000Z",
      models: [
        {
          slug: "gpt-5.4",
          name: "GPT-5.4",
          isCustom: false,
          capabilities: null,
        },
      ],
      slashCommands: [],
      skills: [],
    },
    {
      instanceId: claude,
      driver: "claudeAgent" as const,
      displayName: "Claude",
      enabled: true,
      status: "ready" as const,
      installed: true,
      auth: { status: "authenticated" as const },
      checkedAt: "2026-10-27T12:00:00.000Z",
      models: [
        {
          slug: "claude-opus-4-6",
          name: "Claude Opus 4.6",
          shortName: "Opus 4.6",
          isCustom: false,
          capabilities: null,
        },
      ],
      slashCommands: [],
      skills: [],
    },
  ];
  const registry = AtomRegistry.make();
  await using stack = new AsyncDisposableStack();
  stack.defer(() => registry.dispose());
  registry.set(state.providers, providers);
  state.workflow = {
    activeRun: { id: "run:active" },
    canPromoteToSteer: true,
    queuedRuns: [
      {
        run: {
          id: runId,
          userMessageId: MessageId.make("message:inline"),
          modelSelection: queuedModelSelection,
        },
        text: "Original queued prompt",
        attachments: [],
      },
    ],
  };

  const onSaveEdit = vi.fn<(...args: ReadonlyArray<unknown>) => Promise<void>>(
    async () => undefined,
  );
  const onCancelEdit = vi.fn();

  function Harness() {
    const [editingRunId, setEditingRunId] = useState<typeof runId | null>(null);
    return (
      <div style={{ width: 700 }}>
        <QueuedRunsControl
          {...baseProps}
          editingRunId={editingRunId}
          onEditQueuedRun={(request) => {
            const store = useComposerDraftStore.getState();
            store.clearComposerContent(editTarget);
            store.setPrompt(editTarget, request.text);
            if (request.modelSelection) {
              store.setModelSelection(editTarget, request.modelSelection, {
                explicit: true,
                replaceOptions: true,
              });
            }
            setEditingRunId(request.runId);
          }}
          inlineEditor={{
            editDraftTarget: editingRunId ? editTarget : null,
            editingAttachments: editingRunId ? [] : null,
            isSaving: false,
            onCancelEdit: () => {
              onCancelEdit();
              setEditingRunId(null);
            },
            onRemoveAttachment: () => undefined,
            onSaveEdit: async (content, setThreadError, submission) => {
              await onSaveEdit(content, setThreadError, submission);
              setEditingRunId(null);
            },
            routeThreadRef,
            activeThread: {
              ...base.thread,
              environmentId: baseProps.environmentId,
              modelSelection: { instanceId: codex, model: "gpt-5.4" },
              runtime: null,
              latestRun: null,
            } as never,
            activeThreadRuns: base.runs,
            readPromptHistory: () => ({ entries: [], earlier: null }),
            activeRuntime: null,
            activeProjectId: base.thread.projectId,
            activeProjectName: "Test project",
            activeProjectDefaultModelSelection: null,
            serverProjection: base,
            providerStatuses: providers as never,
            providerCatalogKnown: true,
            lockedProvider: null,
            supportsProviderSwitchingViaHandoff: true,
            canOperateThread: true,
            attachmentUploadsCapabilityKnown: true,
            supportsAttachmentUploads: true,
            maxFileAttachmentBytes: 10 * 1024 * 1024,
            environmentUnavailable: null,
            canSteer: true,
            phase: "running",
            resolvedTheme: "dark",
            settings: DEFAULT_UNIFIED_SETTINGS,
            keybindings: DEFAULT_RESOLVED_KEYBINDINGS,
            getShortcutContext: () =>
              ({
                terminalFocus: false,
                terminalOpen: false,
                previewFocus: false,
                previewOpen: false,
                rightPanelOpen: false,
                editableFocus: true,
                composerFocus: false,
                draftThreadRoute: false,
                turnRunning: true,
                composerRequiresModifier: false,
                isWeb: true,
                isDesktop: false,
              }) as never,
            gitCwd: null,
            pullRequestProjectId: null,
            pullRequestRepository: null,
            threadPullRequests: undefined,
            setThreadError: () => undefined,
            onExpandImage: () => undefined,
            onFileOpen: () => undefined,
          }}
        />
      </div>
    );
  }

  const screen = await renderUi(
    <RegistryContext.Provider value={registry}>
      <Harness />
    </RegistryContext.Provider>,
  );
  stack.use(screen);

  const section = screen.container.querySelector('[data-thread-queue="true"]') as HTMLElement;
  const bubble = page.getByRole("button", { name: "Edit queued message", exact: true });
  await expect.element(bubble).toBeVisible();
  const bubbleWidth = bubble.element().getBoundingClientRect().width;
  expect(bubbleWidth).toBeLessThan(section.getBoundingClientRect().width);

  // Clicking the bubble replaces it in place with the full-width inline composer.
  await bubble.click();
  const inlineComposer = screen.container.querySelector(
    '[data-slot="queued-inline-composer"]',
  ) as HTMLElement;
  expect(inlineComposer).not.toBeNull();
  expect(inlineComposer.getBoundingClientRect().width).toBeCloseTo(
    section.getBoundingClientRect().width,
    0,
  );
  await expect.element(page.getByTestId("composer-queued-edit-pause-notice")).toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "Attach files", exact: true }))
    .toBeVisible();
  const cancelButton = page.getByRole("button", {
    name: "Cancel editing queued message",
    exact: true,
  });
  await expect.element(cancelButton).toHaveTextContent("Cancel editing");
  const inlineEditor = page.getByTestId("queued-run-composer-editor");
  await expect.element(inlineEditor).toBeVisible();
  expect(screen.container.querySelector('[data-testid="composer-editor"]')).toBeNull();

  // Clicking Cancel editing in the top notification chip discards the inline composer and restores the bubble.
  await cancelButton.click();
  expect(onCancelEdit).toHaveBeenCalledOnce();
  await expect.element(bubble).toBeVisible();

  // Re-opening and pressing Escape also cancels.
  await bubble.click();
  await expect.element(inlineEditor).toBeVisible();
  await inlineEditor.click();
  await userEvent.keyboard("{Escape}");
  expect(onCancelEdit).toHaveBeenCalledTimes(2);
  await expect.element(bubble).toBeVisible();

  // Re-opening, editing text, and clicking Update saves with the updated text and modelSelection.
  await bubble.click();
  await expect.element(inlineEditor).toBeVisible();
  await inlineEditor.click();
  await userEvent.keyboard(" updated");
  await page.getByRole("button", { name: "Update queued message", exact: true }).click();
  await vi.waitFor(() => expect(onSaveEdit).toHaveBeenCalledOnce());
  expect(onSaveEdit).toHaveBeenCalledWith(
    expect.objectContaining({
      prompt: "Original queued prompt updated",
      modelSelection: expect.objectContaining({
        instanceId: claude,
        model: "claude-opus-4-6",
      }),
    }),
    expect.any(Function),
    expect.objectContaining({ submissionIntent: "foreground" }),
  );
  await expect.element(bubble).toBeVisible();
});

it("keeps the send shortcut from the composer while Stop blocks the queued message", async () => {
  setup();
  state.workflow = {
    activeRun: { id: "run:active" },
    canPromoteToSteer: true,
    queuedRuns: [
      {
        run: { id: "run:queued", userMessageId: "message:queued" },
        text: "Follow up",
        attachments: [],
        stopBlocksPromotion: true,
      },
    ],
  };
  const handleRef = { current: null as QueuedRunsControlHandle | null };
  await using _screen = await renderUi(<QueuedRunsControl {...baseProps} ref={handleRef} />);
  expect(page.getByRole("button", { name: "Send now" }).query()).toBeNull();
  expect(handleRef.current?.steerNext(false)).toBe(true);
  expect(state.commandCalls).toBe(0);
});

it("steers the next queued message as-is without modifying its model settings, and skips if being edited inline", async () => {
  setup();
  const { ProviderInstanceId, RunId } = await import("@t3tools/contracts");
  const queuedRunId = RunId.make("run:queued-custom-model");
  state.workflow = {
    activeRun: { id: "run:active" },
    canPromoteToSteer: true,
    queuedRuns: [
      {
        run: {
          id: queuedRunId,
          userMessageId: "message:queued-custom-model",
          modelSelection: {
            instanceId: ProviderInstanceId.make("claudeAgent"),
            model: "claude-opus-4-6",
          },
        },
        text: "Steer me as-is",
        attachments: [],
      },
    ],
  };
  const handleRef = { current: null as QueuedRunsControlHandle | null };
  await using screen = await renderUi(
    <QueuedRunsControl {...baseProps} editingRunId={queuedRunId} ref={handleRef} />,
  );
  // While that first queued message is open in the inline editor, steerNext does not promote it.
  expect(handleRef.current?.steerNext(false)).toBe(false);
  expect(state.commands).not.toHaveBeenCalled();

  await screen.rerender(<QueuedRunsControl {...baseProps} editingRunId={null} ref={handleRef} />);
  expect(handleRef.current?.steerNext(false)).toBe(true);
  expect(state.commands).toHaveBeenCalledExactlyOnceWith({
    environmentId: "environment:test",
    input: {
      threadId: "thread:test",
      queuedRunId,
      targetRunId: "run:active",
    },
  });
});

it("keeps every queue item where it was shown when a drag is released", async () => {
  setup();
  const order = ["first", "second", "third", "fourth"];
  const buildWorkflow = () => ({
    activeRun: { id: "run:active" },
    canPromoteToSteer: true,
    queuedRuns: order.map((id) => ({
      run: { id: `run:${id}`, userMessageId: `message:${id}` },
      text: `${id} queued prompt`,
      attachments: [],
    })),
  });
  state.workflow = buildWorkflow();
  const ui = () => (
    <div style={{ height: 600, overflowY: "auto" }}>
      <div style={{ height: 100 }}>Above queue</div>
      <QueuedRunsControl {...baseProps} />
    </div>
  );
  await using screen = await renderUi(ui());
  const queue = screen.container.querySelector('[data-thread-queue="true"]')!;
  const tops = () =>
    Object.fromEntries(
      Array.from(queue.querySelectorAll(":scope > ol > li")).map((li) => [
        /first|second|third|fourth/.exec(li.textContent ?? "")?.[0] ?? "?",
        Math.round(li.getBoundingClientRect().top),
      ]),
    );
  const slotTopsByOrder = tops();
  const handles = queue.querySelectorAll<HTMLElement>(
    'button[aria-label="Reorder queued message"]',
  );
  const handle = handles[0]!;
  const lastHandle = handles[3]!.getBoundingClientRect();
  const from = handle.getBoundingClientRect();
  const x = from.left + from.width / 2;
  const startY = from.top + from.height / 2;
  const endY = lastHandle.top + lastHandle.height / 2;
  const pointer = (target: EventTarget, type: string, y: number) =>
    target.dispatchEvent(
      new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        composed: true,
        pointerId: 1,
        pointerType: "mouse",
        isPrimary: true,
        button: 0,
        buttons: type === "pointerup" ? 0 : 1,
        clientX: x,
        clientY: y,
      }),
    );
  await act(async () => {
    pointer(handle, "pointerdown", startY);
  });
  for (let step = 1; step <= 14; step += 1) {
    await act(async () => {
      pointer(document, "pointermove", startY + ((endY - startY) * step) / 14);
    });
  }
  // Let the displaced items finish sliding, so the release is the only thing that can move them.
  const slotTops = Object.values(slotTopsByOrder);
  await vi.waitFor(() => {
    const shown = tops();
    expect([shown.second, shown.third, shown.fourth]).toEqual(slotTops.slice(0, 3));
  });
  const beforeRelease = tops();
  await act(async () => {
    pointer(document, "pointerup", endY);
  });
  const reordered = ["second", "third", "fourth", "first"];
  expect(Object.keys(tops())).toEqual(reordered);
  expect(tops()).toEqual(beforeRelease);

  // The server's confirmation of the same order must not move anything either.
  order.splice(0, order.length, ...reordered);
  state.workflow = buildWorkflow();
  await screen.rerender(ui());
  expect(tops()).toEqual(beforeRelease);
});

it("overlaps the Stop here row with the previous item's footer without doubling item spacing", async () => {
  setup();
  state.workflow = {
    activeRun: { id: "run:active" },
    canPromoteToSteer: true,
    queuedRuns: [
      {
        run: { id: "run:first", userMessageId: "message:first" },
        text: "First queued prompt",
        attachments: [],
      },
      {
        run: { id: "run:second", userMessageId: "message:second" },
        text: "Second queued prompt",
        attachments: [],
      },
    ],
  };
  await using screen = await renderUi(<QueuedRunsControl {...baseProps} />);

  const listItems = Array.from(screen.container.querySelectorAll("li"));
  expect(listItems).toHaveLength(2);
  const firstFooter = listItems[0]!.querySelector('[data-slot="queued-message-footer"]')!;
  const stopHereRow = listItems[1]!.querySelector('[data-slot="queued-message-stop-here"]')!;

  const firstItemRect = listItems[0]!.getBoundingClientRect();
  const secondItemRect = listItems[1]!.getBoundingClientRect();
  const firstFooterRect = firstFooter.getBoundingClientRect();
  const stopHereRowRect = stopHereRow.getBoundingClientRect();

  // Only the small list gap separates consecutive items; Stop here takes no extra flow height.
  expect(secondItemRect.top - firstItemRect.bottom).toBeLessThanOrEqual(4);
  expect(Math.abs(stopHereRowRect.top - firstFooterRect.top)).toBeLessThanOrEqual(1);
  // Extends down to the second item's top edge so moving the pointer up to Stop here keeps hover active.
  expect(Math.abs(stopHereRowRect.bottom - secondItemRect.top)).toBeLessThanOrEqual(1);

  // Hovering the first item keeps its footer actions clickable despite the overlapping Stop here row.
  await page.getByText("First queued prompt", { exact: true }).hover();
  await page.getByRole("button", { name: "Merge", exact: true }).click();
  expect(state.commands).toHaveBeenCalledTimes(1);

  // Hovering the second item reveals and allows clicking Stop here in that same vertical band.
  state.commands.mockClear();
  await page.getByText("Second queued prompt", { exact: true }).hover();
  await page.getByRole("button", { name: "Stop here", exact: true }).nth(1).click();
  expect(state.commands).toHaveBeenCalledWith({
    environmentId: baseProps.environmentId,
    input: {
      threadId: baseProps.threadId,
      runId: "run:second",
      reason: "stop_before",
      held: true,
    },
  });
});

it("offers Stop here above a single queued item", async () => {
  setup();
  state.workflow = {
    activeRun: { id: "run:active" },
    canPromoteToSteer: true,
    queuedRuns: [
      {
        run: { id: "run:only", userMessageId: "message:only" },
        text: "Only queued prompt",
        attachments: [],
      },
    ],
  };
  await using _screen = await renderUi(<QueuedRunsControl {...baseProps} />);

  await page.getByText("Only queued prompt", { exact: true }).hover();
  await page.getByRole("button", { name: "Stop here", exact: true }).click();
  expect(state.commands).toHaveBeenCalledWith({
    environmentId: baseProps.environmentId,
    input: {
      threadId: baseProps.threadId,
      runId: "run:only",
      reason: "stop_before",
      held: true,
    },
  });
});

it("centers the Stops here divider evenly between adjacent queued bubbles", async () => {
  setup();
  state.workflow = {
    activeRun: { id: "run:active" },
    canPromoteToSteer: true,
    queuedRuns: [
      {
        run: { id: "run:first", userMessageId: "message:first" },
        text: "First queued prompt",
        attachments: [],
      },
      {
        run: {
          id: "run:second",
          userMessageId: "message:second",
          queueHeld: true,
          queueHoldReasons: ["stop_before"],
        },
        text: "Second queued prompt",
        attachments: [],
      },
    ],
  };
  await using screen = await renderUi(<QueuedRunsControl {...baseProps} />);

  const listItems = Array.from(
    screen.container.querySelectorAll(":scope [data-thread-queue] > ol > li"),
  );
  expect(listItems).toHaveLength(3);
  const firstBubble = listItems[0]!.querySelector('[role="button"]')!;
  const dividerLine = listItems[1]!.querySelector("span.h-px")!;
  const secondBubble = listItems[2]!.querySelector('[role="button"]')!;

  const spaceAbove =
    dividerLine.getBoundingClientRect().top - firstBubble.getBoundingClientRect().bottom;
  const spaceBelow =
    secondBubble.getBoundingClientRect().top - dividerLine.getBoundingClientRect().bottom;
  expect(Math.abs(spaceAbove - spaceBelow)).toBeLessThanOrEqual(1);
});

it("keeps queue chrome and the Stops here divider stable across drag release and multi-step hold updates", async () => {
  setup();
  let holdResolvers: Array<() => void> = [];
  state.commands.mockImplementation(
    () =>
      new Promise<void>((resolve) => {
        holdResolvers.push(resolve);
      }),
  );
  const buildWorkflow = (stopRunId: string | null) => ({
    activeRun: { id: "run:active" },
    canPromoteToSteer: true,
    queuedRuns: ["first", "second", "third"].map((id) => ({
      run: {
        id: `run:${id}`,
        userMessageId: `message:${id}`,
        ...(stopRunId === `run:${id}`
          ? { queueHeld: true, queueHoldReasons: ["stop_before"] as const }
          : {}),
      },
      text: `${id} queued prompt`,
      attachments: [],
    })),
  });
  state.workflow = buildWorkflow("run:second");
  const ui = () => <QueuedRunsControl {...baseProps} />;
  await using screen = await renderUi(ui());

  const queue = screen.container.querySelector('[data-thread-queue="true"]')!;
  const stopHandle = queue.querySelector<HTMLElement>('button[aria-label="Reorder queue stop"]')!;
  const thirdHandle = queue.querySelectorAll<HTMLElement>(
    'button[aria-label="Reorder queued message"]',
  )[2]!;
  const from = stopHandle.getBoundingClientRect();
  const to = thirdHandle.getBoundingClientRect();
  const x = from.left + from.width / 2;
  const startY = from.top + from.height / 2;
  const endY = to.top + to.height / 2;
  const pointer = (target: EventTarget, type: string, y: number) =>
    target.dispatchEvent(
      new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        composed: true,
        pointerId: 1,
        pointerType: "mouse",
        isPrimary: true,
        button: 0,
        buttons: type === "pointerup" ? 0 : 1,
        clientX: x,
        clientY: y,
      }),
    );

  await act(async () => {
    pointer(stopHandle, "pointerdown", startY);
  });
  for (let step = 1; step <= 10; step += 1) {
    await act(async () => {
      pointer(document, "pointermove", startY + ((endY - startY) * step) / 10);
    });
  }
  await act(async () => {
    pointer(document, "pointerup", endY);
  });

  // Dropping must not unmount drag grips or disable message buttons while the hold RPCs run.
  expect(queue.querySelectorAll('button[aria-label="Reorder queued message"]')).toHaveLength(3);
  expect(queue.querySelectorAll('button[aria-label="Reorder queue stop"]')).toHaveLength(1);
  expect(
    queue.querySelectorAll('div[role="button"][aria-label="Edit queued message"]'),
  ).toHaveLength(3);

  // Intermediate server projection after the first hold(false) clears must not drop the optimistic divider.
  state.workflow = buildWorkflow(null);
  await screen.rerender(ui());
  expect(queue.querySelectorAll('[data-slot="queue-stop-divider"]')).toHaveLength(1);

  holdResolvers.shift()?.();
  await vi.waitFor(() => {
    expect(holdResolvers).toHaveLength(1);
  });
  state.workflow = buildWorkflow("run:third");
  await screen.rerender(ui());
  holdResolvers.shift()?.();
  expect(queue.querySelectorAll('[data-slot="queue-stop-divider"]')).toHaveLength(1);
});
