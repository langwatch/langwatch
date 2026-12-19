/** @vitest-environment node */
import { TRIGGER_NOTIFY_DAILY_CEILING } from "@langwatch/automation-contract";
import { Temporal } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import {
  createSettlementFixture,
  settlementContext,
  settlementSummary,
  settlementTrace,
  settlementTrigger,
} from "../../__tests__/fixtures/settlement.fixtures.ts";

const NOW = Temporal.Instant.from("2026-01-01T00:00:00.000Z");
const LONG_MESSAGE = "m".repeat(100_000);
const WEBHOOK = "https://hooks.slack.com/services/T1/B1/secret";

async function digestPastCeiling(slackTemplate: string | null, traceIds = ["trace-1", "trace-2"]) {
  const fixture = createSettlementFixture(
    settlementTrigger("SEND_SLACK_MESSAGE", {
      message: LONG_MESSAGE,
      actionParams: { slackWebhook: WEBHOOK },
      templates: {
        slackTemplateType: "string",
        slackTemplate,
        emailSubjectTemplate: null,
        emailBodyTemplate: null,
      },
    }),
  );
  for (const traceId of traceIds) {
    fixture.traces.summaries.set(traceId, settlementSummary(traceId));
    fixture.traces.records.set(traceId, settlementTrace(traceId));
  }
  for (let index = 0; index < TRIGGER_NOTIFY_DAILY_CEILING - (traceIds.length - 1); index++) {
    await fixture.notifyCaps.consumeSlot({
      projectId: "project-1",
      triggerId: "trigger-1",
      now: NOW,
      dedupKey: `earlier-${index}`,
    });
  }
  await fixture.service.notifyDigest(
    { triggerId: "trigger-1", traceIds, boundary: 1_000 },
    settlementContext(),
  );
  return JSON.stringify(fixture.delivery.slackWebhooks[0]?.payload);
}

describe("the configured message on a Slack digest past the ceiling", () => {
  describe("given no custom template and a 100,000-character message", () => {
    /** @scenario "A long configured message on a default digest stays under Slack's limit" */
    it("sends at most 3,000 characters of the message", async () => {
      const sent = await digestPastCeiling(null);

      expect(sent).toContain(`${"m".repeat(3_000)}…`);
      expect(sent).not.toContain("m".repeat(3_001));
    });
  });

  describe("given a default digest that would list 30 matches", () => {
    /** @scenario "A default Slack digest lists at most ten matches and counts the rest" */
    it("lists ten and counts the other twenty with the unlisted ones", async () => {
      const traceIds = Array.from({ length: 31 }, (_, index) => `trace-${index + 1}`);

      const sent = await digestPastCeiling(null, traceIds);

      expect(sent.match(/View trace/g)).toHaveLength(10);
      expect(sent).toContain("21 more matches");
    });
  });

  describe("given a custom template that shows the message", () => {
    it("renders the whole message as the author asked", async () => {
      const sent = await digestPastCeiling("{{ message }}");

      expect(sent).toContain(LONG_MESSAGE);
    });
  });
});
