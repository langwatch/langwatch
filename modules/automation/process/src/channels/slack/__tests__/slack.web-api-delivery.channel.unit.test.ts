/**
 * The bot connection's delivery leg: only `chat.postMessage` (not a
 * webhook) renders chart, table and alert blocks. This suite pins the
 * call carrying the customer's token: destination, payload, and retries.
 */
import type { SlackPayload } from "@langwatch/automation-contract";
import { DispatchError } from "@langwatch/eventing";
import { describe, expect, it } from "vitest";

import {
  SlackWebApiDeliveryChannel,
  type SlackApiTransport,
} from "../slack.web-api-delivery.channel.ts";

const PAYLOAD = {
  text: "A trace matched",
  blocks: [
    { type: "section", text: { type: "mrkdwn", text: "A trace matched" } },
    { type: "image", image_url: "https://langwatch.test/chart.png", alt_text: "chart" },
  ],
} satisfies SlackPayload;

type TransportAnswer = Awaited<ReturnType<SlackApiTransport["request"]>>;

function transportAnswering(answer: TransportAnswer | (() => TransportAnswer)) {
  const requests: Parameters<SlackApiTransport["request"]>[0][] = [];

  const transport: SlackApiTransport = {
    request: async (input) => {
      requests.push(input);
      return typeof answer === "function" ? answer() : answer;
    },
  };

  return { transport, requests };
}

function post(transport: SlackApiTransport): Promise<void> {
  return SlackWebApiDeliveryChannel.create(transport).post({
    token: "xoxb-secret",
    channel: "C123",
    payload: PAYLOAD,
    triggerName: "Thumbs down",
  });
}

describe("SlackWebApiDeliveryChannel.post", () => {
  describe("given a Slack automation configured with a bot token and a channel", () => {
    describe("when it fires", () => {
      /** @scenario "An automation delivers through a Slack bot connection" */
      it("posts the message to that channel through the Slack Web API", async () => {
        const { transport, requests } = transportAnswering({
          status: 200,
          body: JSON.stringify({ ok: true }),
        });

        await expect(post(transport)).resolves.toBeUndefined();

        expect(requests).toHaveLength(1);
        expect(requests[0]!.url).toBe("https://slack.com/api/chat.postMessage");
        expect(requests[0]!.method).toBe("POST");
        expect(requests[0]!.headers.Authorization).toBe("Bearer xoxb-secret");
        expect(JSON.parse(requests[0]!.body)).toMatchObject({
          channel: "C123",
          blocks: PAYLOAD.blocks,
        });
      });

      /** @scenario "An automation delivers through a Slack bot connection" */
      it("sends the newer blocks as authored rather than degrading them", async () => {
        const { transport, requests } = transportAnswering({
          status: 200,
          body: JSON.stringify({ ok: true }),
        });

        await post(transport);

        const sent = JSON.parse(requests[0]!.body) as { blocks: { type: string }[] };
        expect(sent.blocks.map(({ type }) => type)).toEqual(["section", "image"]);
      });
    });

    describe("when Slack rate-limits the send", () => {
      /** @scenario "An automation delivers through a Slack bot connection" */
      it("fails retryably, so the message is sent rather than dropped", async () => {
        const { transport } = transportAnswering({
          status: 200,
          body: JSON.stringify({ ok: false, error: "rate_limited" }),
        });

        await expect(post(transport)).rejects.toMatchObject({ retryable: true });
        await expect(post(transport)).rejects.toBeInstanceOf(DispatchError);
      });
    });

    describe("when Slack answers HTTP 429 with a Retry-After header", () => {
      /** @scenario "Retry-After is honored" */
      it("fails retryably with retryAfterMs set from the header", async () => {
        const { transport } = transportAnswering({ status: 429, body: "", retryAfter: "7" });
        const error = await post(transport).catch((caught: unknown) => caught);
        expect(error).toBeInstanceOf(DispatchError);
        expect(error).toMatchObject({ retryable: true, retryAfterMs: 7_000 });
      });
    });

    describe("when Slack answers HTTP 429 without a Retry-After header", () => {
      /** @scenario "A 429 without Retry-After still retries" */
      it("fails retryably with no retryAfterMs", async () => {
        const { transport } = transportAnswering({ status: 429, body: "", retryAfter: null });
        const error = await post(transport).catch((caught: unknown) => caught);
        expect(error).toBeInstanceOf(DispatchError);
        expect(error).toMatchObject({ retryable: true, retryAfterMs: undefined });
      });
    });

    describe("when Slack refuses the token", () => {
      /** @scenario "An automation delivers through a Slack bot connection" */
      it("fails permanently, because no retry can fix a misconfiguration", async () => {
        const { transport } = transportAnswering({
          status: 200,
          body: JSON.stringify({ ok: false, error: "invalid_auth" }),
        });

        await expect(post(transport)).rejects.toMatchObject({ retryable: false });
      });
    });
  });
});

describe("SlackWebApiDeliveryChannel.list", () => {
  describe("given a bot token Slack accepts", () => {
    describe("when the channel picker asks for its channels", () => {
      /** @scenario "The Slack channel picker lists a bot connection's channels" */
      it("offers the channels conversations.list returns, sorted by name", async () => {
        const { transport, requests } = transportAnswering({
          status: 200,
          body: JSON.stringify({
            ok: true,
            channels: [
              { id: "C2", name: "zeta", is_private: true },
              { id: "C1", name: "alerts" },
            ],
          }),
        });

        const listing = await SlackWebApiDeliveryChannel.create(transport).list("xoxb-secret");

        expect(listing).toEqual({
          channels: [
            { id: "C1", name: "alerts", isPrivate: false },
            { id: "C2", name: "zeta", isPrivate: true },
          ],
          error: null,
          gaps: [],
        });
        expect(requests[0]?.url).toBe("https://slack.com/api/conversations.list");
        expect(requests[0]?.headers.Authorization).toBe("Bearer xoxb-secret");
      });
    });
  });

  describe("given a bot token Slack refuses", () => {
    describe("when the channel picker asks for its channels", () => {
      /** @scenario "The Slack channel picker names the error when Slack refuses the token" */
      it("offers no channels and carries Slack's error code", async () => {
        const { transport } = transportAnswering({
          status: 200,
          body: JSON.stringify({ ok: false, error: "invalid_auth" }),
        });

        await expect(
          SlackWebApiDeliveryChannel.create(transport).list("xoxb-revoked"),
        ).resolves.toEqual({ channels: [], error: "invalid_auth", gaps: [] });
      });
    });
  });
});
