import type { SlackNoticeMessage } from "@langwatch/internal-slack";
import { type Instant, nowInstant } from "@langwatch/time";

import { SignUpCardChannel, type SignUpCardMessageRef } from "../sign-up-card.channel.ts";

type Posted = {
  ts: string;
  /** When Slack took the post (epoch ms), by the twin's clock. */
  at: number;
  messageKey: string | null;
  message: SlackNoticeMessage;
  lines: { key: string; text: string; ts: string; at: number }[];
};

/** Records the channel as Slack would hold it: messages, their edits and their threads. */
export class MemorySignUpCardChannel extends SignUpCardChannel {
  readonly posted: Posted[] = [];
  /** Set, every call fails with it, as Slack does in an outage; null answers again. */
  outage: Error | null = null;
  /** Every call Slack received, answered or not. */
  calls = 0;
  /** The window of every card search, in the order asked. */
  readonly searches: { since: Instant; until: Instant }[] = [];
  /** The window of every thread line search, in the order asked. */
  readonly lineSearches: { since: Instant; until: Instant }[] = [];
  /** Set, it runs once right after the next card post lands: a test's erasure mid-lane. */
  afterNextPost: (() => Promise<void>) | null = null;
  /** Set, it runs once right after the next thread line lands. */
  afterNextLine: (() => Promise<void>) | null = null;
  /** Set, it runs once right after the next card edit lands. */
  afterNextUpdate: (() => Promise<void>) | null = null;
  /** Set, the next card post fails once, as Slack would in a blip. */
  failNextPost = false;
  /** Set, the next removal fails once. */
  failNextRemove = false;
  /** Set, the next card search fails once, as Slack's history would in a blip. */
  failNextFind = false;
  /** Set, it runs once right after the next removal lands. */
  afterNextRemove: (() => Promise<void>) | null = null;
  #ts = 0;

  private constructor(
    readonly edits: boolean,
    private readonly now: () => Instant,
  ) {
    super();
  }

  static create({
    edits = true,
    now = nowInstant,
  }: { edits?: boolean; now?: () => Instant } = {}): MemorySignUpCardChannel {
    return new MemorySignUpCardChannel(edits, now);
  }

  #up(): void {
    this.calls++;
    if (this.outage) throw this.outage;
  }

  /** Someone deleted the message in Slack: an update now answers `message_not_found`. */
  deleteMessage({ ts }: { ts: string }): void {
    const at = this.posted.findIndex((posted) => posted.ts === ts);
    if (at >= 0) this.posted.splice(at, 1);
  }

  async post({
    message,
    messageKey,
  }: {
    message: SlackNoticeMessage;
    messageKey?: string;
  }): Promise<SignUpCardMessageRef[]> {
    this.#up();
    if (this.failNextPost) {
      this.failNextPost = false;
      throw Object.assign(new Error("slack down"), { code: "test_slack_down" });
    }
    const ts = `${++this.#ts}.000`;
    this.posted.push({
      ts,
      at: this.now().epochMilliseconds,
      messageKey: messageKey ?? null,
      message,
      lines: [],
    });
    const after = this.afterNextPost;
    this.afterNextPost = null;
    await after?.();
    return this.edits ? [{ channel: "C_SIGNUPS", ts }] : [];
  }

  async remove({ ref }: { ref: SignUpCardMessageRef }): Promise<void> {
    this.#up();
    if (this.failNextRemove) {
      this.failNextRemove = false;
      throw Object.assign(new Error("slack down"), { code: "test_slack_down" });
    }
    this.deleteMessage({ ts: ref.ts });
    for (const posted of this.posted) {
      posted.lines = posted.lines.filter((line) => line.ts !== ref.ts);
    }
    const after = this.afterNextRemove;
    this.afterNextRemove = null;
    await after?.();
  }

  /** Every thread line key `removeLines` was asked to delete, in order. */
  readonly removedLineKeys: string[] = [];

  async removeLines({
    ref,
    lineKeys,
  }: {
    ref: SignUpCardMessageRef;
    lineKeys: readonly string[];
  }): Promise<void> {
    this.#up();
    this.removedLineKeys.push(...lineKeys);
    const one = this.posted.find((posted) => posted.ts === ref.ts);
    if (one) one.lines = one.lines.filter((line) => !lineKeys.includes(line.key));
  }

  async update({
    ref,
    message,
  }: {
    ref: SignUpCardMessageRef;
    message: SlackNoticeMessage;
  }): Promise<SignUpCardMessageRef[]> {
    this.#up();
    const one = this.posted.find((posted) => posted.ts === ref.ts);
    if (!one) return [];
    one.message = message;
    const after = this.afterNextUpdate;
    this.afterNextUpdate = null;
    await after?.();
    return [ref];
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
    this.#up();
    if (this.failNextFind) {
      this.failNextFind = false;
      throw Object.assign(new Error("slack history down"), { code: "test_slack_history_down" });
    }
    this.searches.push({ since, until });
    return this.posted
      .filter(
        (posted) =>
          this.edits &&
          posted.messageKey === messageKey &&
          posted.at >= since.epochMilliseconds &&
          posted.at <= until.epochMilliseconds,
      )
      .map(({ ts }) => ({ channel: "C_SIGNUPS", ts }));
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
    this.#up();
    const parent = this.posted.find((posted) => posted.ts === ref.ts);
    // As Slack: a reply to a card deleted meanwhile is refused, never answered as posted.
    if (!parent) throw Object.assign(new Error("thread_not_found"), { code: "thread_not_found" });
    const ts = `${++this.#ts}.000`;
    parent.lines.push({ key: lineKey, text, ts, at: this.now().epochMilliseconds });
    const after = this.afterNextLine;
    this.afterNextLine = null;
    await after?.();
    return [{ channel: ref.channel, ts }];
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
    this.#up();
    this.lineSearches.push({ since, until });
    const inWindow = (at: number) => at >= since.epochMilliseconds && at <= until.epochMilliseconds;
    return (
      this.posted
        .find((posted) => posted.ts === ref.ts)
        ?.lines.some((line) => line.key === lineKey && inWindow(line.at)) ?? false
    );
  }
}
