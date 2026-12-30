import { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import { GatewayApi } from "@langwatch/gateway-contract";
import {
  type InstantEvalJudgeServerConfig,
  isLangWatchJudgeHost,
} from "@langwatch/instant-eval-judge-contract";
import { createLogger, type Logger } from "@langwatch/observability";
import type { BoundApis } from "@langwatch/process";
import {
  anthropicApiKey,
  geminiApiKey,
  openAiApiKey,
  type ScopedSecrets,
  type SecretHandle,
} from "@langwatch/secrets";

import { instantEvalOpenAiOriginOf } from "../../rules/instant-eval-eu-endpoint.rules.ts";
import { cloudClassifierKeyOf } from "../../rules/instant-eval-judge-cloud-key.rules.ts";
import { classifierApiKey } from "../instant-eval-classifier.channel.ts";
import { hostedDecisionsApiKey } from "../instant-eval-hosted-decisions.channel.ts";
import type { InstantEvalJudgeChannels } from "../instant-eval-judge.channels.ts";
import {
  llmJudgeAnthropicApiKey,
  llmJudgeGeminiApiKey,
  llmJudgeOpenAiApiKey,
} from "../instant-eval-llm-judge.channel.ts";
import { HttpInstantEvalClassifierChannel } from "./http.instant-eval-classifier.channel.ts";
import { HttpInstantEvalDecisionModelChannel } from "./http.instant-eval-decision-model.channel.ts";
import {
  type GatewayLegs,
  HttpInstantEvalGatewayLegs,
} from "./http.instant-eval-gateway-legs.channel.ts";
import { HttpInstantEvalHostedDecisionsChannel } from "./http.instant-eval-hosted-decisions.channel.ts";
import { HttpInstantEvalLlmJudgeChannel } from "./http.instant-eval-llm-judge.channel.ts";

/** Classify calls go to LangWatch's classifier with its key, where LangWatch runs the install. */
export class HttpInstantEvalJudgeChannels {
  static readonly requires = [] as const;
  static readonly binds = { spend: GatewayApi, flags: FeatureFlagApi } as const;

  static async create({
    config,
    secrets,
    bound,
  }: {
    config: InstantEvalJudgeServerConfig;
    secrets: ScopedSecrets;
    bound: BoundApis<typeof HttpInstantEvalJudgeChannels.binds>;
  }): Promise<InstantEvalJudgeChannels> {
    const isCloud = isLangWatchJudgeHost(config);
    const cloudKey = (apiKey: string | undefined) => cloudClassifierKeyOf({ isCloud, apiKey });
    /** The router's own key when set, else the platform's key for the same provider. */
    const routerKey = ({
      own,
      platform,
    }: {
      own: SecretHandle<string | undefined>;
      platform: typeof openAiApiKey;
    }) => secrets.into(own, (key) => (key ? cloudKey(key) : secrets.into(platform, cloudKey)));
    const classifier = await secrets.into(classifierApiKey, (secretKey) => {
      const key = cloudKey(secretKey);
      if (!key.available) return void 0;
      return HttpInstantEvalClassifierChannel.create({
        apiKey: key.apiKey,
        ...(config.classifierBaseUrl ? { baseUrl: config.classifierBaseUrl } : {}),
        ...(config.classifierModel ? { model: config.classifierModel } : {}),
      });
    });
    const decisionModels = HttpInstantEvalDecisionModelChannel.create();
    const viaGateway = await HttpInstantEvalGatewayLegs.create({
      config,
      secrets,
      cloudKey,
      gateway: bound.spend,
      logger: defaultLogger,
    });
    if (viaGateway.outcome === "gateway") {
      return gatewayChannelsOf({
        legs: viaGateway,
        classifier,
        decisionModels,
        spend: bound.spend,
        flags: bound.flags,
      });
    }
    const openAiOrigin = directOpenAiOriginOf({ config, logger: defaultLogger });
    const decisionsKey = await routerKey({ own: hostedDecisionsApiKey, platform: openAiApiKey });
    const hostedDecisions = decisionsKey.available
      ? HttpInstantEvalHostedDecisionsChannel.create({ apiKey: decisionsKey.apiKey, openAiOrigin })
      : void 0;
    const anthropic = await routerKey({ own: llmJudgeAnthropicApiKey, platform: anthropicApiKey });
    const openAi = await routerKey({ own: llmJudgeOpenAiApiKey, platform: openAiApiKey });
    const gemini = await routerKey({ own: llmJudgeGeminiApiKey, platform: geminiApiKey });
    const llmJudge = HttpInstantEvalLlmJudgeChannel.create({
      keys: {
        ...(anthropic.available ? { anthropic_messages: anthropic.apiKey } : {}),
        ...(openAi.available ? { openai_responses: openAi.apiKey } : {}),
        ...(gemini.available ? { gemini_generate_content: gemini.apiKey } : {}),
      },
      openAiOrigin,
    });
    const { spend, flags } = bound;
    return { classifier, decisionModels, hostedDecisions, llmJudge, spend, flags };
  }
}

const defaultLogger: Logger = createLogger("langwatch:instant-evals:gateway");

/** The direct OpenAI origin; an unusable setting is logged and OpenAI's EU host is used. */
function directOpenAiOriginOf({
  config,
  logger,
}: {
  config: Pick<InstantEvalJudgeServerConfig, "openAiBaseUrl">;
  logger: Pick<Logger, "error">;
}): string {
  const { origin, refused } = instantEvalOpenAiOriginOf(config.openAiBaseUrl);
  if (refused) {
    logger.error(
      { problem: refused },
      "INSTANT_EVAL_OPENAI_BASE_URL is not an https URL; the OpenAI legs use OpenAI's EU host",
    );
  }
  return origin;
}

/** The channels when an operator asked for the gateway, its legs open or held shut. */
function gatewayChannelsOf({
  legs: { hostedDecisions, llmJudge, keyCheck },
  classifier,
  decisionModels,
  spend,
  flags,
}: {
  legs: Extract<GatewayLegs, { outcome: "gateway" }>;
  classifier: InstantEvalJudgeChannels["classifier"];
  decisionModels: InstantEvalJudgeChannels["decisionModels"];
  spend: InstantEvalJudgeChannels["spend"];
  flags: InstantEvalJudgeChannels["flags"];
}): InstantEvalJudgeChannels {
  const channels = { classifier, decisionModels, hostedDecisions, llmJudge, spend, flags };
  return keyCheck ? { ...channels, gatewayKeyCheck: keyCheck } : channels;
}
