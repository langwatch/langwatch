import type { InsightChannels } from "../insight.channels.ts";
import { MemoryInsightCardPostChannel } from "./memory.insight-card-post.channel.ts";
import { MemoryInsightTurnSourceChannel } from "./memory.insight-turn-source.channel.ts";

/** The memory tier answers as Langy itself, so a test drives a busy conversation by hand. */
export class MemoryInsightChannels {
  static readonly requires = [] as const;

  static create(): InsightChannels & {
    readonly langy: MemoryInsightCardPostChannel;
    readonly turnSources: MemoryInsightTurnSourceChannel;
  } {
    return {
      langy: MemoryInsightCardPostChannel.create(),
      turnSources: MemoryInsightTurnSourceChannel.create(),
    };
  }
}
