import { GatewayApi } from "@langwatch/gateway-contract";
import {
  InstantEvalGatewayMisconfiguredError,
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
import { nowEpochMs } from "@langwatch/time";

import { instantEvalOpenAiOriginOf } from "../../rules/instant-eval-eu-endpoint.rules.ts";
import {
  type InstantEvalGatewayKeyRecord,
  type InstantEvalGatewayKeyState,
  type InstantEvalGatewayKeyVerdict,
  instantEvalGatewayKeyVerdictOf,
  isInstantEvalGatewayKeyFresh,
} from "../../rules/instant-eval-gateway-key.rules.ts";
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
    const viaGateway = await gatewayLegsOf({
      config,
      secrets,
      cloudKey,
      gateway: bound.spend,
      logger: defaultLogger,
    });
    if (viaGateway.outcome === "gateway") {
      const { hostedDecisions, llmJudge } = viaGateway;
      return { classifier, decisionModels, hostedDecisions, llmJudge, spend: bound.spend };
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
    return { classifier, decisionModels, hostedDecisions, llmJudge, spend: bound.spend };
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

/** The levels the gateway setup logs at, injected so a suite reads what was said. */
type GatewayLogger = Pick<Logger, "warn" | "error">;

/** Whether the routed legs go through the gateway or call providers directly. */
type GatewayLegs =
  | { outcome: "direct" }
  | {
      outcome: "gateway";
      hostedDecisions: HttpInstantEvalHostedDecisionsChannel;
      llmJudge: HttpInstantEvalLlmJudgeChannel;
    };

/** The one thing read of the gateway: the key's record. */
interface KeyReader {
  findVirtualKeyBySecret(secret: string): Promise<InstantEvalGatewayKeyRecord>;
}

async function gatewayKeyVerdictOf({
  gateway,
  apiKey,
}: {
  gateway: KeyReader;
  apiKey: string;
}): Promise<InstantEvalGatewayKeyVerdict> {
  try {
    return instantEvalGatewayKeyVerdictOf({ record: await gateway.findVirtualKeyBySecret(apiKey) });
  } catch (error) {
    return instantEvalGatewayKeyVerdictOf({ error });
  }
}

/**
 * The key's state now, read again after a minute; the closure holds the one read, since a channel
 * keeps no service. A failed lookup is logged and reported as unreadable, never as a bad key.
 */
function gatewayKeyCheckOf({
  gateway,
  apiKey,
  logger,
}: {
  gateway: KeyReader;
  apiKey: string;
  logger: GatewayLogger;
}): () => Promise<InstantEvalGatewayKeyState> {
  let checked: { at: number; state: InstantEvalGatewayKeyState } | undefined;
  return async () => {
    if (checked && isInstantEvalGatewayKeyFresh({ checkedAt: checked.at, now: nowEpochMs() })) {
      return checked.state;
    }
    const verdict = await gatewayKeyVerdictOf({ gateway, apiKey });
    const { state } = verdict;
    if (verdict.event) logger.error(verdict.event.fields ?? {}, verdict.event.message);
    checked = { at: nowEpochMs(), state };
    return state;
  };
}

/**
 * The routed backend legs on the gateway virtual key. With neither setting they call providers
 * directly; any other unusable gateway refuses boot, never a fallback (ADR-190 decision 15).
 */
function gatewayLegsOf({
  config,
  secrets,
  cloudKey,
  gateway,
  logger,
}: {
  config: Pick<InstantEvalJudgeServerConfig, "gatewayBaseUrl">;
  secrets: ScopedSecrets;
  cloudKey: (apiKey: string | undefined) => ReturnType<typeof cloudClassifierKeyOf>;
  gateway: KeyReader;
  logger: GatewayLogger;
}): Promise<GatewayLegs> {
  return secrets.into(gatewayApiKey, async (secret) => {
    const baseUrl = config.gatewayBaseUrl;
    if (!baseUrl && !secret) return { outcome: "direct" };
    if (!baseUrl || !secret) {
      throw new InstantEvalGatewayMisconfiguredError("half_set");
    }
    const cloud = cloudKey(secret);
    if (!cloud.available) {
      throw new InstantEvalGatewayMisconfiguredError("not_a_judging_host");
    }
    const { apiKey } = cloud;
    const check = gatewayKeyCheckOf({ gateway, apiKey, logger });
    const state = await check();
    if (state !== "structural") {
      throw new InstantEvalGatewayMisconfiguredError(
        state === "unreadable" ? "key_unreadable" : "key_not_structural",
      );
    }
    const gatewayGuard = async () => (await check()) === "structural";
    return {
      outcome: "gateway",
      hostedDecisions: HttpInstantEvalHostedDecisionsChannel.create({
        apiKey,
        gatewayBaseUrl: baseUrl,
        gatewayGuard,
        logger,
      }),
      llmJudge: HttpInstantEvalLlmJudgeChannel.create({
        keys: {
          anthropic_messages: apiKey,
          openai_responses: apiKey,
          gemini_generate_content: apiKey,
        },
        gatewayBaseUrl: baseUrl,
        gatewayGuard,
        logger,
      }),
    };
  });
}
