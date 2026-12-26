import type { EvaluationServerConfig } from "@langwatch/evaluation-contract";
import { GatewayApi } from "@langwatch/gateway-contract";
import { InstantEvalApi } from "@langwatch/instant-eval-contract";
import type { BoundApis } from "@langwatch/process";
import { nlpInternalSecret, type ScopedSecrets } from "@langwatch/secrets";
import { TopicApi } from "@langwatch/topic-contract";

import type { EvaluationChannels } from "../evaluation.channels.ts";
import { NullLangevalsChannel } from "../null.langevals.channel.ts";
import { NullLanguageDetectionChannel } from "../null.language-detection.channel.ts";
import { HttpEvaluationMediaLinkChannel } from "./http.evaluation-media-link.channel.ts";
import { HttpLangevalsChannel } from "./http.langevals.channel.ts";
import { HttpLanguageDetectionChannel } from "./http.language-detection.channel.ts";

/**
 * langevals is posted to over HTTP when the deployment names its endpoint. The spend ledger and
 * kept Instant Evals results and topic clustering are bound to gateway, instant-eval and topic, not
 * peers, so each may keep depending on evaluation, directly or through gateway (record §5).
 */
export class HttpEvaluationChannels {
  static readonly requires = [] as const;
  static readonly binds = {
    spend: GatewayApi,
    instantEvalResults: InstantEvalApi,
    topics: TopicApi,
  } as const;

  static async create({
    config,
    secrets,
    bound,
  }: {
    config: EvaluationServerConfig;
    secrets: ScopedSecrets;
    bound: BoundApis<typeof HttpEvaluationChannels.binds>;
  }): Promise<EvaluationChannels> {
    const languageDetection = config.nlpServiceUrl
      ? await secrets.into(nlpInternalSecret, (internalSecret) =>
          HttpLanguageDetectionChannel.create({ config, nlpInternalSecret: internalSecret }),
        )
      : NullLanguageDetectionChannel.create();
    return {
      langevals: config.langevalsEndpoint
        ? HttpLangevalsChannel.create({ config })
        : NullLangevalsChannel.create(),
      languageDetection,
      spend: bound.spend,
      instantEvalResults: bound.instantEvalResults,
      topics: bound.topics,
      mediaLinks: HttpEvaluationMediaLinkChannel.create({
        policy: {
          blockLocal: config.blockLocalHttpCalls,
          allowedHosts: config.allowedProxyHosts,
          verifyTls: config.isSaas,
        },
      }),
    };
  }
}
