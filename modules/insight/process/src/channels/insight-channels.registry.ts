import { defineChannels } from "@langwatch/process";

import { StubInsightChannels } from "./insight.channels.ts";
import { MemoryInsightChannels } from "./memory/memory.insight.channels.ts";

/** The container builds the tier the stores state and hands it to the module class (§5). */
export const insightChannels = defineChannels({
  live: StubInsightChannels,
  memory: MemoryInsightChannels,
});
