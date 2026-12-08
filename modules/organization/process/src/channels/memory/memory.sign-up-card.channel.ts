import type { SlackNoticeMessage } from "@langwatch/internal-slack";

import { SignUpCardChannel, type SignUpCardMessageRef } from "../sign-up-card.channel.ts";

type Posted = {
  ts: string;
  cardKey: string | null;
  message: SlackNoticeMessage;
  lines: { key: string; text: string }[];
};

/** Records the channel as Slack would hold it: messages, their edits and their threads. */
export class MemorySignUpCardChannel extends SignUpCardChannel {
  readonly posted: Posted[] = [];
  /** Set, every call fails with it, as Slack does in an outage; null answers again. */
  outage: Error | null = null;
  #ts = 0;

  private constructor(readonly edits: boolean) {
    super();
  }

  static create({ edits = true }: { edits?: boolean } = {}): MemorySignUpCardChannel {
    return new MemorySignUpCardChannel(edits);
  }

  #up(): void {
    if (this.outage) throw this.outage;
  }

  async post({
    message,
    cardKey,
  }: {
    message: SlackNoticeMessage;
    cardKey?: string;
  }): Promise<SignUpCardMessageRef[]> {
    this.#up();
    const ts = `${++this.#ts}.000`;
    this.posted.push({ ts, cardKey: cardKey ?? null, message, lines: [] });
    return this.edits ? [{ channel: "C_SIGNUPS", ts }] : [];
  }

  async update({
    ref,
    message,
  }: {
    ref: SignUpCardMessageRef;
    message: SlackNoticeMessage;
  }): Promise<void> {
    this.#up();
    const one = this.posted.find((posted) => posted.ts === ref.ts);
    if (one) one.message = message;
  }

  async findCard({ cardKey }: { cardKey: string }): Promise<SignUpCardMessageRef[]> {
    this.#up();
    return this.posted
      .filter((posted) => this.edits && posted.cardKey === cardKey)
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
  }): Promise<void> {
    this.#up();
    this.posted.find((posted) => posted.ts === ref.ts)?.lines.push({ key: lineKey, text });
  }

  async hasLine({
    ref,
    lineKey,
  }: {
    ref: SignUpCardMessageRef;
    lineKey: string;
  }): Promise<boolean> {
    this.#up();
    return (
      this.posted
        .find((posted) => posted.ts === ref.ts)
        ?.lines.some((line) => line.key === lineKey) ?? false
    );
  }
}
