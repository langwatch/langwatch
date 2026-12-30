import {
  SlackRejectedError,
  type SlackMessagePayload,
  type SlackNoticeMessage,
  SlackWebApiClient,
  toWebhookBody,
} from "@langwatch/internal-slack";
import type { Instant } from "@langwatch/time";
import { IncomingWebhook } from "@slack/webhook";

import { SignUpCardChannel, type SignUpCardMessageRef } from "../sign-up-card.channel.ts";

const SLACK_TIMEOUT_MS = 10_000;
const CARD_TYPE = "signup_card";
const LINE_TYPE = "signup_card_line";

const payloadOf = (message: SlackNoticeMessage): SlackMessagePayload => {
  const body = toWebhookBody(message);
  return { ...body, unfurl_links: false, unfurl_media: false };
};

/** The bot (ADR-228 decision 5): posts, edits, threads and finds its own messages by key. */
export class SlackBotSignUpCardChannel extends SignUpCardChannel {
  readonly edits = true;

  private constructor(
    private readonly client: SlackWebApiClient,
    private readonly channel: string,
  ) {
    super();
  }

  static create({
    token,
    channel,
    apiBase,
  }: {
    token: string;
    channel: string;
    apiBase?: string;
  }): SlackBotSignUpCardChannel {
    return new SlackBotSignUpCardChannel(
      SlackWebApiClient.create({ token, ...(apiBase ? { apiBase } : {}) }),
      channel,
    );
  }

  async post({
    message,
    messageKey,
  }: {
    message: SlackNoticeMessage;
    messageKey?: string;
  }): Promise<SignUpCardMessageRef[]> {
    const metadata = messageKey
      ? { event_type: CARD_TYPE, event_payload: { key: messageKey } }
      : undefined;
    const posted = await this.client.postMessage({
      channel: this.channel,
      payload: { ...payloadOf(message), ...(metadata ? { metadata } : {}) },
      label: "Sign-up card post",
    });
    return [posted];
  }

  async update({
    ref,
    message,
  }: {
    ref: SignUpCardMessageRef;
    message: SlackNoticeMessage;
  }): Promise<SignUpCardMessageRef[]> {
    try {
      await this.client.updateMessage({
        channel: ref.channel,
        ts: ref.ts,
        payload: payloadOf(message),
        label: "Sign-up card update",
      });
      return [ref];
    } catch (error) {
      if (error instanceof SlackRejectedError && error.code === "message_not_found") return [];
      throw error;
    }
  }

  async findCard({
    messageKey,
    since,
    until,
  }: {
    messageKey: string;
    since: Instant;
    until: Instant;
  }): Promise<SignUpCardMessageRef[]> {
    const found = await this.client.findMessagesByMetadata({
      channel: this.channel,
      eventType: CARD_TYPE,
      key: messageKey,
      oldest: Math.floor(since.epochMilliseconds / 1_000),
      latest: Math.ceil(until.epochMilliseconds / 1_000),
      label: "Sign-up card look-back",
    });
    return found.map(({ ts }) => ({ channel: this.channel, ts }));
  }

  async postLine({
    ref,
    lineKey,
    text,
  }: {
    ref: SignUpCardMessageRef;
    lineKey: string;
    text: string;
  }): Promise<SignUpCardMessageRef[]> {
    const posted = await this.client.postMessage({
      channel: ref.channel,
      payload: {
        text,
        thread_ts: ref.ts,
        metadata: { event_type: LINE_TYPE, event_payload: { key: lineKey } },
      },
      label: "Sign-up card thread line",
    });
    return [posted];
  }

  async remove({ ref }: { ref: SignUpCardMessageRef }): Promise<void> {
    await this.client.deleteMessage({
      channel: ref.channel,
      ts: ref.ts,
      label: "Sign-up card removal",
    });
  }

  /** Finds each reply in the whole thread by the metadata `postLine` gave it, and deletes it. */
  async removeLines({
    ref,
    lineKeys,
  }: {
    ref: SignUpCardMessageRef;
    lineKeys: readonly string[];
  }): Promise<void> {
    for (const lineKey of lineKeys) {
      const found = await this.client
        .findMessagesByMetadata({
          channel: ref.channel,
          eventType: LINE_TYPE,
          key: lineKey,
          oldest: Math.floor(Number(ref.ts)),
          threadTs: ref.ts,
          label: "Sign-up card scrubbed line look-up",
        })
        .catch((error: unknown) => {
          // The card itself is gone from Slack, and its replies with it.
          if (error instanceof SlackRejectedError && error.code === "thread_not_found") return [];
          throw error;
        });
      for (const { ts } of found) {
        await this.client.deleteMessage({
          channel: ref.channel,
          ts,
          label: "Sign-up card scrubbed line removal",
        });
      }
    }
  }

  async hasLine({
    ref,
    lineKey,
    since,
    until,
  }: {
    ref: SignUpCardMessageRef;
    lineKey: string;
    since: Instant;
    until: Instant;
  }): Promise<boolean> {
    const found = await this.client.findMessagesByMetadata({
      channel: ref.channel,
      eventType: LINE_TYPE,
      key: lineKey,
      oldest: Math.floor(since.epochMilliseconds / 1_000),
      latest: Math.ceil(until.epochMilliseconds / 1_000),
      threadTs: ref.ts,
      label: "Sign-up card thread look-back",
    });
    return found.length > 0;
  }
}

type SlackWebhook = Pick<IncomingWebhook, "send">;

/** The fallback until the bot is set: posts only, so no edit, no thread and nothing to find. */
export class SlackWebhookSignUpCardChannel extends SignUpCardChannel {
  readonly edits = false;

  private constructor(private readonly webhook: SlackWebhook) {
    super();
  }

  static create({
    webhookUrl,
    createWebhook = (url) => new IncomingWebhook(url, { timeout: SLACK_TIMEOUT_MS }),
  }: {
    webhookUrl: string;
    createWebhook?: (url: string) => SlackWebhook;
  }): SlackWebhookSignUpCardChannel {
    return new SlackWebhookSignUpCardChannel(createWebhook(webhookUrl));
  }

  async post({ message }: { message: SlackNoticeMessage }): Promise<SignUpCardMessageRef[]> {
    // The client sends its constructor options as payload; an undefined timeout drops out.
    await this.webhook.send({ ...toWebhookBody(message), timeout: undefined });
    return [];
  }

  async update(): Promise<SignUpCardMessageRef[]> {
    return [];
  }

  async findCard(): Promise<SignUpCardMessageRef[]> {
    return [];
  }

  async postLine(): Promise<SignUpCardMessageRef[]> {
    return [];
  }

  async remove(): Promise<void> {}

  /** The webhook posts no thread, so there is no reply to delete. */
  async removeLines(): Promise<void> {}

  async hasLine(): Promise<boolean> {
    return false;
  }
}
