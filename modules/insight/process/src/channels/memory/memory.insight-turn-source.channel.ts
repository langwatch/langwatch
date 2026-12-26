import type { InsightLangyTurnSource, InsightTurnSourceChannel } from "../insight.channels.ts";

/** Langy's turn sources in memory: a test says which turn was started with which source. */
export class MemoryInsightTurnSourceChannel implements InsightTurnSourceChannel {
  readonly #sources = new Map<string, InsightLangyTurnSource[]>();

  private constructor() {}

  static create(): MemoryInsightTurnSourceChannel {
    return new MemoryInsightTurnSourceChannel();
  }

  setTurnSource({
    projectId,
    conversationId,
    turnId,
    source,
  }: {
    projectId: string;
    conversationId: string;
    turnId: string;
    source: InsightLangyTurnSource;
  }): void {
    this.#sources.set(MemoryInsightTurnSourceChannel.key({ projectId, conversationId, turnId }), [
      source,
    ]);
  }

  async findTurnSource(turn: {
    projectId: string;
    conversationId: string;
    turnId: string;
  }): Promise<InsightLangyTurnSource[]> {
    return this.#sources.get(MemoryInsightTurnSourceChannel.key(turn)) ?? [];
  }

  private static key({
    projectId,
    conversationId,
    turnId,
  }: {
    projectId: string;
    conversationId: string;
    turnId: string;
  }): string {
    return `${projectId}:${conversationId}:${turnId}`;
  }
}
