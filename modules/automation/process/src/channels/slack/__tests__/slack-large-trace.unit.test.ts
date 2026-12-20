import type { SlackPayload } from "@langwatch/automation-contract";
import type { TraceRecord } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { SlackWebhookDeliveryChannel } from "../slack.webhook-delivery.channel.ts";

const WEBHOOK = "https://hooks.slack.com/services/T000/B000/XXXX";
const LARGE = "x".repeat(100_000);

function traceRecord(traceId: string): TraceRecord {
  return {
    trace_id: traceId,
    project_id: "project-1",
    metadata: {},
    timestamps: { started_at: 1, inserted_at: 1, updated_at: 1 },
    events: [],
    spans: [],
  };
}

function deliverLarge(
  send: (payload: SlackPayload) => Promise<void>,
  input: string = LARGE,
  events: TraceRecord["events"] = [],
): Promise<void> {
  return SlackWebhookDeliveryChannel.create(() => ({ send })).deliver({
    triggerWebhook: WEBHOOK,
    triggerData: Array.from({ length: 12 }, (_, index) => ({
      traceId: `trace-${index}`,
      input,
      output: LARGE,
      fullTrace: { ...traceRecord(`trace-${index}`), events },
    })),
    triggerName: "Quality Alert",
    projectSlug: "demo",
    triggerType: "WARNING",
    triggerMessage: "",
    baseHost: "https://app.langwatch.test",
  });
}

describe("Slack default message for large traces", () => {
  describe("given traces whose input and output are 100 KB each", () => {
    /** @scenario "A Slack default message about a large trace fits what Slack accepts" */
    it("cuts each value to 200 characters and keeps the message under Slack's limit", async () => {
      const sent: SlackPayload[] = [];

      await deliverLarge(async (payload) => void sent.push(payload));

      const text = sent[0] && "text" in sent[0] ? (sent[0].text ?? "") : "";
      expect(text.length).toBeLessThan(40_000);
      expect(text).toContain(`*Input:* ${"x".repeat(200)}…`);
      expect(text).not.toContain("x".repeat(201));
    });

    /** @scenario "A Slack default message about a large trace fits what Slack accepts" */
    it("never cuts an emoji in half at the 200-character mark", async () => {
      const sent: SlackPayload[] = [];

      await deliverLarge(
        async (payload) => void sent.push(payload),
        `${"x".repeat(199)}😀${LARGE}`,
      );

      const text = sent[0] && "text" in sent[0] ? (sent[0].text ?? "") : "";
      expect(text).toContain(`*Input:* ${"x".repeat(199)}…`);
      expect(text).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
    });
  });

  describe("given traces whose event details add up past Slack's limit", () => {
    /** @scenario "A Slack default message about a large trace fits what Slack accepts" */
    it("drops whole traces from the end and says how many it left out", async () => {
      const sent: SlackPayload[] = [];
      const details = Object.fromEntries(
        Array.from({ length: 20 }, (_, index) => [`detail_${index}`, "v".repeat(200)]),
      );
      const events = Array.from({ length: 5 }, (_, index) => ({
        event_id: `event-${index}`,
        event_type: "score",
        project_id: "project-1",
        metrics: {},
        event_details: details,
        trace_id: "trace",
        timestamps: { started_at: 1, inserted_at: 1, updated_at: 1 },
      }));

      await deliverLarge(async (payload) => void sent.push(payload), LARGE, events);

      const text = sent[0] && "text" in sent[0] ? (sent[0].text ?? "") : "";
      expect(text.length).toBeLessThanOrEqual(39_000);
      const [, left] = /…and (\d+) more traces$/.exec(text) ?? [];
      expect(Number(left) + (text.match(/\|trace-\d+>/g) ?? []).length).toBe(12);
      expect(text).toContain("|trace-0>");
    });
  });

  describe("given a Slack incoming webhook that answers HTTP 400", () => {
    /** @scenario "A Slack webhook refusal names the HTTP status Slack answered" */
    it("names the status in the dispatch error and does not retry it", async () => {
      const refused = {
        code: "slack_webhook_http_error",
        original: { response: { status: 400, data: "invalid_blocks" } },
      };

      await expect(deliverLarge(() => Promise.reject(refused))).rejects.toMatchObject({
        message: expect.stringContaining("HTTP 400"),
        retryable: false,
      });
    });
  });
});
