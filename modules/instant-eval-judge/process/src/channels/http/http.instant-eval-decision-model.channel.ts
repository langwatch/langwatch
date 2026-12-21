/**
 * An own decision model over HTTP: one POST per text with the organization's key, to the
 * endpoint the catalogue builds (ADR-182 decisions 5, 8 and 9). The provider's own error text is
 * never read into a result or a log; only the status is.
 */

import {
  INSTANT_EVAL_CLASSIFIER_LIMITS,
  instantEvalSkipped,
  instantEvalTextBudget,
  readClassifierVerdicts,
  type InstantEvalJudgement,
  type InstantEvalSkipReason,
  type InstantEvalTextFitting,
} from "@langwatch/instant-eval-judge-contract";
import { createLogger, type Logger } from "@langwatch/observability";
import { type Dispatcher, fetch as undiciFetch } from "undici";

import {
  instantEvalTextFittingFieldOf,
  prepareInstantEvalText,
} from "../../rules/instant-eval-classifier-text.rules.ts";
import {
  decisionFailureOf,
  decisionRequestBodyOf,
  isGatewayBudgetRefusal,
  isKeyRefusal,
  parseDecisionResponse,
} from "../../rules/instant-eval-decision-wire.rules.ts";
import type {
  InstantEvalDecisionModelAnswer,
  InstantEvalDecisionModelChannel,
  InstantEvalDecisionModelRequest,
} from "../instant-eval-decision-model.channel.ts";

const defaultLogger: Logger = createLogger("langwatch:instant-evals:decision-model");

type DecisionModelLogger = Pick<Logger, "warn" | "error">;

const MAX_ATTEMPTS = 3;
const MAX_WAIT_MS = 10_000;
const REQUEST_TIMEOUT_MS = 60_000;

type Sleep = (ms: number, signal?: AbortSignal) => Promise<void>;

export class HttpInstantEvalDecisionModelChannel implements InstantEvalDecisionModelChannel {
  private constructor(
    private readonly dispatcher: Dispatcher | undefined,
    private readonly sleep: Sleep,
    private readonly settings: { maxAttempts: number; logger: DecisionModelLogger },
  ) {}

  /**
   * `dispatcher` is a suite's stand-in for the socket; undici's global pool otherwise.
   * `maxAttempts` is 1 for a caller that paces every send itself, as the router's hosted leg does.
   */
  static create({
    dispatcher,
    sleep = abortableSleep,
    maxAttempts = MAX_ATTEMPTS,
    logger = defaultLogger,
  }: {
    dispatcher?: Dispatcher;
    sleep?: Sleep;
    maxAttempts?: number;
    logger?: DecisionModelLogger;
  } = {}): HttpInstantEvalDecisionModelChannel {
    return new HttpInstantEvalDecisionModelChannel(dispatcher, sleep, { maxAttempts, logger });
  }

  async classify(
    { text, questions, decisionModel, isBilledToLangWatch }: InstantEvalDecisionModelRequest,
    signal?: AbortSignal,
  ): Promise<InstantEvalDecisionModelAnswer> {
    const limits = INSTANT_EVAL_CLASSIFIER_LIMITS;
    const budgetTokens = instantEvalTextBudget({ questions, limits });
    if (budgetTokens === 0) return instantEvalSkipped("classifier_input_too_large");
    const prepared = prepareInstantEvalText({ text, budgetTokens, limits });
    this.logFitting({ model: decisionModel.model, fitting: prepared.fitting });
    const body = JSON.stringify(
      decisionRequestBodyOf({
        wire: decisionModel.wire,
        providerModel: decisionModel.providerModel,
        text: prepared.text,
        questions,
      }),
    );

    let lastReason: InstantEvalSkipReason = "classifier_provider_unavailable";
    // The AI gateway applies its key's limits and fallback itself; a retry here only spends them.
    const maxAttempts = decisionModel.meteredBy === "gateway" ? 1 : this.settings.maxAttempts;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const sent = await this.send({
        endpoint: decisionModel.endpoint,
        authorization: authorizationHeaderOf(decisionModel),
        traceHeaders: gatewayTraceHeadersOf(decisionModel),
        body,
        isOwnModel: !isBilledToLangWatch,
        isGatewayMetered: decisionModel.meteredBy === "gateway",
        isOperatorGatewayKey: isOperatorGatewayKeyOf({ decisionModel, isBilledToLangWatch }),
        signal,
      });
      if (sent.kind === "answered") {
        const response = parseDecisionResponse({ wire: decisionModel.wire, body: sent.body });
        if (!response)
          return this.skip({
            reason: "classifier_provider_unavailable",
            model: decisionModel.model,
          });
        return {
          verdicts: readClassifierVerdicts({ questions, response }),
          ...billedTokensOf({ isBilledToLangWatch, response }),
          ...ownKeyUsageOf({ isBilledToLangWatch, response }),
          isTextTruncated: prepared.isTruncated,
          ...instantEvalTextFittingFieldOf([prepared.fitting]),
        };
      }
      if (sent.kind === "failed" && sent.failure.kind === "final") {
        return this.skip({
          reason: sent.failure.reason,
          model: decisionModel.model,
          status: sent.status,
        });
      }
      lastReason = sent.kind === "failed" ? sent.failure.reason : "classifier_provider_unavailable";
      if (attempt < maxAttempts)
        await this.sleep(waitMs({ attempt, retryAfter: sent.retryAfter }), signal);
    }
    return this.skip({ reason: lastReason, model: decisionModel.model });
  }

  private async send({
    endpoint,
    authorization,
    traceHeaders,
    body,
    isOwnModel,
    isGatewayMetered,
    isOperatorGatewayKey,
    signal,
  }: {
    endpoint: string;
    authorization: Readonly<Record<string, string>>;
    traceHeaders: Readonly<Record<string, string>>;
    body: string;
    isOwnModel: boolean;
    isGatewayMetered: boolean;
    isOperatorGatewayKey: boolean;
    signal: AbortSignal | undefined;
  }): Promise<
    | Readonly<{ kind: "answered"; body: unknown }>
    | Readonly<{
        kind: "failed";
        status: number;
        failure: ReturnType<typeof decisionFailureOf>;
        retryAfter: string | null;
      }>
    | Readonly<{ kind: "unreachable"; retryAfter: null }>
  > {
    try {
      const response = await undiciFetch(endpoint, {
        method: "POST",
        // A redirect would carry the key to another host; undici keeps `api-key` cross-origin.
        redirect: "error",
        headers: { ...authorization, ...traceHeaders, "content-type": "application/json" },
        body,
        signal: requestSignal(signal),
        ...(this.dispatcher ? { dispatcher: this.dispatcher } : {}),
      });
      if (response.status === 200) {
        const parsed: unknown = await response.json().catch(() => undefined);
        return { kind: "answered", body: parsed };
      }
      const isBudgetExceeded =
        isGatewayMetered &&
        response.status === 402 &&
        isGatewayBudgetRefusal(await response.json().catch(() => undefined));
      await response.body?.cancel().catch(() => undefined);
      if (isOperatorGatewayKey && isKeyRefusal(response.status)) {
        this.settings.logger.error(
          { status: response.status },
          "Instant Evals gateway key was refused by the gateway; its legs skip",
        );
      }
      return {
        kind: "failed",
        status: response.status,
        failure: decisionFailureOf({
          status: response.status,
          isOwnModel,
          isGatewayMetered,
          isBudgetExceeded,
          isOperatorGatewayKey,
        }),
        retryAfter: response.headers.get("retry-after"),
      };
    } catch (error) {
      if (signal?.aborted) throw error;
      return { kind: "unreachable", retryAfter: null };
    }
  }

  private logFitting({
    model,
    fitting,
  }: {
    model: string;
    fitting: InstantEvalTextFitting | undefined;
  }): void {
    if (!fitting) return;
    this.settings.logger.warn(
      { model, ...fitting },
      "Instant Evals shortened the text to fit the judge; the verdict was read from the shortened text",
    );
  }

  private skip({
    reason,
    model,
    status,
  }: {
    reason: InstantEvalSkipReason;
    model: string;
    status?: number;
  }): InstantEvalJudgement {
    this.settings.logger.warn({ model, reason, status }, "Own decision model call did not answer");
    return instantEvalSkipped(reason);
  }
}

/** LangWatch's own gateway key: the gateway meters the call and LangWatch, not a customer, pays. */
function isOperatorGatewayKeyOf({
  decisionModel,
  isBilledToLangWatch,
}: Pick<InstantEvalDecisionModelRequest, "decisionModel" | "isBilledToLangWatch">): boolean {
  return decisionModel.meteredBy === "gateway" && Boolean(isBilledToLangWatch);
}

/** Azure takes its key in `api-key`, Gemini in `x-goog-api-key`; the rest take a bearer token. */
function authorizationHeaderOf({
  authHeader,
  apiKey,
}: InstantEvalDecisionModelRequest["decisionModel"]): Readonly<Record<string, string>> {
  if (authHeader === "api_key") return { "api-key": apiKey };
  if (authHeader === "goog_api_key") return { "x-goog-api-key": apiKey };
  return { authorization: `Bearer ${apiKey}` };
}

/** Only our own AI gateway is told the caller's trace; a customer's provider never is. */
function gatewayTraceHeadersOf({
  meteredBy,
  gatewayTrace,
}: InstantEvalDecisionModelRequest["decisionModel"]): Readonly<Record<string, string>> {
  if (meteredBy !== "gateway" || !gatewayTrace) return {};
  return {
    traceparent: gatewayTrace.traceparent,
    "x-langwatch-metadata": JSON.stringify(gatewayTrace.metadata),
  };
}

/**
 * An own model bills the organization, so LangWatch bills nothing for it (ADR-182). A send billed
 * to LangWatch carries every token the provider reports, input and output alike.
 */
function billedTokensOf({
  isBilledToLangWatch,
  response,
}: {
  isBilledToLangWatch: boolean | undefined;
  response: { usage?: { input_tokens?: number; output_tokens?: number } | undefined };
}): { inputTokens: number; outputTokens?: number } {
  if (!isBilledToLangWatch) return { inputTokens: 0 };
  const outputTokens = response.usage?.output_tokens;
  return {
    inputTokens: response.usage?.input_tokens ?? 0,
    ...(outputTokens === undefined ? {} : { outputTokens }),
  };
}

/** The provider's tokens on the organization's own key, for the ledger; never on LangWatch's. */
function ownKeyUsageOf({
  isBilledToLangWatch,
  response,
}: {
  isBilledToLangWatch: boolean | undefined;
  response: { usage?: { input_tokens?: number; output_tokens?: number } | undefined };
}): Pick<InstantEvalDecisionModelAnswer, "providerUsage"> {
  if (isBilledToLangWatch || !response.usage) return {};
  const { input_tokens: inputTokens = 0, output_tokens: outputTokens = 0 } = response.usage;
  if (inputTokens === 0 && outputTokens === 0) return {};
  return { providerUsage: { inputTokens, outputTokens } };
}

function waitMs({ attempt, retryAfter }: { attempt: number; retryAfter: string | null }): number {
  const seconds = retryAfter === null ? Number.NaN : Number.parseFloat(retryAfter);
  const fallback = 1_000 * 2 ** (attempt - 1);
  return Math.min(
    Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : fallback,
    MAX_WAIT_MS,
  );
}

function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function requestSignal(signal?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}
