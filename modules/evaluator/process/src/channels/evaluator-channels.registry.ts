import { defineChannels } from "@langwatch/process";

import { BoundEvaluatorChannels } from "./evaluator.channels.ts";

/** The container builds the tier the stores state and hands it to the module class (§5). */
export const evaluatorChannels = defineChannels({
  live: BoundEvaluatorChannels,
  memory: BoundEvaluatorChannels,
});
