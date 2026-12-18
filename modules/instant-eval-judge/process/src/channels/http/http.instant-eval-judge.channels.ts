import { GatewayApi } from "@langwatch/gateway-contract";
import {
  InstantEvalGatewayMisconfiguredError,
  type InstantEvalGatewayProblem,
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

import {
  type InstantEvalGatewayKeyRecord,
  type InstantEvalGatewayKeyState,
  type InstantEvalGatewayKeyVerdict,
  INSTANT_EVAL_GATEWAY_KEY_READ_DEADLINE_MS,
  instantEvalGatewayKeyVerdictOf,
  isInstantEvalGatewayKeyFresh,
} from "../../rules/instant-eval-gateway-key.rules.ts";
import { cloudClassifierKeyOf } from "../../rules/instant-eval-judge-cloud-key.rules.ts";
import { classifierApiKey } from "../instant-eval-classifier.channel.ts";
import { hostedDecisionsApiKey } from "../instant-eval-hosted-decisions.channel.ts";
import type {
  InstantEvalGatewayKeyCheck,
  InstantEvalJudgeChannels,
} from "../instant-eval-judge.channels.ts";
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

  static create(setup: {
    config: InstantEvalJudgeServerConfig;
    secrets: ScopedSecrets;
    bound: BoundApis<typeof HttpInstantEvalJudgeChannels.binds>;
  }): Promise<InstantEvalJudgeChannels> {
    return httpInstantEvalJudgeChannelsOf({ ...setup, logger: defaultLogger });
  }
}

/** The live channels, logging the gateway setup to `logger`, so a suite reads what was said. */
export async function httpInstantEvalJudgeChannelsOf({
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
    return gatewayChannelsOf({ legs: viaGateway, classifier, decisionModels, spend: bound.spend });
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

/** The channels when an operator asked for the gateway, its legs open or held shut. */
function gatewayChannelsOf({
  legs: { hostedDecisions, llmJudge, keyCheck },
  classifier,
  decisionModels,
  spend,
}: {
  legs: Extract<GatewayLegs, { outcome: "gateway" }>;
  classifier: InstantEvalJudgeChannels["classifier"];
  decisionModels: InstantEvalJudgeChannels["decisionModels"];
  spend: InstantEvalJudgeChannels["spend"];
}): InstantEvalJudgeChannels {
  const channels = { classifier, decisionModels, hostedDecisions, llmJudge, spend };
  if (!keyCheck) return { ...channels, isViaGateway: true };
  return { ...channels, isViaGateway: true, gatewayKeyCheck: keyCheck };
}

const defaultLogger: Logger = createLogger("langwatch:instant-evals:gateway");

/** The levels the gateway setup logs at, injected so a suite reads what was said. */
type GatewayLogger = Pick<Logger, "warn" | "error">;

/** Whether the routed legs go through the gateway or call providers directly. */
type GatewayLegs =
  | { outcome: "direct" }
  | {
      outcome: "gateway";
      hostedDecisions: HttpInstantEvalHostedDecisionsChannel;
      llmJudge: HttpInstantEvalLlmJudgeChannel;
      /** Absent when a setting already keeps the legs shut, so there is no key to read. */
      keyCheck?: InstantEvalGatewayKeyCheck;
    };

/** The one thing read of the gateway: the key's record. */
interface KeyReader {
  findVirtualKeyBySecret(secret: string): Promise<InstantEvalGatewayKeyRecord>;
}

/** A read of the key that did not answer in time; it counts as unreadable, like any failed read. */
class InstantEvalGatewayKeyReadTimeoutError extends Error {
  constructor(deadlineMs: number) {
    super(`the gateway key lookup did not answer within ${deadlineMs} ms`);
    this.name = "InstantEvalGatewayKeyReadTimeoutError";
  }
}

/** The lookup's answer, or a rejection once the deadline passes first. */
async function withinDeadline<T>(lookup: Promise<T>, deadlineMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () => reject(new InstantEvalGatewayKeyReadTimeoutError(deadlineMs)),
      deadlineMs,
    );
  });
  try {
    return await Promise.race([lookup, deadline]);
  } finally {
    clearTimeout(timer);
  }
}

async function gatewayKeyVerdictOf({
  gateway,
  apiKey,
}: {
  gateway: KeyReader;
  apiKey: string;
}): Promise<InstantEvalGatewayKeyVerdict> {
  try {
    const record = await withinDeadline(
      gateway.findVirtualKeyBySecret(apiKey),
      INSTANT_EVAL_GATEWAY_KEY_READ_DEADLINE_MS,
    );
    return instantEvalGatewayKeyVerdictOf({ record });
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
    if (verdict.event) logger.error(verdict.event.fields, verdict.event.message);
    checked = { at: nowEpochMs(), state };
    return state;
  };
}

/**
 * The key's first check at start, and the guard every gateway leg asks: closed until that check
 * has run, then open only while the minute re-read finds the key structural. A bad or unreadable
 * key is logged by the check and never refuses start (ADR-190 decision 15).
 */
function gatewayKeyGateOf(check: () => Promise<InstantEvalGatewayKeyState>): {
  keyCheck: InstantEvalGatewayKeyCheck;
  gatewayGuard: () => Promise<boolean>;
} {
  let started = false;
  return {
    keyCheck: {
      verify: async () => {
        await check();
        started = true;
      },
    },
    gatewayGuard: async () => started && (await check()) === "structural",
  };
}

/**
 * Held in place of the virtual key by legs a gateway problem keeps shut, so they skip at the
 * guard as unavailable rather than as not configured. The guard never opens, so it is never sent.
 */
const SHUT_LEG_KEY = "instant-eval-gateway-legs-shut";

/**
 * Legs for a gateway the settings cannot honour: logged once at error under the problem's code,
 * then every leg skips as unavailable, holding no key or origin and never using provider keys.
 * Every wire still counts as held, so a route table naming them boots (ADR-190 decision 15).
 */
function shutGatewayLegsOf({
  problem,
  logger,
}: {
  problem: InstantEvalGatewayProblem;
  logger: GatewayLogger;
}): GatewayLegs {
  const error = new InstantEvalGatewayMisconfiguredError(problem);
  logger.error(
    { problem, errorClass: error.name },
    `${error.message}; its legs skip until it is fixed`,
  );
  const gatewayGuard = async () => false;
  return {
    outcome: "gateway",
    hostedDecisions: HttpInstantEvalHostedDecisionsChannel.create({
      apiKey: SHUT_LEG_KEY,
      gatewayGuard,
      logger,
    }),
    llmJudge: HttpInstantEvalLlmJudgeChannel.create({
      keys: {
        anthropic_messages: SHUT_LEG_KEY,
        openai_responses: SHUT_LEG_KEY,
        gemini_generate_content: SHUT_LEG_KEY,
      },
      gatewayGuard,
      logger,
    }),
  };
}

/** Whether an origin is an https URL, so the virtual key never travels in clear. */
function isHttpsUrl(value: string): boolean {
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * The routed backend legs on the gateway virtual key; with neither setting they call providers
 * directly. A half-set gateway, an origin that is not https, or a host that does not run the
 * judge keeps the legs shut, never a fallback nor a refused start (ADR-190 decision 15).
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
    if (!baseUrl || !secret) return shutGatewayLegsOf({ problem: "half_set", logger });
    if (!isHttpsUrl(baseUrl)) return shutGatewayLegsOf({ problem: "base_url_not_https", logger });
    const cloud = cloudKey(secret);
    if (!cloud.available) return shutGatewayLegsOf({ problem: "not_a_judging_host", logger });
    const { apiKey } = cloud;
    const { keyCheck, gatewayGuard } = gatewayKeyGateOf(
      gatewayKeyCheckOf({ gateway, apiKey, logger }),
    );
    return {
      outcome: "gateway",
      keyCheck,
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
