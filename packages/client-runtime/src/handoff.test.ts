import {
  ProviderInstanceId,
  RunId,
  type OrchestrationV2ThreadProjection,
  type ServerProvider,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import {
  areModelSelectionsVisiblyEqual,
  resolveComposerContextImplication,
  resolveModelSwitchChange,
  resolvePendingHandoff,
  resolvePrecedingRunModelSelection,
  resolveQueuedRunSelectionDiffs,
  type HandoffTimelineRun,
} from "./handoff.ts";

const from = ProviderInstanceId.make("codex_personal");
const to = ProviderInstanceId.make("claudeAgent");
const run = (
  id: string,
  ordinal: number,
  instanceId: ProviderInstanceId,
  model: string,
): HandoffTimelineRun => ({
  id: RunId.make(id),
  ordinal,
  providerInstanceId: instanceId,
  modelSelection: { instanceId, model },
});

const projection = {
  runs: [
    {
      ...run("source", 1, from, "source"),
      status: "completed",
      contextHandoffId: null,
      startedAt: "2026-10-11T00:00:00Z",
    },
  ],
  visibleTurnItems: [{ item: { type: "user_message" } }],
} as unknown as OrchestrationV2ThreadProjection;

describe("pending context handoff", () => {
  it("appears on selection, updates the destination, and disappears on returning", () => {
    expect(resolvePendingHandoff(projection, { instanceId: to, model: "first" }, [])).toEqual({
      from: [{ instanceId: from, model: "source" }],
      to: { instanceId: to, model: "first" },
    });
    expect(
      resolvePendingHandoff(projection, { instanceId: to, model: "second" }, [])?.to.model,
    ).toBe("second");
    expect(resolvePendingHandoff(projection, { instanceId: from, model: "source" }, [])).toBeNull();
    expect(resolvePendingHandoff(projection, { instanceId: from, model: "other" }, [])).toBeNull();
  });

  it("is none for a fresh session until its run starts", () => {
    const selection = { instanceId: to, model: "first" };
    // Armed by /clear, before the send.
    expect(resolvePendingHandoff(projection, selection, [], true)).toBeNull();
    const fresh = {
      ...run("fresh", 2, to, "first"),
      status: "starting",
      contextHandoffId: null,
      startedAt: null,
      freshContext: true,
    };
    const sent = {
      ...projection,
      runs: [...projection.runs, fresh],
    } as unknown as typeof projection;
    expect(resolvePendingHandoff(sent, selection, [])).toBeNull();
    // Cancelled before it started, it sent nothing, so the old conversation is still handed off.
    const cancelled = {
      ...projection,
      runs: [...projection.runs, { ...fresh, status: "cancelled" }],
    } as unknown as typeof projection;
    expect(resolvePendingHandoff(cancelled, selection, [])?.from).toEqual([
      { instanceId: from, model: "source" },
    ]);
    // A scheduled task's fresh run leaves the thread's conversation to hand off.
    const scheduled = {
      runs: sent.runs,
      visibleTurnItems: [
        ...projection.visibleTurnItems,
        { item: { type: "user_message", runId: fresh.id, scheduledTaskId: "task" } },
      ],
    } as unknown as typeof projection;
    expect(resolvePendingHandoff(scheduled, selection, [])?.from).toEqual([
      { instanceId: from, model: "source" },
    ]);
    // Once it starts, a switch away from it hands its conversation off as usual.
    const started = {
      ...projection,
      runs: [...projection.runs, { ...fresh, startedAt: "2026-10-11T00:01:00Z" }],
    } as unknown as typeof projection;
    expect(resolvePendingHandoff(started, { instanceId: from, model: "source" }, [])?.from).toEqual(
      [{ instanceId: to, model: "first" }],
    );
  });

  it("compares against the tail of the queue when afterQueue is set", () => {
    const withQueue = {
      ...projection,
      runs: [
        ...projection.runs,
        {
          ...projection.runs[0]!,
          ...run("queued-1", 2, from, "source"),
          status: "queued" as const,
          queuePosition: 1,
          startedAt: null,
          userMessageId: "msg:1",
        },
        {
          ...projection.runs[0]!,
          ...run("queued-2", 3, to, "destination"),
          status: "queued" as const,
          queuePosition: 2,
          startedAt: null,
          userMessageId: "msg:2",
        },
      ],
    } as unknown as OrchestrationV2ThreadProjection;

    // Composer matches queue tail (to): no duplicate pending handoff below the queue.
    expect(
      resolvePendingHandoff(withQueue, { instanceId: to, model: "destination" }, [], false, {
        afterQueue: true,
      }),
    ).toBeNull();
    // Composer returns to `from`: pending handoff compares against queue tail (`to`).
    expect(
      resolvePendingHandoff(withQueue, { instanceId: from, model: "source" }, [], false, {
        afterQueue: true,
      }),
    ).toEqual({
      from: [{ instanceId: to, model: "destination" }],
      to: { instanceId: from, model: "source" },
    });
  });
});

describe("queued run selection diffs", () => {
  const codex = ProviderInstanceId.make("codex_personal");
  const claude = ProviderInstanceId.make("claudeAgent");
  const codexAlt = ProviderInstanceId.make("codex_work");
  const providers = [
    {
      instanceId: codex,
      driver: "codex",
      continuation: { groupKey: "codex-shared" },
      models: [
        {
          slug: "gpt-5.4",
          name: "GPT-5.4",
          capabilities: {
            optionDescriptors: [
              {
                id: "reasoningEffort",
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
        {
          slug: "gpt-5.4-mini",
          name: "GPT-5.4 Mini",
          capabilities: {
            optionDescriptors: [
              {
                id: "reasoningEffort",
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
      instanceId: codexAlt,
      driver: "codex",
      continuation: { groupKey: "codex-shared" },
      models: [{ slug: "gpt-5.4", name: "GPT-5.4", capabilities: null }],
    },
    {
      instanceId: claude,
      driver: "claudeAgent",
      models: [
        {
          slug: "claude-opus-4-6",
          name: "Claude Opus 4.6",
          capabilities: {
            optionDescriptors: [
              {
                id: "effort",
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
        {
          slug: "gpt-5.4",
          name: "GPT-5.4",
          capabilities: null,
        },
      ],
    },
  ] as unknown as ServerProvider[];

  const baseProjection = {
    thread: { modelSelection: { instanceId: codex, model: "gpt-5.4" } },
    runs: [
      {
        ...run("active", 1, codex, "gpt-5.4"),
        status: "running",
        startedAt: "2026-10-11T00:00:00Z",
        contextHandoffId: null,
      },
    ],
    providerThreads: [{ providerInstanceId: codex, nativeThreadRef: { nativeId: "native:1" } }],
  } as unknown as OrchestrationV2ThreadProjection;

  it("shows only what changed and hides context implications when there are none", () => {
    const diffs = resolveQueuedRunSelectionDiffs(
      baseProjection,
      [
        // Identical to active run: no badge.
        { run: { modelSelection: { instanceId: codex, model: "gpt-5.4" } } },
        // Same model, thinking level changed: only effort, no context implication.
        {
          run: {
            modelSelection: {
              instanceId: codex,
              model: "gpt-5.4",
              options: [{ id: "reasoningEffort", value: "high" }],
            },
          },
        },
        // Same provider & thinking level, model changed: only model, no context implication.
        {
          run: {
            modelSelection: {
              instanceId: codex,
              model: "gpt-5.4-mini",
              options: [{ id: "reasoningEffort", value: "high" }],
            },
          },
        },
      ],
      providers,
    );

    expect(diffs[0]).toBeNull();
    expect(diffs[1]).toMatchObject({
      providerChanged: false,
      modelChanged: false,
      effortLabel: "High",
      speedLabel: null,
      contextImplication: null,
    });
    expect(diffs[2]).toMatchObject({
      providerChanged: false,
      modelChanged: true,
      effortLabel: null,
      speedLabel: null,
      contextImplication: null,
    });
  });

  it("shows provider-only change for same model across providers and tracks full vs delta handoff", () => {
    const diffs = resolveQueuedRunSelectionDiffs(
      baseProjection,
      [
        // Same model, different provider (first time on claude): provider icon only + full_handoff.
        { run: { modelSelection: { instanceId: claude, model: "gpt-5.4" } } },
        // Return to codex (already visited): delta_handoff.
        { run: { modelSelection: { instanceId: codex, model: "gpt-5.4" } } },
        // Switch back to claude (now visited via item 0): delta_handoff + model + effort.
        {
          run: {
            modelSelection: {
              instanceId: claude,
              model: "claude-opus-4-6",
              options: [{ id: "effort", value: "high" }],
            },
          },
        },
      ],
      providers,
    );

    expect(diffs[0]).toMatchObject({
      providerChanged: true,
      modelChanged: false,
      effortLabel: null,
      contextImplication: { kind: "full_handoff" },
    });
    expect(diffs[1]).toMatchObject({
      providerChanged: true,
      modelChanged: false,
      contextImplication: { kind: "delta_handoff" },
    });
    expect(diffs[2]).toMatchObject({
      providerChanged: true,
      modelChanged: true,
      effortLabel: "High",
      contextImplication: { kind: "delta_handoff" },
    });
  });

  it("omits context implications for same-continuation account switches and flags fresh sessions", () => {
    const diffs = resolveQueuedRunSelectionDiffs(
      baseProjection,
      [
        { run: { modelSelection: { instanceId: codexAlt, model: "gpt-5.4" } } },
        { run: { modelSelection: { instanceId: codexAlt, model: "gpt-5.4" }, freshContext: true } },
      ],
      providers,
    );

    expect(diffs[0]).toMatchObject({
      providerChanged: true,
      modelChanged: false,
      contextImplication: null,
    });
    expect(diffs[1]).toMatchObject({
      providerChanged: false,
      modelChanged: false,
      contextImplication: { kind: "fresh_session" },
    });
  });

  it("resolves composer context implications after the queue and while editing a queued prompt", () => {
    const q1Id = RunId.make("q1");
    const q2Id = RunId.make("q2");
    const projection = {
      thread: { modelSelection: { instanceId: from, model: "gpt-5.4" } },
      visibleTurnItems: [{ id: "row-1" }],
      providerThreads: [{ providerInstanceId: from, nativeThreadRef: "native-codex" }],
      runs: [
        {
          id: RunId.make("active"),
          ordinal: 1,
          status: "running",
          startedAt: "2026-01-01T00:00:00.000Z",
          contextHandoffId: null,
          providerInstanceId: from,
          modelSelection: { instanceId: from, model: "gpt-5.4" },
          userMessageId: "m-active",
        },
        {
          id: q1Id,
          ordinal: 2,
          queuePosition: 1,
          status: "queued",
          startedAt: null,
          contextHandoffId: null,
          providerInstanceId: to,
          modelSelection: { instanceId: to, model: "claude-opus-4-6" },
          userMessageId: "m-q1",
        },
        {
          id: q2Id,
          ordinal: 3,
          queuePosition: 2,
          status: "queued",
          startedAt: null,
          contextHandoffId: null,
          providerInstanceId: from,
          modelSelection: { instanceId: from, model: "gpt-5.4" },
          userMessageId: "m-q2",
        },
      ],
      messages: [],
    } as unknown as OrchestrationV2ThreadProjection;

    // After the queue (tail is `from`), switching back to `to` (visited by q1) is a delta handoff.
    expect(
      resolveComposerContextImplication(
        projection,
        { instanceId: to, model: "claude-sonnet-4-6" },
        [],
      ),
    ).toEqual({
      kind: "delta_handoff",
      from: { instanceId: from, model: "gpt-5.4" },
      to: { instanceId: to, model: "claude-sonnet-4-6" },
    });

    // Staying on the tail's provider has no context implication.
    expect(
      resolveComposerContextImplication(
        projection,
        { instanceId: from, model: "gpt-5.4-mini" },
        [],
      ),
    ).toBeNull();

    // Fresh session armed (/clear) reports fresh_session even on the same provider.
    expect(
      resolveComposerContextImplication(projection, { instanceId: from, model: "gpt-5.4" }, [], {
        freshSessionPending: true,
      }),
    ).toEqual({
      kind: "fresh_session",
      from: { instanceId: from, model: "gpt-5.4" },
      to: { instanceId: from, model: "gpt-5.4" },
    });

    // Editing q1 compares against the active run (before q1), so switching to `to` is a full handoff.
    expect(
      resolveComposerContextImplication(
        projection,
        { instanceId: to, model: "claude-opus-4-6" },
        [],
        { editingRunId: q1Id },
      ),
    ).toEqual({
      kind: "full_handoff",
      from: { instanceId: from, model: "gpt-5.4" },
      to: { instanceId: to, model: "claude-opus-4-6" },
    });

    // Preceding model selection resolves queue tail normally, or the item immediately above an edited run.
    expect(resolvePrecedingRunModelSelection(projection)).toEqual({
      instanceId: from,
      model: "gpt-5.4",
    });
    expect(resolvePrecedingRunModelSelection(projection, { editingRunId: q2Id })).toEqual({
      instanceId: to,
      model: "claude-opus-4-6",
    });
    expect(resolvePrecedingRunModelSelection(projection, { editingRunId: q1Id })).toEqual({
      instanceId: from,
      model: "gpt-5.4",
    });
    expect(resolvePrecedingRunModelSelection({ ...projection, visibleTurnItems: [] })).toBeNull();
  });

  it("omits handoff on the first queued run when no prior conversation has executed", () => {
    const q1Id = RunId.make("q1");
    const q2Id = RunId.make("q2");
    const unstartedProjection = {
      thread: { modelSelection: { instanceId: claude, model: "claude-opus-4-6" } },
      providerThreads: [],
      // Follow-on threads retain a local user_message row for the unstarted first queued run.
      visibleTurnItems: [
        {
          visibility: "local",
          item: { type: "user_message", runId: q1Id },
        },
      ],
      runs: [
        {
          id: q1Id,
          ordinal: 1,
          queuePosition: 1,
          status: "queued",
          startedAt: null,
          contextHandoffId: null,
          providerInstanceId: codex,
          modelSelection: { instanceId: codex, model: "gpt-5.4" },
          userMessageId: "m-q1",
        },
        {
          id: q2Id,
          ordinal: 2,
          queuePosition: 2,
          status: "queued",
          startedAt: null,
          contextHandoffId: null,
          providerInstanceId: claude,
          modelSelection: { instanceId: claude, model: "claude-opus-4-6" },
          userMessageId: "m-q2",
        },
      ],
      messages: [],
    } as unknown as OrchestrationV2ThreadProjection;

    const diffs = resolveQueuedRunSelectionDiffs(
      unstartedProjection,
      [
        { run: { modelSelection: { instanceId: codex, model: "gpt-5.4" } } },
        { run: { modelSelection: { instanceId: claude, model: "claude-opus-4-6" } } },
        { run: { modelSelection: { instanceId: codex, model: "gpt-5.4" } } },
      ],
      providers,
    );

    // First queued run keeps its provider/model diff badge against the thread default, but has no handoff.
    expect(diffs[0]).toMatchObject({
      providerChanged: true,
      modelChanged: true,
      contextImplication: null,
    });
    // Second queued run hands off from q1 (codex) to claude (never executed before -> full_handoff).
    expect(diffs[1]).toMatchObject({
      providerChanged: true,
      modelChanged: true,
      contextImplication: {
        kind: "full_handoff",
        from: { instanceId: codex, model: "gpt-5.4" },
        to: { instanceId: claude, model: "claude-opus-4-6" },
      },
    });
    // Returning to codex after q1+q2 is a delta handoff.
    expect(diffs[2]).toMatchObject({
      providerChanged: true,
      modelChanged: true,
      contextImplication: { kind: "delta_handoff" },
    });

    // Editing q1 has no preceding conversation and no handoff.
    expect(
      resolveComposerContextImplication(
        unstartedProjection,
        { instanceId: codex, model: "gpt-5.4" },
        providers,
        { editingRunId: q1Id },
      ),
    ).toBeNull();
    expect(
      resolvePrecedingRunModelSelection(unstartedProjection, { editingRunId: q1Id }),
    ).toBeNull();

    // Editing q2 compares against q1 (codex), so claude is a full handoff.
    expect(
      resolveComposerContextImplication(
        unstartedProjection,
        { instanceId: claude, model: "claude-opus-4-6" },
        providers,
        { editingRunId: q2Id },
      ),
    ).toEqual({
      kind: "full_handoff",
      from: { instanceId: codex, model: "gpt-5.4" },
      to: { instanceId: claude, model: "claude-opus-4-6" },
    });
  });

  it("keeps handoff on the first queued run of a forked thread with inherited history", () => {
    const q1Id = RunId.make("q1");
    const forkedProjection = {
      thread: { modelSelection: { instanceId: claude, model: "claude-opus-4-6" } },
      providerThreads: [],
      visibleTurnItems: [
        {
          visibility: "inherited",
          item: { type: "user_message", runId: RunId.make("parent-run-1") },
        },
      ],
      runs: [
        {
          id: q1Id,
          ordinal: 1,
          queuePosition: 1,
          status: "queued",
          startedAt: null,
          contextHandoffId: null,
          providerInstanceId: codex,
          modelSelection: { instanceId: codex, model: "gpt-5.4" },
          userMessageId: "m-q1",
        },
      ],
      messages: [],
    } as unknown as OrchestrationV2ThreadProjection;

    const diffs = resolveQueuedRunSelectionDiffs(
      forkedProjection,
      [{ run: { modelSelection: { instanceId: codex, model: "gpt-5.4" } } }],
      providers,
    );

    expect(diffs[0]).toMatchObject({
      providerChanged: true,
      contextImplication: {
        kind: "full_handoff",
        from: { instanceId: claude, model: "claude-opus-4-6" },
        to: { instanceId: codex, model: "gpt-5.4" },
      },
    });
  });

  it("treats omitted default model options as visibly equal to explicit defaults", () => {
    expect(
      areModelSelectionsVisiblyEqual(
        { instanceId: codex, model: "gpt-5.4" },
        {
          instanceId: codex,
          model: "gpt-5.4",
          options: [{ id: "reasoningEffort", value: "medium" }],
        },
        providers,
      ),
    ).toBe(true);
    expect(
      areModelSelectionsVisiblyEqual(
        { instanceId: codex, model: "gpt-5.4" },
        {
          instanceId: codex,
          model: "gpt-5.4",
          options: [{ id: "reasoningEffort", value: "high" }],
        },
        providers,
      ),
    ).toBe(false);
    expect(
      areModelSelectionsVisiblyEqual(
        { instanceId: codex, model: "gpt-5.4" },
        { instanceId: claude, model: "claude-opus-4-6" },
        providers,
      ),
    ).toBe(false);
  });
});

describe("model switch change", () => {
  const selection = (model: string, options?: Record<string, string>) => ({
    instanceId: from,
    model,
    ...(options === undefined
      ? {}
      : { options: Object.entries(options).map(([id, value]) => ({ id, value })) }),
  });
  const providers = [
    {
      instanceId: from,
      models: ["gpt", "mini"].map((slug) => ({
        slug,
        capabilities: {
          optionDescriptors: [
            { id: "serviceTier", type: "select", options: [{ id: "fast", label: "Fast" }] },
            {
              id: "thought_level",
              type: "select",
              role: "reasoning",
              options: [
                { id: "medium", label: "Medium", isDefault: true },
                { id: "high", label: "High" },
              ],
            },
          ],
        },
      })),
    },
  ] as unknown as ServerProvider[];

  it("shows only what changed, reading an unset effort as the default", () => {
    expect(
      resolveModelSwitchChange(
        { from: selection("gpt"), to: selection("gpt", { thought_level: "high" }) },
        providers,
      ),
    ).toEqual({ modelChanged: false, effort: { from: "Medium", to: "High" } });
    expect(
      resolveModelSwitchChange({ from: selection("gpt"), to: selection("mini") }, providers),
    ).toEqual({ modelChanged: true, effort: null });
  });

  it("labels the default variant sentinel when the catalog lacks the model", () => {
    expect(
      resolveModelSwitchChange(
        {
          from: selection("retired", { variant: "t3:default" }),
          to: selection("retired", { variant: "high" }),
        },
        providers,
      ),
    ).toEqual({ modelChanged: false, effort: { from: "Default", to: "high" } });
  });
});
