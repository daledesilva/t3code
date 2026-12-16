import { describe, expect, it } from "vite-plus/test";
import { EnvironmentId, MessageId, ProviderInstanceId, RunId, ThreadId } from "@t3tools/contracts";
import { serializeAssistantCitation } from "@t3tools/shared/assistantCitations";
import {
  formatComposerContextReference,
  toComposerContextId,
} from "@t3tools/shared/composerContextReferences";

import { deriveTimelineMinimapItems, resolveTimelineMinimapPreview } from "./timelineMinimapItems";

describe("deriveTimelineMinimapItems", () => {
  it("attaches resolved before/after usage limit windows to matching user prompts", () => {
    const at = "2026-10-01T00:00:00Z";
    const items = deriveTimelineMinimapItems(
      [
        {
          kind: "message",
          id: "msg-1",
          createdAt: at,
          showAssistantMeta: false,
          showAssistantCopyButton: false,
          assistantCopyStreaming: false,
          message: {
            id: MessageId.make("msg-1"),
            role: "user",
            text: "Refactor the cache",
            runId: null,
            streaming: false,
            createdAt: at,
            updatedAt: at,
          },
        },
      ],
      [
        {
          id: RunId.make("run-1"),
          userMessageId: MessageId.make("msg-1"),
          providerInstanceId: ProviderInstanceId.make("claudeAgent"),
          modelSelection: {
            instanceId: ProviderInstanceId.make("claudeAgent"),
            model: "claude-sonnet-4-5",
          },
          usageLimitsBefore: {
            checkedAt: "2026-10-01T00:00:00Z",
            windows: [{ id: "five_hour", kind: "session", label: "Session", usedPercent: 25 }],
          },
          usageLimitsAfter: {
            checkedAt: "2026-10-01T00:02:00Z",
            windows: [{ id: "five_hour", kind: "session", label: "Session", usedPercent: 37 }],
          },
        },
      ],
    );
    expect(items[0]?.usage?.providerLabel).toBe("Claude");
    expect(items[0]?.usage?.windows).toHaveLength(1);
    expect(items[0]?.usage?.windows[0]).toMatchObject({
      id: "five_hour",
      remainingBefore: 75,
      remainingAfter: 63,
      usedDelta: 12,
    });
  });

  it("marks usage as unavailable with a reason when a run has no usage limit windows", () => {
    const at = "2026-10-01T00:00:00Z";
    const items = deriveTimelineMinimapItems(
      [
        {
          kind: "message",
          id: "msg-ag",
          createdAt: at,
          showAssistantMeta: false,
          showAssistantCopyButton: false,
          assistantCopyStreaming: false,
          message: {
            id: MessageId.make("msg-ag"),
            role: "user",
            text: "3 line poem please",
            runId: null,
            streaming: false,
            createdAt: at,
            updatedAt: at,
          },
        },
        {
          kind: "message",
          id: "msg-claude",
          createdAt: at,
          showAssistantMeta: false,
          showAssistantCopyButton: false,
          assistantCopyStreaming: false,
          message: {
            id: MessageId.make("msg-claude"),
            role: "user",
            text: "Older Claude run",
            runId: null,
            streaming: false,
            createdAt: at,
            updatedAt: at,
          },
        },
      ],
      [
        {
          id: RunId.make("run-ag"),
          userMessageId: MessageId.make("msg-ag"),
          providerInstanceId: ProviderInstanceId.make("antigravity"),
          modelSelection: {
            instanceId: ProviderInstanceId.make("antigravity"),
            model: "gemini-4-neon",
          },
        },
        {
          id: RunId.make("run-claude"),
          userMessageId: MessageId.make("msg-claude"),
          providerInstanceId: ProviderInstanceId.make("claudeAgent"),
          modelSelection: {
            instanceId: ProviderInstanceId.make("claudeAgent"),
            model: "claude-sonnet-4-5",
          },
        },
      ],
    );

    expect(items[0]?.usage).toMatchObject({
      providerLabel: "Antigravity",
      windows: [],
      unavailable: { kind: "unsupported" },
    });
    expect(items[1]?.usage).toMatchObject({
      providerLabel: "Claude",
      windows: [],
      unavailable: { kind: "notRecorded" },
    });
  });
});

describe("resolveTimelineMinimapPreview", () => {
  it("previews a quote, a context chip and a file link in the user's message as their text", () => {
    const quote = serializeAssistantCitation({
      version: 1,
      environmentId: EnvironmentId.make("env-1"),
      threadId: ThreadId.make("thread-1"),
      messageId: MessageId.make("assistant-1"),
      text: "Array[int](0) misses on a cold start.",
      start: 0,
      end: 37,
      prefix: "",
      suffix: "",
      comment: "why *twice*?",
    });
    const file = formatComposerContextReference({
      kind: "file",
      contextId: toComposerContextId("init"),
      label: "__init__.py",
    });
    const preview = resolveTimelineMinimapPreview({
      id: "turn-1",
      rowIndex: 0,
      userText: `${quote}\nWhere do ${file} and [math.ts](src/math.ts) cover this **now**?`,
      assistantText: null,
    });
    expect(preview?.userText).toBe(
      "Array[int](0) misses on a cold start. Comment: why *twice*? Where do __init__.py and math.ts cover this now?",
    );
  });
  it("keeps single tildes as the user message bubble shows them", () => {
    const preview = resolveTimelineMinimapPreview({
      id: "turn-1",
      rowIndex: 0,
      userText: "Deploy takes 2~3 days, review 4~5 days",
      assistantText: null,
    });
    expect(preview?.userText).toBe("Deploy takes 2~3 days, review 4~5 days");
  });
  it("leaves out a GitHub alert marker the message shows as the callout's label", () => {
    const preview = resolveTimelineMinimapPreview({
      id: "turn-1",
      rowIndex: 0,
      userText: "> [!NOTE]  \n> Run the tests first.",
      assistantText: "Done.\n\n> [!warning]\n> The cache is cold.\n\n> [!TIP] Keep this.",
    });
    expect(preview?.userText).toBe("Run the tests first.");
    expect(preview?.assistantText).toBe("Done. The cache is cold. [!TIP] Keep this.");
  });
  it("runs the text inside inline HTML together, as the reply shows it", () => {
    const preview = resolveTimelineMinimapPreview({
      id: "turn-1",
      rowIndex: 0,
      userText: null,
      assistantText: "Press <kbd><kbd>Ctrl</kbd>+<kbd>C</kbd></kbd>, then <b>`vp test`.</b>",
    });
    expect(preview?.assistantText).toBe("Press Ctrl+C, then vp test.");
  });
  it("previews Codex citations, follow-ups and templates as the chip and label they show", () => {
    const preview = resolveTimelineMinimapPreview({
      id: "turn-1",
      rowIndex: 0,
      userText:
        'Is <div class="x"> in :codex-file-citation{path="/repo/src/app.ts" line_range_start="12"} or `:codex-file-citation{path="/a.ts"}`?',
      assistantText:
        'See :codex-file-citation{path="/repo/src/app.ts" line_range_start="12"} and :codex-followup[**run** `vp test`]{prompt="Run the tests"}.\n\n::artifact-template{skill_name="artifact-template-hello-world" skill_directory="/skills/hello" display_name="Hello World" artifact_kind="document"}',
    });
    expect(preview?.userText).toBe(
      'Is <div class="x"> in app.ts or :codex-file-citation{path="/a.ts"}?',
    );
    expect(preview?.assistantText).toBe(
      "See app.ts and run vp test. Hello World (Document template)",
    );
  });

  it("runs the text inside u, mark and small together, as the reply shows it", () => {
    const preview = resolveTimelineMinimapPreview({
      id: "turn-1",
      rowIndex: 0,
      userText: null,
      assistantText: "<mark>**Note**: run</mark> <u>`vp test`.</u> <small>See *docs*.</small>",
    });
    expect(preview?.assistantText).toBe("Note: run vp test. See docs.");
  });

  it("runs the text inside a details summary together, as the reply shows it", () => {
    const preview = resolveTimelineMinimapPreview({
      id: "turn-1",
      rowIndex: 0,
      userText: null,
      assistantText:
        "<details>\n<summary>Test output (<code>vp test</code>)</summary>\n\nAll 12 tests passed.\n\n</details>",
    });
    expect(preview?.assistantText).toBe("Test output (vp test) All 12 tests passed.");
  });

  it("runs the text inside a definition list's terms and details together", () => {
    const preview = resolveTimelineMinimapPreview({
      id: "turn-1",
      rowIndex: 0,
      userText: null,
      assistantText:
        "<dl>\n<dt><code>--force</code>:</dt>\n<dd>Skips the <b>check</b>.</dd>\n</dl>",
    });
    expect(preview?.assistantText).toBe("--force: Skips the check.");
  });

  it("keeps paragraphs inside a definition's details apart", () => {
    const preview = resolveTimelineMinimapPreview({
      id: "turn-1",
      rowIndex: 0,
      userText: null,
      assistantText: "<dl><dt>Term</dt><dd><p>One.</p><p>Two.</p></dd></dl>",
    });
    expect(preview?.assistantText).toBe("Term One. Two.");
  });
});
