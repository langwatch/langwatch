/** @vitest-environment node */
import { describe, expect, it } from "vitest";

import {
  createSettlementFixture,
  settlementContext,
  settlementTrigger,
} from "../../__tests__/fixtures/settlement.fixtures.ts";
import { followUpMonitor } from "../../__tests__/testing.ts";

/** @see modules/automation/specs/trigger-follow-up-lifecycle.feature */
function fixture(action: "SEND_WEBHOOK" | "ADD_LABEL") {
  return createSettlementFixture(
    settlementTrigger(action, {
      monitorId: "monitor-1",
      actionParams:
        action === "SEND_WEBHOOK"
          ? { url: "https://example.com/hook", method: "POST" }
          : { label: "needs-review" },
    }),
  );
}

const DIGEST = { triggerId: "trigger-1", traceIds: ["trace-1"], boundary: 1_000 };
const PERSIST = { triggerId: "trigger-1", traceIds: ["trace-1"] };

describe("settlement rechecks the evaluation a trigger follows up on at send time", () => {
  /** @scenario "Settlement skips a match whose evaluation was deleted or paused since it matched" */
  it("sends nothing when the evaluation is paused", async () => {
    const notify = fixture("SEND_WEBHOOK");
    notify.monitors.push(followUpMonitor({ id: "monitor-1", enabled: false }));
    const persist = fixture("ADD_LABEL");
    persist.monitors.push(followUpMonitor({ id: "monitor-1", enabled: false }));

    await notify.service.notifyDigest(DIGEST, settlementContext());
    await persist.service.persistMatch(PERSIST, settlementContext());

    expect(notify.delivery.webhooks).toEqual([]);
    expect(persist.writer.labelWrites).toEqual([]);
  });

  /** @scenario "Settlement skips a match whose evaluation was deleted or paused since it matched" */
  it("sends nothing when the evaluation is gone", async () => {
    const notify = fixture("SEND_WEBHOOK");

    await notify.service.notifyDigest(DIGEST, settlementContext());

    expect(notify.delivery.webhooks).toEqual([]);
    expect(notify.automation.claims).toEqual([]);
  });

  it("sends as before while the evaluation runs", async () => {
    const notify = fixture("SEND_WEBHOOK");
    notify.monitors.push(followUpMonitor({ id: "monitor-1" }));
    const persist = fixture("ADD_LABEL");
    persist.monitors.push(followUpMonitor({ id: "monitor-1" }));

    await notify.service.notifyDigest(DIGEST, settlementContext());
    await persist.service.persistMatch(PERSIST, settlementContext());

    expect(notify.delivery.webhooks).toHaveLength(1);
    expect(persist.writer.labelWrites).toHaveLength(1);
  });
});
