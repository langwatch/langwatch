import type { EvaluationServerConfig } from "@langwatch/evaluation-contract";

import type { EvaluationChannels } from "../evaluation.channels.ts";
import { NullLangevalsChannel } from "../null.langevals.channel.ts";
import { NullLanguageDetectionChannel } from "../null.language-detection.channel.ts";
import { MemoryEvaluationInstantEvalResultsChannel } from "./memory.evaluation-instant-eval-results.channel.ts";
import { MemoryEvaluationMediaLinkChannel } from "./memory.evaluation-media-link.channel.ts";
import { MemoryEvaluationTopicsChannel } from "./memory.evaluation-topics.channel.ts";
import { MemoryLangevalsChannel } from "./memory.langevals.channel.ts";
import { MemoryProviderSpendChannel } from "./memory.provider-spend.channel.ts";

/** Without an endpoint every evaluation answers skipped; with one, a test scripts the answers. */
export class MemoryEvaluationChannels {
  static readonly requires = [] as const;

  static create({ config }: { config: EvaluationServerConfig }): EvaluationChannels {
    return {
      langevals: config.langevalsEndpoint
        ? MemoryLangevalsChannel.create()
        : NullLangevalsChannel.create(),
      languageDetection: config.nlpServiceUrl
        ? MemoryLangevalsChannel.create()
        : NullLanguageDetectionChannel.create(),
      spend: MemoryProviderSpendChannel.create(),
      instantEvalResults: MemoryEvaluationInstantEvalResultsChannel.create(),
      topics: MemoryEvaluationTopicsChannel.create(),
      mediaLinks: MemoryEvaluationMediaLinkChannel.create(),
    };
  }
}
