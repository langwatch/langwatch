import { GatewayApi } from "@langwatch/gateway-contract";
import {
  type InstantEvalJudgeServerConfig,
  isLangWatchJudgeHost,
} from "@langwatch/instant-eval-judge-contract";
import type { BoundApis } from "@langwatch/process";
import {
  anthropicApiKey,
  geminiApiKey,
  openAiApiKey,
  type ScopedSecrets,
  type SecretHandle,
} from "@langwatch/secrets";

import { cloudClassifierKeyOf } from "../../rules/instant-eval-judge-cloud-key.rules.ts";
import { classifierApiKey } from "../instant-eval-classifier.channel.ts";
import { hostedDecisionsApiKey } from "../instant-eval-hosted-decisions.channel.ts";
import type { InstantEvalJudgeChannels } from "../instant-eval-judge.channels.ts";
import {
  gatewayApiKey,
  llmJudgeAnthropicApiKey,
  llmJudgeGeminiApiKey,
  llmJudgeOpenAiApiKey,
} from "../instant-eval-llm-judge.channel.ts";
import { HttpInstantEvalClassifierChannel } from "./http.instant-eval-classifier.channel.ts";
import { HttpInstantEvalDecisionModelChannel } from "./http.instant-eval-decision-model.channel.ts";
import { HttpInstantEvalHostedDecisionsChannel } from "./http.instant-eval-hosted-decisions.channel.ts";
import { HttpInstantEvalLlmJudgeChannel } from "./http.instant-eval-llm-judge.channel.ts";

/** Classify calls go to LangWatch's classifier with its key, where LangWatch runs the install. */
export class HttpInstantEvalJudgeChannels {
  static readonly requires = [] as const;
  static readonly binds = { spend: GatewayApi } as const;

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
    const viaGateway = await gatewayLegsOf({ config, secrets, cloudKey });
    if (viaGateway) return { classifier, decisionModels, ...viaGateway, spend: bound.spend };
    const decisionsKey = await routerKey({ own: hostedDecisionsApiKey, platform: openAiApiKey });
    const hostedDecisions = decisionsKey.available
      ? HttpInstantEvalHostedDecisionsChannel.create({ apiKey: decisionsKey.apiKey })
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
    });
    return { classifier, decisionModels, hostedDecisions, llmJudge, spend: bound.spend };
  }
}

/** The routed backend legs on the gateway virtual key, or nothing unless origin and key are set. */
function gatewayLegsOf({
  config,
  secrets,
  cloudKey,
}: {
  config: InstantEvalJudgeServerConfig;
  secrets: ScopedSecrets;
  cloudKey: (apiKey: string | undefined) => ReturnType<typeof cloudClassifierKeyOf>;
}) {
  return secrets.into(gatewayApiKey, (key) => {
    const cloud = cloudKey(key);
    const baseUrl = config.gatewayBaseUrl;
    if (!baseUrl || !cloud.available) return void 0;
    const { apiKey } = cloud;
    return {
      hostedDecisions: HttpInstantEvalHostedDecisionsChannel.create({
        apiKey,
        gatewayBaseUrl: baseUrl,
      }),
      llmJudge: HttpInstantEvalLlmJudgeChannel.create({
        keys: {
          anthropic_messages: apiKey,
          openai_responses: apiKey,
          gemini_generate_content: apiKey,
        },
        gatewayBaseUrl: baseUrl,
      }),
    };
  });
}
