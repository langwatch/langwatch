/**
 * An own decision model over HTTP: one POST per text with the organization's key, to the
 * endpoint the catalogue builds (ADR-182 decisions 5, 8 and 9). The provider's own error text is
 * never read into a result or a log; only the status is.
 */

import {
  INSTANT_EVAL_CLASSIFIER_LIMITS,
  instantEvalSkipped,
  instantEvalTextBudget,
  type InstantEvalDecisionWire,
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
  isProviderKeyInvalidBody,
  operatorKeyRefusalLogOf,
  parseDecisionResponse,
  readDecisionUsage,
} from "../../rules/instant-eval-decision-wire.rules.ts";
import { instantEvalUsageFromSizeOf } from "../../rules/instant-eval-llm-tool-call-wire.rules.ts";
import {
  INSTANT_EVAL_REFUSAL_LOG,
  instantEvalAnsweredFieldsOf,
  isContentFilterRefusal,
} from "../../rules/instant-eval-model-refusal.rules.ts";
import { instantEvalRetryAfterMsOf } from "../../rules/instant-eval-retry-after.rules.ts";
import type {
  InstantEvalDecisionModelAnswer,
  InstantEvalDecisionModelChannel,
  InstantEvalDecisionModelRequest,
} from "../instant-eval-decision-model.channel.ts";
import { abortableSleep } from "../instant-eval-late-answer.channel.ts";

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
    request: InstantEvalDecisionModelRequest,
    signal?: AbortSignal,
  ): Promise<InstantEvalDecisionModelAnswer> {
    const { text, questions, media, decisionModel, isBilledToLangWatch, onSent } = request;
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
        media,
        isCacheExplicit: isBilledToLangWatch,
      }),
    );

    let lastReason: InstantEvalSkipReason = "classifier_provider_unavailable";
    let isUnreachable = false;
    let retryAfterMs = 0;
    // The AI gateway applies its key's limits and fallback itself; a retry here only spends them.
    const maxAttempts = decisionModel.meteredBy === "gateway" ? 1 : this.settings.maxAttempts;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      onSent?.();
      const sent = await this.send({
        endpoint: decisionModel.endpoint,
        model: decisionModel.model,
        authorization: authorizationHeaderOf(decisionModel),
        traceHeaders: gatewayTraceHeadersOf(decisionModel),
        body,
        isOwnModel: !isBilledToLangWatch,
        isGatewayMetered: decisionModel.meteredBy === "gateway",
        isOperatorGatewayKey: isOperatorGatewayKeyOf({ decisionModel, isBilledToLangWatch }),
        signal,
      });
      if (sent.kind === "answered") {
        return this.readAnswer({
          request: { questions, decisionModel, isBilledToLangWatch },
          body,
          answer: sent.body,
          isTextTruncated: prepared.isTruncated,
          fitting: prepared.fitting,
        });
      }
      if (sent.kind === "failed" && sent.failure.kind === "final") {
        return this.skip({
          reason: sent.failure.reason,
          model: decisionModel.model,
          status: sent.status,
          asked: questions.length,
        });
      }
      isUnreachable = sent.kind === "unreachable";
      lastReason = sent.kind === "failed" ? sent.failure.reason : "classifier_provider_unavailable";
      retryAfterMs = instantEvalRetryAfterMsOf({ header: sent.retryAfter });
      if (attempt < maxAttempts)
        await this.sleep(waitMs({ attempt, retryAfter: sent.retryAfter }), signal);
    }
    const skipped = this.skip({ reason: lastReason, model: decisionModel.model });
    if (!isBilledToLangWatch) return skipped;
    if (isUnreachable) return { ...skipped, isUsageUnread: true };
    return { ...skipped, isRetryable: true, ...(retryAfterMs ? { retryAfterMs } : {}) };
  }

  /** The verdicts of a 200, or a skip where it holds none; its tokens are billed either way. */
  private readAnswer({
    request: { questions, decisionModel, isBilledToLangWatch },
    body,
    answer,
    isTextTruncated,
    fitting,
  }: {
    request: Pick<
      InstantEvalDecisionModelRequest,
      "questions" | "decisionModel" | "isBilledToLangWatch"
    >;
    body: string;
    answer: unknown;
    isTextTruncated: boolean;
    fitting: InstantEvalTextFitting | undefined;
  }): InstantEvalDecisionModelAnswer {
    const response = parseDecisionResponse({ wire: decisionModel.wire, body: answer });
    const billed = isBilledToLangWatch
      ? this.billedTokensOf({ decisionModel, body, answer })
      : { inputTokens: 0 };
    if (!response) {
      const { model } = decisionModel;
      return { ...this.skip({ reason: "classifier_provider_unavailable", model }), ...billed };
    }
    const answered = instantEvalAnsweredFieldsOf({ questions, response });
    this.logRefusal({
      model: decisionModel.model,
      refused: answered.refusedQuestionIds?.length ?? 0,
      asked: questions.length,
    });
    return {
      ...answered,
      ...billed,
      ...ownKeyUsageOf({ isBilledToLangWatch, response }),
      isTextTruncated,
      ...instantEvalTextFittingFieldOf([fitting]),
    };
  }

  private async send({
    endpoint,
    model,
    authorization,
    traceHeaders,
    body,
    isOwnModel,
    isGatewayMetered,
    isOperatorGatewayKey,
    signal,
  }: {
    endpoint: string;
    model: string;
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
        const parsed: unknown = await response.json().catch((error: unknown) => {
          // A body cut off by the caller's signal is its stop or a leg's timeout, not an answer.
          if (signal?.aborted) throw error;
          return undefined;
        });
        return { kind: "answered", body: parsed };
      }
      const { status } = response;
      const errorBody = await readErrorBody(response);
      const isBudgetExceeded =
        isGatewayMetered && status === 402 && isGatewayBudgetRefusal(errorBody);
      const isKeyInvalidBody =
        isOwnModel && !isGatewayMetered && status === 400 && isProviderKeyInvalidBody(errorBody);
      if (isOperatorGatewayKey && isKeyRefusal(status)) {
        this.settings.logger.error({ status }, operatorKeyRefusalLogOf({ isBudgetExceeded }));
      }
      return {
        kind: "failed",
        status,
        // A dead key a provider answers with a 400 (Gemini) is read as the 401 it means.
        failure: decisionFailureOf({
          status: isKeyInvalidBody ? 401 : status,
          isOwnModel,
          isGatewayMetered,
          isBudgetExceeded,
          isOperatorGatewayKey,
          isContentFiltered: isContentFilterRefusal({ status, body: errorBody }),
        }),
        retryAfter: response.headers.get("retry-after"),
      };
    } catch (error) {
      if (signal?.aborted) throw error;
      if (!isOwnModel) this.logUnreadUsage(model);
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
      "Instant Evals shortened the text to fit the judge",
    );
  }

  /**
   * What a send on LangWatch's key billed: every token the provider reports, input and output
   * alike. An answer that reports none is counted from its bytes, since it was charged, and logged.
   */
  private billedTokensOf({
    decisionModel: { wire, model },
    body,
    answer,
  }: {
    decisionModel: Readonly<{ wire: InstantEvalDecisionWire; model: string }>;
    body: string;
    answer: unknown;
  }): Pick<InstantEvalDecisionModelAnswer, "inputTokens" | "outputTokens" | "isUsageUnread"> {
    // A body cut off mid-read names nothing to count.
    if (answer === undefined) {
      this.logUnreadUsage(model);
      return { inputTokens: 0, isUsageUnread: true };
    }
    const { inputTokens, outputTokens } = readDecisionUsage({ wire, body: answer });
    if (inputTokens > 0 || outputTokens) {
      return { inputTokens, ...(outputTokens === undefined ? {} : { outputTokens }) };
    }
    const usage = instantEvalUsageFromSizeOf({ sent: body, answer });
    this.settings.logger.error(
      usage,
      "Instant Evals decision answer reported no usage; it is billed from its size",
    );
    return usage;
  }

  /** A send that may have been charged and names no usage: LangWatch's cost, so it is an error. */
  private logUnreadUsage(model: string): void {
    this.settings.logger.error(
      { model },
      "Instant Evals decision send never reported its usage; any charge for it is unbilled",
    );
  }

  private skip({
    reason,
    model,
    status,
    asked = 0,
  }: {
    reason: InstantEvalSkipReason;
    model: string;
    status?: number;
    /** How many questions the call carried. */
    asked?: number;
  }): InstantEvalJudgement {
    if (reason === "classifier_refused") {
      this.logRefusal({ model, status, refused: asked, asked });
    } else {
      this.settings.logger.warn(
        { model, reason, status },
        "Own decision model call did not answer",
      );
    }
    return instantEvalSkipped(reason);
  }

  /** Counts a refusal by model; the text and the model's own words are never in it. */
  private logRefusal(call: {
    model: string;
    status?: number | undefined;
    refused: number;
    asked: number;
  }): void {
    if (call.refused === 0) return;
    this.settings.logger.warn({ reason: "classifier_refused", ...call }, INSTANT_EVAL_REFUSAL_LOG);
  }
}

/** The body of the two statuses whose machine code says more than the status does. */
async function readErrorBody(response: Response): Promise<unknown> {
  const { status } = response;
  const body: unknown =
    status === 400 || status === 402 ? await response.json().catch(() => undefined) : undefined;
  await response.body?.cancel().catch(() => undefined);
  return body;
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
  const otherwiseMs = 1_000 * 2 ** (attempt - 1);
  return Math.min(instantEvalRetryAfterMsOf({ header: retryAfter, otherwiseMs }), MAX_WAIT_MS);
}

function requestSignal(signal?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}
