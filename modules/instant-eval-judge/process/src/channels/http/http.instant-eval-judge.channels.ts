import { GatewayApi, parseVirtualKeyConfig } from "@langwatch/gateway-contract";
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

  static create({
    config,
    secrets,
    bound,
  }: {
    config: InstantEvalJudgeServerConfig;
    secrets: ScopedSecrets;
    bound: BoundApis<typeof HttpInstantEvalJudgeChannels.binds>;
  }): Promise<InstantEvalJudgeChannels> {
    return buildInstantEvalJudgeChannels({ config, secrets, bound, logger: defaultLogger });
  }
}

/** The channels `create` builds, with the gateway setup's logger named so a suite reads it. */
export async function buildInstantEvalJudgeChannels({
  config,
  secrets,
  bound,
  logger,
}: {
  config: InstantEvalJudgeServerConfig;
  secrets: ScopedSecrets;
  bound: BoundApis<typeof HttpInstantEvalJudgeChannels.binds>;
  logger: GatewayLogger;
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
    logger,
  });
  if (viaGateway.outcome === "gateway") {
    const { hostedDecisions, llmJudge } = viaGateway;
    return { classifier, decisionModels, hostedDecisions, llmJudge, spend: bound.spend };
  }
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

const defaultLogger: Logger = createLogger("langwatch:instant-evals:gateway");

/** How long a read of the gateway key's trace content is trusted before it is read again. */
const GATEWAY_KEY_RECHECK_MS = 60_000;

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

/** The one thing read of the gateway: the key's record, as `GatewayApi` answers it. */
interface KeyReader {
  findVirtualKeyBySecret(secret: string): Promise<{ config: unknown; revokedAt: unknown } | null>;
}

type GatewayKeyState = "structural" | "not_structural" | "unreadable";

async function readGatewayKey({
  gateway,
  apiKey,
  logger,
}: {
  gateway: KeyReader;
  apiKey: string;
  logger: GatewayLogger;
}): Promise<GatewayKeyState> {
  try {
    const record = await gateway.findVirtualKeyBySecret(apiKey);
    if (!record || record.revokedAt) return "not_structural";
    const isStructural = parseVirtualKeyConfig(record.config).traceContent === "structural";
    return isStructural ? "structural" : "not_structural";
  } catch (error) {
    logger.error(
      {
        errorClass: error instanceof Error ? error.constructor.name : typeof error,
        errorMessage: error instanceof Error ? error.message : void 0,
      },
      "Instant Evals gateway key could not be read; its legs skip until it can be",
    );
    return "unreadable";
  }
}

/**
 * What the gateway shows of its key now: found, not revoked and traces structure only. Read again
 * after a minute; a failed read is reported as unreadable, never as a bad key.
 */
function gatewayKeyCheckOf({
  gateway,
  apiKey,
  logger,
  now,
}: {
  gateway: KeyReader;
  apiKey: string;
  logger: GatewayLogger;
  now: () => number;
}): () => Promise<GatewayKeyState> {
  let checked: { at: number; state: GatewayKeyState } | undefined;
  return async () => {
    if (checked && now() - checked.at < GATEWAY_KEY_RECHECK_MS) return checked.state;
    const state = await readGatewayKey({ gateway, apiKey, logger });
    if (state === "not_structural") {
      logger.error(
        "Instant Evals gateway key is not found, revoked or not traceContent structural; its legs skip",
      );
    }
    checked = { at: now(), state };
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
  return secrets.into(gatewayApiKey, async (key) => {
    const baseUrl = config.gatewayBaseUrl;
    if (!baseUrl && !key) return { outcome: "direct" };
    if (!baseUrl || !key) {
      throw new InstantEvalGatewayMisconfiguredError("half_set");
    }
    const cloud = cloudKey(key);
    if (!cloud.available) {
      throw new InstantEvalGatewayMisconfiguredError("not_a_judging_host");
    }
    const { apiKey } = cloud;
    const check = gatewayKeyCheckOf({ gateway, apiKey, logger, now: Date.now });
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
