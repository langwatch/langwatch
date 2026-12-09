/**
 * @vitest-environment node
 *
 * The two ways a sign-up card reaches Slack (ADR-228): the bot posts, edits, threads and finds its
 * own messages by metadata; the webhook only posts. Both against a stand-in Slack on localhost.
 */
import http from "node:http";
import type { AddressInfo } from "node:net";

import { signUpCardNotice } from "@langwatch/internal-slack";
import { Temporal } from "@langwatch/time";
import { afterEach, describe, expect, it } from "vitest";

import {
  SlackBotSignUpCardChannel,
  SlackWebhookSignUpCardChannel,
} from "../slack.sign-up-card.channel.ts";

type Seen = {
  method: string;
  path: string;
  query: URLSearchParams;
  body: Record<string, unknown> | null;
};
type Message = {
  ts: string;
  thread_ts?: string;
  metadata?: { event_type: string; event_payload: { key: string } };
};

const listeners: http.Server[] = [];
afterEach(async () => {
  await Promise.all(
    listeners
      .splice(0)
      .map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
  );
});

/** Top-level messages inside the asked `oldest` to `latest` window, as Slack's history answers. */
function historyOf({
  messages,
  query,
}: {
  messages: Message[];
  query: URLSearchParams;
}): Message[] {
  const oldest = Number(query.get("oldest") ?? "0");
  const latest = Number(query.get("latest") ?? "Infinity");
  return messages.filter(
    (one) => !one.thread_ts && Number(one.ts) >= oldest && Number(one.ts) <= latest,
  );
}

/** A stand-in Slack: keeps every post as a message, answers history and replies from them. */
async function fakeSlack(): Promise<{ base: string; seen: Seen[]; messages: Message[] }> {
  const seen: Seen[] = [];
  const messages: Message[] = [];
  const server = http.createServer((request, response) => {
    let raw = "";
    request.on("data", (chunk: Buffer) => (raw += chunk.toString()));
    request.on("end", () => {
      const url = new URL(request.url ?? "/", "http://slack.test");
      const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : null;
      seen.push({
        method: request.method ?? "",
        path: url.pathname,
        query: url.searchParams,
        body,
      });
      const answer = (value: unknown) => response.end(JSON.stringify(value));
      if (url.pathname.startsWith("/refusing/"))
        return answer({ ok: false, error: "not_in_channel" });
      if (url.pathname.endsWith("/chat.postMessage")) {
        const ts = `1796750100.${String(messages.length + 1).padStart(6, "0")}`;
        messages.push({
          ts,
          ...(typeof body?.thread_ts === "string" ? { thread_ts: body.thread_ts } : {}),
          ...(body?.metadata ? { metadata: body.metadata as Message["metadata"] } : {}),
        });
        return answer({ ok: true, channel: body?.channel, ts });
      }
      if (url.pathname.endsWith("/chat.update")) {
        const known = messages.some((one) => one.ts === body?.ts);
        return answer(known ? { ok: true } : { ok: false, error: "message_not_found" });
      }
      if (url.pathname.endsWith("/chat.delete")) {
        const at = messages.findIndex((one) => one.ts === body?.ts);
        if (at < 0) return answer({ ok: false, error: "message_not_found" });
        messages.splice(at, 1);
        return answer({ ok: true });
      }
      if (url.pathname.endsWith("/conversations.history")) {
        return answer({ ok: true, messages: historyOf({ messages, query: url.searchParams }) });
      }
      if (url.pathname.endsWith("/conversations.replies")) {
        const thread = url.searchParams.get("ts");
        return answer({ ok: true, messages: messages.filter((one) => one.thread_ts === thread) });
      }
      if (url.pathname.endsWith("/hook")) return response.end("ok");
      return answer({ ok: false, error: "unknown_method" });
    });
  });
  listeners.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen, messages };
}

const [allowed] = signUpCardNotice.fixtures;
const card = signUpCardNotice.renderUnknown({
  props: allowed?.props,
  origin: { environment: "app.langwatch.ai", sentAt: 1_796_750_100_000 },
});
const MESSAGE_KEY = "a".repeat(64);

describe("SlackBotSignUpCardChannel", () => {
  /** @scenario "A crash after Slack's OK does not leave a second message" */
  it("tags the card and each line with its key, so a look-back finds what Slack already has", async () => {
    const slack = await fakeSlack();
    const channel = SlackBotSignUpCardChannel.create({
      token: "xoxb-test",
      channel: "C0SIGNUPS",
      apiBase: slack.base,
    });

    const [ref] = await channel.post({ message: card, messageKey: MESSAGE_KEY });
    await channel.postLine({ ref: ref!, lineKey: "screened:s1", text: "Allowed" });

    // The stand-in posts at 17:15 UTC: inside 17:10 to 17:20, outside 17:00 to 17:10.
    const since = Temporal.Instant.from("2026-12-08T17:10:00Z");
    const until = since.add({ minutes: 10 });
    expect(await channel.findCard({ messageKey: MESSAGE_KEY, since, until })).toEqual([ref]);
    expect(await channel.findCard({ messageKey: "b".repeat(64), since, until })).toEqual([]);
    const before = { since: since.subtract({ minutes: 10 }), until: since };
    expect(await channel.findCard({ messageKey: MESSAGE_KEY, ...before })).toEqual([]);
    expect(await channel.hasLine({ ref: ref!, lineKey: "screened:s1", since, until })).toBe(true);
    expect(await channel.hasLine({ ref: ref!, lineKey: "company:acme", since, until })).toBe(false);
    const history = slack.seen.find((one) => one.path.endsWith("/conversations.history"));
    expect(history?.query.get("include_all_metadata")).toBe("true");
    expect(history?.query.get("oldest")).toBe(String(since.epochMilliseconds / 1_000));
    expect(history?.query.get("latest")).toBe(String(until.epochMilliseconds / 1_000));
  });

  /** @scenario "Erasing a person tombstones their card, and cards are swept with the attempts" */
  it("deletes a message it posted, and takes one already gone as done", async () => {
    const slack = await fakeSlack();
    const channel = SlackBotSignUpCardChannel.create({
      token: "xoxb-test",
      channel: "C0SIGNUPS",
      apiBase: slack.base,
    });

    const [ref] = await channel.post({ message: card, messageKey: MESSAGE_KEY });
    await channel.remove({ ref: ref! });
    await channel.remove({ ref: ref! });

    expect(slack.messages).toEqual([]);
    const deletes = slack.seen.filter((one) => one.path.endsWith("/chat.delete"));
    expect(deletes.map((one) => one.body)).toEqual([
      { channel: "C0SIGNUPS", ts: ref!.ts },
      { channel: "C0SIGNUPS", ts: ref!.ts },
    ]);
  });

  /** @scenario "Two accounts on one inbox share a card, and erasing one leaves only the other" */
  it("deletes the thread replies with the scrubbed line keys, found by their metadata", async () => {
    const slack = await fakeSlack();
    const channel = SlackBotSignUpCardChannel.create({
      token: "xoxb-test",
      channel: "C0SIGNUPS",
      apiBase: slack.base,
    });

    const [ref] = await channel.post({ message: card, messageKey: MESSAGE_KEY });
    await channel.postLine({ ref: ref!, lineKey: "first", text: "Allowed" });
    const [second] = await channel.postLine({ ref: ref!, lineKey: "second", text: "Held" });
    await channel.removeLines({ ref: ref!, lineKeys: ["second", "never-posted"] });

    expect(slack.messages.map((one) => one.metadata?.event_payload.key)).toEqual([
      MESSAGE_KEY,
      "first",
    ]);
    const deletes = slack.seen.filter((one) => one.path.endsWith("/chat.delete"));
    expect(deletes.map((one) => one.body)).toEqual([{ channel: "C0SIGNUPS", ts: second!.ts }]);
    const replies = slack.seen.find((one) => one.path.endsWith("/conversations.replies"));
    expect(replies?.query.get("ts")).toBe(ref!.ts);
  });

  /** @scenario "Every event for one person edits one message and adds one thread line" */
  it("edits the card in place and threads its lines under it, with no link previews", async () => {
    const slack = await fakeSlack();
    const channel = SlackBotSignUpCardChannel.create({
      token: "xoxb-test",
      channel: "C0SIGNUPS",
      apiBase: slack.base,
    });

    const [ref] = await channel.post({ message: card, messageKey: MESSAGE_KEY });
    await channel.update({ ref: ref!, message: card });
    await channel.postLine({ ref: ref!, lineKey: "screened:s1", text: "Allowed" });

    const [post, update, line] = slack.seen;
    expect(post?.body).toMatchObject({ channel: "C0SIGNUPS", text: "", unfurl_links: false });
    expect(update?.path).toMatch(/\/chat\.update$/);
    expect(update?.body).toMatchObject({ channel: "C0SIGNUPS", ts: ref!.ts });
    expect(line?.body).toMatchObject({ thread_ts: ref!.ts, text: "Allowed" });
  });

  /** @scenario "Every event for one person edits one message and adds one thread line" */
  it("answers no message when the card was deleted in Slack, and throws any other refusal", async () => {
    const slack = await fakeSlack();
    const channel = SlackBotSignUpCardChannel.create({
      token: "xoxb-test",
      channel: "C0SIGNUPS",
      apiBase: slack.base,
    });
    const [ref] = await channel.post({ message: card, messageKey: MESSAGE_KEY });

    expect(await channel.update({ ref: ref!, message: card })).toEqual([ref]);
    expect(
      await channel.update({ ref: { channel: "C0SIGNUPS", ts: "1.000" }, message: card }),
    ).toEqual([]);
  });

  it("throws what Slack refused, for the card's lane to retry", async () => {
    const channel = SlackBotSignUpCardChannel.create({
      token: "xoxb-test",
      channel: "C0SIGNUPS",
      apiBase: `${(await fakeSlack()).base}/refusing`,
    });
    await expect(channel.post({ message: card, messageKey: MESSAGE_KEY })).rejects.toThrow(
      "not_in_channel",
    );
  });
});

describe("SlackWebhookSignUpCardChannel", () => {
  /** @scenario "The signup notice carries the message and none of the client's options" */
  it("posts the card with no timeout field, and has nothing to edit or find", async () => {
    const slack = await fakeSlack();
    const channel = SlackWebhookSignUpCardChannel.create({ webhookUrl: `${slack.base}/hook` });

    expect(await channel.post({ message: card })).toEqual([]);

    expect(slack.seen).toHaveLength(1);
    expect(slack.seen[0]?.body).not.toHaveProperty("timeout");
    expect(slack.seen[0]?.body).toMatchObject({ text: "" });
    expect(channel.edits).toBe(false);
    await channel.removeLines();
    expect(slack.seen).toHaveLength(1);
  });
});
