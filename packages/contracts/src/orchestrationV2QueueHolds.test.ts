import { describe, expect, it } from "@effect/vitest";

import {
  ORCHESTRATION_V2_QUEUE_HOLD_RULES,
  orchestrationV2RunHoldReasons,
  orchestrationV2RunPausesQueue,
} from "./orchestrationV2.ts";

describe("queue hold rules", () => {
  it("reads a legacy held run as a stop", () => {
    expect(orchestrationV2RunHoldReasons({ queueHeld: true })).toEqual(["stop"]);
    expect(orchestrationV2RunPausesQueue({ queueHeld: true })).toBe(true);
  });

  it("does not pause the queue for a run without holds", () => {
    expect(orchestrationV2RunHoldReasons({})).toEqual([]);
    expect(orchestrationV2RunPausesQueue({ queueHeld: false })).toBe(false);
  });

  it("pauses the queue only for reasons whose rule says so", () => {
    for (const [reason, rule] of Object.entries(ORCHESTRATION_V2_QUEUE_HOLD_RULES)) {
      expect(
        orchestrationV2RunPausesQueue({
          queueHeld: true,
          queueHoldReasons: [reason as keyof typeof ORCHESTRATION_V2_QUEUE_HOLD_RULES],
        }),
      ).toBe(rule.pausesQueue);
    }
  });
});
