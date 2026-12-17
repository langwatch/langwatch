import { GatewayApi, parseVirtualKeyConfig } from "@langwatch/gateway-contract";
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
    const viaGateway = await gatewayLegsOf({ config, secrets, cloudKey, gateway: bound.spend });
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
}

const defaultLogger: Logger = createLogger("langwatch:instant-evals:gateway");

/** How long a read of the gateway key's trace content is trusted before it is read again. */
const GATEWAY_KEY_RECHECK_MS = 60_000;

/** The two levels the gateway setup logs at, injected so a test reads what was said. */
type GatewayLogger = Pick<Logger, "error">;

type GatewayLegs =
  | { outcome: "direct" }
  | {
      outcome: "gateway";
      hostedDecisions: HttpInstantEvalHostedDecisionsChannel;
      llmJudge: HttpInstantEvalLlmJudgeChannel;
    };

/** The gateway settings cannot be honoured, so the judge refuses to boot rather than go direct. */
export class InstantEvalGatewayMisconfiguredError extends Error {
  constructor(reason: string) {
    super(`Instant Evals gateway: ${reason}`);
    this.name = "InstantEvalGatewayMisconfiguredError";
  }
}

/** The one thing read of the gateway: the key's record, as `GatewayApi` answers it. */
interface KeyReader {
  findVirtualKeyBySecret(secret: string): Promise<{ config: unknown; revokedAt: unknown } | null>;
}

async function isKeyStructural({
  gateway,
  apiKey,
}: {
  gateway: KeyReader;
  apiKey: string;
}): Promise<boolean> {
  const record = await gateway.findVirtualKeyBySecret(apiKey);
  if (!record || record.revokedAt) return false;
  return parseVirtualKeyConfig(record.config).traceContent === "structural";
}

/**
 * Whether the gateway may be sent customers' text now: the key exists, is not revoked and traces
 * structure only. Read again every minute; a failed read counts as not allowed.
 */
function gatewayGuardOf({
  gateway,
  apiKey,
  logger,
  now,
}: {
  gateway: KeyReader;
  apiKey: string;
  logger: GatewayLogger;
  now: () => number;
}): () => Promise<boolean> {
  let checked: { at: number; allowed: boolean } | undefined;
  return async () => {
    if (checked && now() - checked.at < GATEWAY_KEY_RECHECK_MS) return checked.allowed;
    const allowed = await isKeyStructural({ gateway, apiKey }).catch(() => false);
    if (!allowed) {
      logger.error(
        "Instant Evals gateway key is missing, revoked, unreadable or not traceContent structural; its legs skip",
      );
    }
    checked = { at: now(), allowed };
    return allowed;
  };
}

/**
 * The routed backend legs on the gateway virtual key. With neither setting they call providers
 * directly; any other unusable gateway refuses boot, never a fallback (ADR-190 decision 15).
 */
export function gatewayLegsOf({
  config,
  secrets,
  cloudKey,
  gateway,
  logger = defaultLogger,
  now = Date.now,
}: {
  config: Pick<InstantEvalJudgeServerConfig, "gatewayBaseUrl">;
  secrets: ScopedSecrets;
  cloudKey: (apiKey: string | undefined) => ReturnType<typeof cloudClassifierKeyOf>;
  gateway: KeyReader;
  logger?: GatewayLogger;
  now?: () => number;
}): Promise<GatewayLegs> {
  return secrets.into(gatewayApiKey, async (key) => {
    const baseUrl = config.gatewayBaseUrl;
    if (!baseUrl && !key) return { outcome: "direct" };
    if (!baseUrl || !key) {
      throw new InstantEvalGatewayMisconfiguredError(
        `set both INSTANT_EVAL_GATEWAY_BASE_URL and INSTANT_EVAL_GATEWAY_API_KEY, or neither; ${baseUrl ? "the key" : "the origin"} is missing`,
      );
    }
    const cloud = cloudKey(key);
    if (!cloud.available) {
      throw new InstantEvalGatewayMisconfiguredError(
        "the gateway is set on a host that does not run the judge; unset it there",
      );
    }
    const { apiKey } = cloud;
    const gatewayGuard = gatewayGuardOf({ gateway, apiKey, logger, now });
    if (!(await gatewayGuard())) {
      throw new InstantEvalGatewayMisconfiguredError(
        "the gateway key is not found, is revoked, or is not minted with traceContent structural",
      );
    }
    return {
      outcome: "gateway",
      hostedDecisions: HttpInstantEvalHostedDecisionsChannel.create({
        apiKey,
        gatewayBaseUrl: baseUrl,
        gatewayGuard,
      }),
      llmJudge: HttpInstantEvalLlmJudgeChannel.create({
        keys: {
          anthropic_messages: apiKey,
          openai_responses: apiKey,
          gemini_generate_content: apiKey,
        },
        gatewayBaseUrl: baseUrl,
        gatewayGuard,
      }),
    };
  });
}
