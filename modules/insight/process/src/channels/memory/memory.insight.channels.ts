import type { InsightChannels } from "../insight.channels.ts";
import { MemoryInsightCardPostChannel } from "./memory.insight-card-post.channel.ts";

/** The memory tier answers as Langy itself, so a test drives a busy conversation by hand. */
export class MemoryInsightChannels {
  static readonly requires = [] as const;

  static create(): InsightChannels & { readonly langy: MemoryInsightCardPostChannel } {
    return { langy: MemoryInsightCardPostChannel.create() };
  }
}
