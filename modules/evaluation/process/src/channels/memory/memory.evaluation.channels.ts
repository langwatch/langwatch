import type { EvaluationChannels } from "../evaluation.channels.ts";
import { MemoryEvaluationInstantEvalResultsChannel } from "./memory.evaluation-instant-eval-results.channel.ts";
import { MemoryEvaluationMediaLinkChannel } from "./memory.evaluation-media-link.channel.ts";
import { MemoryEvaluationTopicsChannel } from "./memory.evaluation-topics.channel.ts";
import { MemoryProviderSpendChannel } from "./memory.provider-spend.channel.ts";

export class MemoryEvaluationChannels {
  static readonly requires = [] as const;

  static create(): EvaluationChannels {
    return {
      spend: MemoryProviderSpendChannel.create(),
      instantEvalResults: MemoryEvaluationInstantEvalResultsChannel.create(),
      topics: MemoryEvaluationTopicsChannel.create(),
      mediaLinks: MemoryEvaluationMediaLinkChannel.create(),
    };
  }
}
