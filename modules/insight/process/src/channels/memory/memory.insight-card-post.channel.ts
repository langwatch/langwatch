import { InsightLangyBusyError } from "@langwatch/insight-contract";

import type {
  InsightLangyChannel,
  InsightLangyPost,
  InsightLangyPosted,
} from "../insight.channels.ts";

/** How a busy conversation answers a new post: refused, or read after the running turn. */
export type MemoryInsightCardPostBusyMode = "refuse" | "queue";

/** Langy in memory: what was posted, once per idempotency key, and which conversations are busy. */
export class MemoryInsightCardPostChannel implements InsightLangyChannel {
  readonly #posts: InsightLangyPost[] = [];
  readonly #answers = new Map<string, InsightLangyPosted>();
  readonly #busy = new Map<string, MemoryInsightCardPostBusyMode>();
  #teamTurnAvailable = false;

  private constructor() {}

  static create(): MemoryInsightCardPostChannel {
    return new MemoryInsightCardPostChannel();
  }

  /** Every post Langy took, oldest first; a repeated key is not here twice. */
  get posts(): readonly InsightLangyPost[] {
    return this.#posts;
  }

  setBusy({
    conversationId,
    mode,
  }: {
    conversationId: string;
    mode: MemoryInsightCardPostBusyMode;
  }): void {
    this.#busy.set(conversationId, mode);
  }

  setFree({ conversationId }: { conversationId: string }): void {
    this.#busy.delete(conversationId);
  }

  /** Off until a test turns it on, as the live tier is until Langy's team turn lands. */
  setTeamTurnAvailable({ available }: { available: boolean }): void {
    this.#teamTurnAvailable = available;
  }

  async isTeamTurnAvailable(): Promise<boolean> {
    return this.#teamTurnAvailable;
  }

  async postAsMember(input: InsightLangyPost): Promise<InsightLangyPosted> {
    const answered = this.#answers.get(input.idempotencyKey);
    if (answered) return answered;
    const busy = this.#busy.get(input.conversationId);
    if (busy === "refuse") throw new InsightLangyBusyError();
    this.#posts.push(input);
    const posted: InsightLangyPosted = {
      status: busy === "queue" ? "queued" : "started",
      turnId: `turn-${this.#posts.length}`,
      conversationId: input.conversationId,
    };
    this.#answers.set(input.idempotencyKey, posted);
    return posted;
  }

  async findPosted({
    idempotencyKey,
  }: {
    idempotencyKey: string;
  }): Promise<InsightLangyPosted | null> {
    return this.#answers.get(idempotencyKey) ?? null;
  }
}
