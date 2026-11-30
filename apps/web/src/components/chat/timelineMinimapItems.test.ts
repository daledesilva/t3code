import { describe, expect, it } from "vite-plus/test";
import { EnvironmentId, MessageId, ProviderInstanceId, RunId, ThreadId } from "@t3tools/contracts";
import { serializeAssistantCitation } from "@t3tools/shared/assistantCitations";
import {
  ATTACHMENT_ONLY_BOOTSTRAP_PROMPT,
  formatComposerContextReference,
  toComposerContextId,
} from "@t3tools/shared/composerContextReferences";

import { deriveTimelineMinimapItems, resolveTimelineMinimapPreview } from "./timelineMinimapItems";

describe("deriveTimelineMinimapItems", () => {
  it.each(["", "Ultrathink:\n"])(
    "omits bootstrap text from the minimap label and tooltip (%j)",
    (prefix) => {
      const at = "2026-10-01T00:00:00Z";
      const items = deriveTimelineMinimapItems([
        {
          kind: "message",
          id: "image-only",
          createdAt: at,
          showAssistantMeta: false,
          showAssistantCopyButton: false,
          assistantCopyStreaming: false,
          message: {
            id: MessageId.make("image-only"),
            role: "user",
            text: prefix + ATTACHMENT_ONLY_BOOTSTRAP_PROMPT,
            runId: null,
            streaming: false,
            createdAt: at,
            updatedAt: at,
          },
        },
      ]);
      expect(items).toEqual([{ id: "image-only", rowIndex: 0, userText: "", assistantText: null }]);
      expect(resolveTimelineMinimapPreview(items[0]!)?.userText).toBeNull();
    },
  );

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
  it("previews a thread autolink as prose, not its URL", () => {
    const preview = resolveTimelineMinimapPreview({
      id: "turn-1",
      rowIndex: 0,
      userText: null,
      assistantText:
        "Started <t3-thread://v2/env-1/thread-1> and [Fix CI](t3-thread://v2/env-1/t2).",
    });
    expect(preview?.assistantText).toBe("Started a thread and Fix CI.");
  });

  it("previews a quote, a context chip and a file link in the user's message as their text", () => {
    const quote = serializeAssistantCitation({
      version: 1,
      environmentId: EnvironmentId.make("env-1"),
      threadId: ThreadId.make("thread-1"),
      messageId: MessageId.make("assistant-1"),
      text: "The cache misses on a cold start.",
      start: 0,
      end: 33,
      prefix: "",
      suffix: "",
    });
    const file = formatComposerContextReference({
      kind: "file",
      contextId: toComposerContextId("readme"),
      label: "README.md",
    });
    const preview = resolveTimelineMinimapPreview({
      id: "turn-1",
      rowIndex: 0,
      userText: `${quote}\nWhere do ${file} and [math.ts](src/math.ts) cover this?`,
      assistantText: null,
    });
    expect(preview?.userText).toBe(
      "The cache misses on a cold start. Where do README.md and math.ts cover this?",
    );
  });

  it("runs a tight list item's inline text together, as in a paragraph", () => {
    const preview = resolveTimelineMinimapPreview({
      id: "turn-1",
      rowIndex: 0,
      userText: null,
      assistantText:
        "Done:\n\n- **Cache**: warm on start.\n- Run `vp test`, then [ship](https://example.com/ship).",
    });
    expect(preview?.assistantText).toBe("Done: Cache: warm on start. Run vp test, then ship.");
    const nested = resolveTimelineMinimapPreview({
      id: "turn-1",
      rowIndex: 0,
      userText: null,
      assistantText: "- **One**\n  - two\n\n  three\n- ```\n  four\n  ```",
    });
    expect(nested?.assistantText).toBe("One two three four");
  });

  it("leaves footnote markers and the footnote list out of the preview", () => {
    const preview = resolveTimelineMinimapPreview({
      id: "turn-1",
      rowIndex: 0,
      userText: null,
      assistantText: "Checked the cache first[^1] and it was stale.\n\n[^1]: Redis TTL is 60s.",
    });
    expect(preview?.assistantText).toBe("Checked the cache first and it was stale.");
  });

  it("does not split a surrogate pair at the preview slice boundary", () => {
    const linkStart = "[Build log](https://example.com/builds/1042/log?sig=";
    const linkEnd = ") ";
    const pad = "a".repeat(1_499 - linkStart.length - linkEnd.length);
    const preview = resolveTimelineMinimapPreview({
      id: "turn-1",
      rowIndex: 0,
      userText: `${linkStart}${pad}${linkEnd}🎉 the release build passed`,
      assistantText: null,
    });
    expect(preview?.userText).toBe("Build log");
  });
});
