import { describe, expect, it } from "vitest";

import { SlackWebApiDeliveryChannel } from "../slack.web-api-delivery.channel.ts";
import { SlackWebhookDeliveryChannel } from "../slack.webhook-delivery.channel.ts";

const WEBHOOK = "https://hooks.slack.com/services/T000/B000/XXXX";

function postAnswered(answer: { status: number; body: string }): Promise<void> {
  return SlackWebApiDeliveryChannel.create({ request: async () => answer }).post({
    token: "xoxb-secret",
    channel: "C123",
    payload: { text: "A trace matched" },
    triggerName: "Thumbs down",
  });
}

describe("Slack rate limits", () => {
  describe("given a Slack automation Slack refuses for its rate limit", () => {
    /** @scenario "Slack's rate limit is marked as a wait on Slack's capacity" */
    it("marks an HTTP 429 from the Web API as rate limited", async () => {
      await expect(postAnswered({ status: 429, body: "" })).rejects.toMatchObject({
        retryable: true,
        rateLimited: true,
      });
    });

    /** @scenario "Slack's rate limit is marked as a wait on Slack's capacity" */
    it("marks the Web API's rate_limited code as rate limited", async () => {
      await expect(
        postAnswered({ status: 200, body: JSON.stringify({ ok: false, error: "rate_limited" }) }),
      ).rejects.toMatchObject({ retryable: true, rateLimited: true });
    });

    /** @scenario "Slack's rate limit is marked as a wait on Slack's capacity" */
    it("marks an incoming webhook answering 429 as rate limited", async () => {
      const adapter = SlackWebhookDeliveryChannel.create(() => ({
        send: () =>
          Promise.reject({
            code: "slack_webhook_http_error",
            original: { response: { status: 429, data: "rate_limited" } },
          }),
      }));

      await expect(
        adapter.deliverRendered({
          triggerWebhook: WEBHOOK,
          triggerName: "Quality Alert",
          payload: { text: "hi" },
        }),
      ).rejects.toMatchObject({ retryable: true, rateLimited: true });
    });

    /** @scenario "Slack's rate limit is marked as a wait on Slack's capacity" */
    it("leaves a Slack 5xx retryable but not rate limited", async () => {
      await expect(postAnswered({ status: 503, body: "" })).rejects.toMatchObject({
        retryable: true,
        rateLimited: false,
      });
    });
  });
});
