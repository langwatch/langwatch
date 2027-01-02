/**
 * The routed legs' road to the LangWatch gateway: the virtual key's checks, the legs on it, and
 * legs held shut when the settings cannot be honoured. Nothing here ever refuses start
 * (ADR-190 decision 15).
 */
import {
  InstantEvalGatewayMisconfiguredError,
  type InstantEvalGatewayKeyVariable,
  type InstantEvalGatewayProblem,
  type InstantEvalJudgeServerConfig,
} from "@langwatch/instant-eval-judge-contract";
import type { Logger } from "@langwatch/observability";
import type { ScopedSecrets } from "@langwatch/secrets";
import { nowEpochMs } from "@langwatch/time";

import {
  type InstantEvalGatewayKeyRecord,
  type InstantEvalGatewayKeyState,
  type InstantEvalGatewayKeyUse,
  type InstantEvalGatewayKeyVerdict,
  INSTANT_EVAL_GATEWAY_KEY_READ_DEADLINE_MS,
  instantEvalGatewayKeyVerdictOf,
  isInstantEvalGatewayKeyFresh,
} from "../../rules/instant-eval-gateway-key.rules.ts";
import type { cloudClassifierKeyOf } from "../../rules/instant-eval-judge-cloud-key.rules.ts";
import type { InstantEvalGatewayKeyCheck } from "../instant-eval-judge.channels.ts";
import { gatewayApiKey, searchGatewayApiKey } from "../instant-eval-llm-judge.channel.ts";
import { HttpInstantEvalHostedDecisionsChannel } from "./http.instant-eval-hosted-decisions.channel.ts";
import { HttpInstantEvalLlmJudgeChannel } from "./http.instant-eval-llm-judge.channel.ts";

/** Each gateway key's secret, the variable that holds it, and what a log calls its legs. */
const KEYS = {
  checks: {
    secret: gatewayApiKey,
    variable: "INSTANT_EVAL_GATEWAY_API_KEY",
    legs: "its legs",
  },
  smart_search: {
    secret: searchGatewayApiKey,
    variable: "INSTANT_EVAL_SEARCH_GATEWAY_API_KEY",
    legs: "the search bar's legs",
  },
} as const satisfies Record<
  InstantEvalGatewayKeyUse,
  { secret: typeof gatewayApiKey; variable: InstantEvalGatewayKeyVariable; legs: string }
>;

/** The routed legs on the gateway, or `direct` when no gateway setting is set. */
export class HttpInstantEvalGatewayLegs {
  /**
   * Builds the legs of one key; the key is read only once the process has started. For
   * `smart_search`, `direct` means the key is unset and searches take the legs of every check.
   */
  static async create({
    config,
    secrets,
    cloudKey,
    gateway,
    logger,
    keyUse = "checks",
  }: {
    config: Pick<InstantEvalJudgeServerConfig, "gatewayBaseUrl">;
    secrets: ScopedSecrets;
    cloudKey: (apiKey: string | undefined) => ReturnType<typeof cloudClassifierKeyOf>;
    gateway: KeyReader;
    logger: GatewayLogger;
    keyUse?: InstantEvalGatewayKeyUse;
  }): Promise<GatewayLegs> {
    return gatewayLegsOf({ config, secrets, cloudKey, gateway, logger, keyUse });
  }
}

/** The levels the gateway setup logs at, injected so a suite reads what was said. */
export type GatewayLogger = Pick<Logger, "warn" | "error">;

/** Whether the routed legs go through the gateway or call providers directly. */
export type GatewayLegs =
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
  keyUse,
}: {
  gateway: KeyReader;
  apiKey: string;
  keyUse: InstantEvalGatewayKeyUse;
}): Promise<InstantEvalGatewayKeyVerdict> {
  try {
    const record = await withinDeadline(
      gateway.findVirtualKeyBySecret(apiKey),
      INSTANT_EVAL_GATEWAY_KEY_READ_DEADLINE_MS,
    );
    return instantEvalGatewayKeyVerdictOf({ record }, keyUse);
  } catch (error) {
    return instantEvalGatewayKeyVerdictOf({ error }, keyUse);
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
  keyUse,
}: {
  gateway: KeyReader;
  apiKey: string;
  logger: GatewayLogger;
  keyUse: InstantEvalGatewayKeyUse;
}): () => Promise<InstantEvalGatewayKeyState> {
  let checked: { at: number; state: InstantEvalGatewayKeyState } | undefined;
  let inFlight: Promise<InstantEvalGatewayKeyState> | undefined;
  const read = async () => {
    const verdict = await gatewayKeyVerdictOf({ gateway, apiKey, keyUse });
    const { state } = verdict;
    if (verdict.event) logger.error(verdict.event.fields, verdict.event.message);
    checked = { at: nowEpochMs(), state };
    return state;
  };
  return async () => {
    if (checked && isInstantEvalGatewayKeyFresh({ checkedAt: checked.at, now: nowEpochMs() })) {
      return checked.state;
    }
    inFlight ??= read().finally(() => {
      inFlight = undefined;
    });
    return inFlight;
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
  keyUse,
}: {
  problem: InstantEvalGatewayProblem;
  logger: GatewayLogger;
  keyUse: InstantEvalGatewayKeyUse;
}): GatewayLegs {
  const error = new InstantEvalGatewayMisconfiguredError(problem, KEYS[keyUse].variable);
  logger.error(
    { problem, errorClass: error.name },
    `${error.message}; ${KEYS[keyUse].legs} skip until it is fixed`,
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
  keyUse,
}: {
  config: Pick<InstantEvalJudgeServerConfig, "gatewayBaseUrl">;
  secrets: ScopedSecrets;
  cloudKey: (apiKey: string | undefined) => ReturnType<typeof cloudClassifierKeyOf>;
  gateway: KeyReader;
  logger: GatewayLogger;
  keyUse: InstantEvalGatewayKeyUse;
}): Promise<GatewayLegs> {
  const shut = (problem: InstantEvalGatewayProblem) =>
    shutGatewayLegsOf({ problem, logger, keyUse });
  return secrets.into(KEYS[keyUse].secret, async (secret) => {
    const baseUrl = config.gatewayBaseUrl;
    // The origin alone says nothing of the search key, which is optional on top of it.
    if (!secret && (!baseUrl || keyUse === "smart_search")) return { outcome: "direct" };
    if (!baseUrl || !secret) return shut("half_set");
    if (!isHttpsUrl(baseUrl)) return shut("base_url_not_https");
    const cloud = cloudKey(secret);
    if (!cloud.available) return shut("not_a_judging_host");
    const { apiKey } = cloud;
    const { keyCheck, gatewayGuard } = gatewayKeyGateOf(
      gatewayKeyCheckOf({ gateway, apiKey, logger, keyUse }),
    );
    return {
      outcome: "gateway",
      keyCheck,
      hostedDecisions: HttpInstantEvalHostedDecisionsChannel.create({
        apiKey,
        gatewayBaseUrl: baseUrl,
        gatewayGuard,
        gatewayKeyUse: keyUse,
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
        gatewayKeyUse: keyUse,
        logger,
      }),
    };
  });
}
