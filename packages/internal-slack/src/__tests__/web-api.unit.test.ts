import { describe, expect, it, vi } from "vitest";

import { SlackWebApiClient, type SlackWebApiFetch } from "../web-api.ts";

const respond = (...bodies: unknown[]) => {
  const queue = [...bodies];
  return vi.fn<SlackWebApiFetch>(async () => Response.json(queue.shift() ?? { ok: true }));
};
const clientOver = (send: SlackWebApiFetch) =>
  SlackWebApiClient.create({
    token: "xoxb-test",
    apiBase: "https://slack.test/api//",
    fetch: send,
  });

describe("SlackWebApiClient", () => {
  describe("when posting a message", () => {
    it("returns the channel and ts and sends the metadata with a bearer token", async () => {
      const send = respond({ ok: true, channel: "C2", ts: "1.2" });
      const metadata = { event_type: "card", event_payload: { key: "k1" } };

      const result = await clientOver(send).postMessage({
        channel: "C1",
        payload: { text: "hi", metadata },
        label: "post",
      });

      expect(result).toEqual({ channel: "C2", ts: "1.2" });
      const [url, init] = send.mock.calls[0]!;
      expect(url).toBe("https://slack.test/api/chat.postMessage");
      expect(init.redirect).toBe("error");
      expect(init.headers).toMatchObject({ Authorization: "Bearer xoxb-test" });
      expect(JSON.parse(init.body as string)).toEqual({ channel: "C1", text: "hi", metadata });
    });

    it("throws Slack's error when ok is false", async () => {
      const send = respond({ ok: false, error: "channel_not_found" });

      await expect(
        clientOver(send).postMessage({ channel: "C1", payload: {}, label: "post" }),
      ).rejects.toThrow("post: Slack rejected the message: channel_not_found");
    });

    it("names Slack's error code on what it throws, so a caller can tell a deleted message", async () => {
      const send = respond({ ok: false, error: "message_not_found" });

      await expect(
        clientOver(send).updateMessage({ channel: "C1", ts: "1.0", payload: {}, label: "update" }),
      ).rejects.toMatchObject({ code: "message_not_found" });
    });

    it("throws on a non-2xx status, which includes a refused redirect", async () => {
      const send = vi.fn<SlackWebApiFetch>(async () => new Response("", { status: 302 }));

      await expect(
        clientOver(send).postMessage({ channel: "C1", payload: {}, label: "post" }),
      ).rejects.toThrow("post: HTTP 302");
    });

    it("throws on an unparseable body", async () => {
      const send = vi.fn<SlackWebApiFetch>(async () => new Response("<html>"));

      await expect(
        clientOver(send).postMessage({ channel: "C1", payload: {}, label: "post" }),
      ).rejects.toThrow("post: unparseable response");
    });
  });

  describe("when updating a message", () => {
    it("calls chat.update with the ts", async () => {
      const send = respond({ ok: true });

      await clientOver(send).updateMessage({
        channel: "C1",
        ts: "1.2",
        payload: { text: "edited" },
        label: "update",
      });

      const [url, init] = send.mock.calls[0]!;
      expect(url).toBe("https://slack.test/api/chat.update");
      expect(JSON.parse(init.body as string)).toEqual({ channel: "C1", ts: "1.2", text: "edited" });
    });
  });

  describe("when finding messages by metadata", () => {
    const message = (ts: string, eventType: string, key: string) => ({
      ts,
      metadata: { event_type: eventType, event_payload: { key } },
    });

    it("pages through next_cursor and keeps only matching event type and key", async () => {
      const send = respond(
        {
          ok: true,
          messages: [message("2", "card", "other")],
          response_metadata: { next_cursor: "next" },
        },
        { ok: true, messages: [message("3", "card", "k1"), message("4", "other", "k1")] },
      );

      const found = await clientOver(send).findMessagesByMetadata({
        channel: "C1",
        eventType: "card",
        key: "k1",
        oldest: 100,
        label: "find",
      });

      expect(found).toEqual([{ ts: "3" }]);
      const first = new URL(send.mock.calls[0]![0]);
      const second = new URL(send.mock.calls[1]![0]);
      expect(first.pathname).toBe("/api/conversations.history");
      expect(first.searchParams.get("include_all_metadata")).toBe("true");
      expect(first.searchParams.get("oldest")).toBe("100");
      expect(second.searchParams.get("cursor")).toBe("next");
      expect(send.mock.calls[0]![1].method).toBe("GET");
    });

    it("follows the cursor past ten pages until Slack reports no next one", async () => {
      const more = { ok: true, messages: [], response_metadata: { next_cursor: "more" } };
      const send = respond(more, more, more, more, more, more, more, more, more, more, more, {
        ok: true,
        messages: [message("11", "card", "k1")],
      });

      const found = await clientOver(send).findMessagesByMetadata({
        channel: "C1",
        eventType: "card",
        key: "k1",
        oldest: 1,
        label: "find",
      });

      expect(found).toEqual([{ ts: "11" }]);
      expect(send).toHaveBeenCalledTimes(12);
    });

    it("returns a match it already saw instead of throwing when the pages run on", async () => {
      let page = 0;
      const send = vi.fn<SlackWebApiFetch>(async () =>
        Response.json({
          ok: true,
          messages: page++ === 0 ? [message("1", "card", "k1")] : [],
          response_metadata: { next_cursor: "more" },
        }),
      );

      const found = await clientOver(send).findMessagesByMetadata({
        channel: "C1",
        eventType: "card",
        key: "k1",
        oldest: 1,
        label: "find",
      });

      expect(found).toEqual([{ ts: "1" }]);
      expect(send).toHaveBeenCalledTimes(1);
    });

    it("throws instead of returning a partial result when the page cap is reached", async () => {
      const send = vi.fn<SlackWebApiFetch>(async () =>
        Response.json({ ok: true, messages: [], response_metadata: { next_cursor: "more" } }),
      );

      await expect(
        clientOver(send).findMessagesByMetadata({
          channel: "C1",
          eventType: "card",
          key: "k1",
          oldest: 1,
          label: "find",
        }),
      ).rejects.toThrow("find: search cut off after 50 pages; retry");
    });

    it("reads one thread through conversations.replies when threadTs is given", async () => {
      const send = respond({ ok: true, messages: [message("5", "card", "k1")] });

      const found = await clientOver(send).findMessagesByMetadata({
        channel: "C1",
        eventType: "card",
        key: "k1",
        oldest: 1,
        threadTs: "9.9",
        label: "find",
      });

      expect(found).toEqual([{ ts: "5" }]);
      const url = new URL(send.mock.calls[0]![0]);
      expect(url.pathname).toBe("/api/conversations.replies");
      expect(url.searchParams.get("ts")).toBe("9.9");
    });
  });
});
