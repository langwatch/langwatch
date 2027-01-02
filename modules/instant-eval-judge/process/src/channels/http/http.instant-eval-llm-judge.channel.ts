/**
 * The router's LLM legs over HTTP, on LangWatch's keys: one forced tool call per question of any
 * kind, no retry (the router decides what a failure means). Only the status is read from a refusal.
 * @see modules/instant-eval-judge/specs/instant-eval-judge-router.feature
 */

import type {
  InstantEvalSkipReason,
  InstantEvalTextFitting,
} from "@langwatch/instant-eval-judge-contract";
import { createLogger, type Logger } from "@langwatch/observability";
import { type Dispatcher, fetch as undiciFetch } from "undici";

import { prepareInstantEvalText } from "../../rules/instant-eval-classifier-text.rules.ts";
import {
  decisionFailureOf,
  isGatewayBudgetRefusal,
  isKeyRefusal,
  operatorKeyRefusalLogOf,
} from "../../rules/instant-eval-decision-wire.rules.ts";
import {
  INSTANT_EVAL_OPENAI_EU_ORIGIN,
  instantEvalDirectRouteOf,
  type InstantEvalLegRoute,
} from "../../rules/instant-eval-eu-endpoint.rules.ts";
import { LATE_USAGE_WAIT_MS } from "../../rules/instant-eval-late-usage.rules.ts";
import {
  instantEvalLlmJudgeBodyOf,
  instantEvalLlmJudgePromptOf,
  readInstantEvalLlmJudgeAnswer,
  type InstantEvalLlmJudgeWire,
} from "../../rules/instant-eval-llm-judge-wire.rules.ts";
import {
  instantEvalLlmContentBudgetTokensOf,
  instantEvalLlmToolCallBodyOf,
  readInstantEvalLlmToolCall,
  readInstantEvalLlmUsage,
} from "../../rules/instant-eval-llm-tool-call-wire.rules.ts";
import {
  INSTANT_EVAL_REFUSAL_LOG,
  isContentFilterRefusal,
} from "../../rules/instant-eval-model-refusal.rules.ts";
import { instantEvalRetryAfterMsOf } from "../../rules/instant-eval-retry-after.rules.ts";
import { untilAborted } from "../instant-eval-late-answer.channel.ts";
import type {
  InstantEvalLlmJudgeAnswer,
  InstantEvalLlmJudgeChannel,
  InstantEvalLlmJudgeRequest,
  InstantEvalLlmLateUsage,
  InstantEvalLlmToolCallAnswer,
  InstantEvalLlmToolCallRequest,
} from "../instant-eval-llm-judge.channel.ts";

const defaultLogger: Logger = createLogger("langwatch:instant-evals:llm-judge");

/** The one level the leg logs at, injected so a test can read what a failure was named. */
type InstantEvalLlmJudgeLogger = Pick<Logger, "warn" | "error">;

/** The gateway's matching surface when set, else the wire's EU host or none (no direct call). */
function routeOf({
  wire,
  model,
  gatewayBaseUrl,
  openAiOrigin,
}: {
  wire: InstantEvalLlmJudgeWire;
  model: string;
  gatewayBaseUrl?: string;
  openAiOrigin: string;
}): InstantEvalLegRoute {
  if (gatewayBaseUrl) {
    const origin = gatewayBaseUrl.replace(/\/+$/, "");
    if (wire === "anthropic_messages") return { outcome: "send", url: `${origin}/v1/messages` };
    if (wire === "openai_responses") return { outcome: "send", url: `${origin}/v1/responses` };
    return {
      outcome: "send",
      url: `${origin}/v1beta/models/${encodeURIComponent(model)}:generateContent`,
    };
  }
  return instantEvalDirectRouteOf({ wire, openAiOrigin });
}

const ANTHROPIC_VERSION = "2023-06-01";

type LlmReply =
  | Readonly<{ outcome: "sent"; body: unknown }>
  | Readonly<{ outcome: "cut" }>
  | Readonly<{
      outcome: "refused";
      status: number;
      isBudgetExceeded: boolean;
      isContentFiltered: boolean;
      retryAfterMs: number;
    }>;

type Keys = Readonly<Partial<Record<InstantEvalLlmJudgeWire, string>>>;

export class HttpInstantEvalLlmJudgeChannel implements InstantEvalLlmJudgeChannel {
  private readonly keys: Keys;
  private readonly dispatcher: Dispatcher | undefined;
  private readonly logger: InstantEvalLlmJudgeLogger;
  private readonly gatewayBaseUrl: string | undefined;
  private readonly gatewayGuard: (() => Promise<boolean>) | undefined;
  private readonly openAiOrigin: string;

  private constructor(settings: {
    keys: Keys;
    dispatcher: Dispatcher | undefined;
    logger: InstantEvalLlmJudgeLogger;
    gatewayBaseUrl: string | undefined;
    gatewayGuard: (() => Promise<boolean>) | undefined;
    openAiOrigin: string;
  }) {
    this.keys = settings.keys;
    this.dispatcher = settings.dispatcher;
    this.logger = settings.logger;
    this.gatewayBaseUrl = settings.gatewayBaseUrl;
    this.gatewayGuard = settings.gatewayGuard;
    this.openAiOrigin = settings.openAiOrigin;
  }

  /** A wire with no key skips as not configured; `dispatcher` is a suite's stand-in socket. */
  static create({
    keys,
    dispatcher,
    logger = defaultLogger,
    gatewayBaseUrl,
    gatewayGuard,
    openAiOrigin = INSTANT_EVAL_OPENAI_EU_ORIGIN,
  }: {
    keys: Keys;
    dispatcher?: Dispatcher;
    logger?: InstantEvalLlmJudgeLogger;
    /** Set, every wire goes to the gateway's matching surface, on the same auth headers. */
    gatewayBaseUrl?: string;
    /** Asked before each gateway send; false skips the leg (the key may no longer be safe). */
    gatewayGuard?: () => Promise<boolean>;
    /** Where the OpenAI leg goes off the gateway; OpenAI's EU host unless an operator names one. */
    openAiOrigin?: string;
  }): HttpInstantEvalLlmJudgeChannel {
    const offEu = gatewayBaseUrl
      ? []
      : (["anthropic_messages", "gemini_generate_content"] as const).filter(
          (wire) => keys[wire] !== undefined,
        );
    if (offEu.length > 0) {
      logger.warn(
        { wires: offEu },
        "Instant Evals LLM legs with no EU endpoint off the gateway skip; set the gateway to use them",
      );
    }
    return new HttpInstantEvalLlmJudgeChannel({
      keys,
      dispatcher,
      logger,
      gatewayBaseUrl,
      gatewayGuard,
      openAiOrigin,
    });
  }

  isConfigured(wire: InstantEvalLlmJudgeWire): boolean {
    return this.keys[wire] !== undefined;
  }

  async judge(
    {
      wire,
      model,
      job,
      question,
      text,
      timeoutMs,
      asksSureness,
      reasoningEffort,
      maxOutputTokens,
      onLateUsage,
      onSent,
    }: InstantEvalLlmJudgeRequest,
    signal?: AbortSignal,
  ): Promise<InstantEvalLlmJudgeAnswer> {
    const apiKey = this.keys[wire];
    if (!apiKey || !model) return skipped("classifier_not_configured");
    const fitted = prepareInstantEvalText({
      text,
      budgetTokens: instantEvalLlmContentBudgetTokensOf(wire),
    });
    this.logFitting({ wire, fitting: fitted.fitting });
    const prompt = instantEvalLlmJudgePromptOf({
      job,
      question,
      text: fitted.text,
      ...(asksSureness ? { asksSureness } : {}),
    });
    const body = instantEvalLlmJudgeBodyOf({
      wire,
      model,
      prompt,
      ...(reasoningEffort ? { reasoningEffort } : {}),
      ...(maxOutputTokens === undefined ? {} : { maxOutputTokens }),
    });
    const sent = await this.post({
      wire,
      model,
      apiKey,
      body,
      signal,
      timeoutMs,
      onLateUsage,
      onSent,
    });
    if (sent.outcome === "skipped") return sent;
    const reading = readInstantEvalLlmJudgeAnswer({ wire, body: sent.body, question });
    const { inputTokens, outputTokens } = this.usageOf({ wire, sent: body, answer: sent.body });
    if (reading.outcome === "none" && reading.isRefused) {
      return { ...this.refusedText({ wire, model }), inputTokens, outputTokens };
    }
    if (reading.outcome === "none") {
      this.logger.warn(
        { wire, kind: question.kind, stoppedBy: reading.stoppedBy, reasoningEffort },
        reading.stoppedBy
          ? "Instant Evals LLM leg stopped before its evaluation call"
          : "Instant Evals LLM leg answered without a readable evaluation call",
      );
      return { outcome: "skipped", reason: "classifier_failed", inputTokens, outputTokens };
    }
    const { statedPercent } = reading;
    return {
      outcome: "answered",
      ...reading.value,
      ...(statedPercent === undefined ? {} : { statedPercent }),
      inputTokens,
      outputTokens,
      ...(fitted.fitting ? { textFitting: fitted.fitting } : {}),
    };
  }

  async call(
    request: InstantEvalLlmToolCallRequest,
    signal?: AbortSignal,
  ): Promise<InstantEvalLlmToolCallAnswer> {
    const { wire, model, system, user, tools, forcedTool, timeoutMs, reasoningEffort } = request;
    const { maxOutputTokens, onLateUsage, onSent } = request;
    const told = { onLateUsage, onSent };
    const apiKey = this.keys[wire];
    if (!apiKey || !model) return skipped("classifier_not_configured");
    const fitted = prepareInstantEvalText({
      text: user,
      budgetTokens: instantEvalLlmContentBudgetTokensOf(wire),
    });
    this.logFitting({ wire, fitting: fitted.fitting });
    const prompt = { system, user: fitted.text, tools, ...(forcedTool ? { forcedTool } : {}) };
    const body = instantEvalLlmToolCallBodyOf({
      wire,
      model,
      prompt,
      ...(reasoningEffort ? { reasoningEffort } : {}),
      ...(maxOutputTokens === undefined ? {} : { maxOutputTokens }),
    });
    const sent = await this.post({ wire, model, apiKey, body, signal, timeoutMs, ...told });
    if (sent.outcome === "skipped") return sent;
    const offered = forcedTool ? [forcedTool] : tools.map((tool) => tool.name);
    const reading = readInstantEvalLlmToolCall({ wire, body: sent.body, tools: offered });
    const { inputTokens, outputTokens } = this.usageOf({ wire, sent: body, answer: sent.body });
    if (reading.outcome === "none" && reading.isRefused) {
      return { ...this.refusedText({ wire, model }), inputTokens, outputTokens };
    }
    if (reading.outcome === "none") {
      this.logger.warn(
        { wire, stoppedBy: reading.stoppedBy },
        reading.stoppedBy
          ? "Instant Evals LLM leg stopped before calling an offered tool"
          : "Instant Evals LLM leg answered without calling an offered tool",
      );
      return { outcome: "skipped", reason: "classifier_failed", inputTokens, outputTokens };
    }
    const { tool, input } = reading;
    return {
      outcome: "answered",
      tool,
      input,
      inputTokens,
      outputTokens,
      ...(fitted.fitting ? { textFitting: fitted.fitting } : {}),
    };
  }

  private logFitting({
    wire,
    fitting,
  }: {
    wire: InstantEvalLlmJudgeWire;
    fitting: InstantEvalTextFitting | undefined;
  }): void {
    if (!fitting) return;
    this.logger.warn({ wire, ...fitting }, "Instant Evals shortened the text to fit the judge");
  }

  /**
   * One send, never a retry: the parsed answer, or the platform's skip for what went wrong. The key
   * check counts in `timeoutMs`, so a slow one never holds a guardrail past its limit. A send given
   * up on while `onLateUsage` is set is left to finish, and its tokens are told there.
   */
  private async post({
    wire,
    model,
    apiKey,
    body,
    signal,
    timeoutMs,
    onLateUsage,
    onSent,
  }: {
    wire: InstantEvalLlmJudgeWire;
    model: string;
    apiKey: string;
    body: Record<string, unknown>;
    signal: AbortSignal | undefined;
    timeoutMs: number;
    onLateUsage: InstantEvalLlmLateUsage | undefined;
    onSent: (() => void) | undefined;
  }): Promise<Readonly<{ outcome: "sent"; body: unknown }> | SkippedAnswer> {
    const route = routeOf({
      wire,
      model,
      openAiOrigin: this.openAiOrigin,
      ...(this.gatewayBaseUrl ? { gatewayBaseUrl: this.gatewayBaseUrl } : {}),
    });
    const timeout = AbortSignal.timeout(timeoutMs);
    const giveUp = requestSignal({ signal, timeout });
    const isOpen = await this.isGatewayOpen(giveUp);
    signal?.throwIfAborted();
    if (!isOpen) {
      const skip = this.skip({ wire, reason: "classifier_provider_unavailable" });
      return { ...skip, ...timedOutBy(timeout) };
    }
    if (route.outcome === "no_eu_endpoint") {
      return this.skip({ wire, reason: "classifier_not_configured" });
    }
    onSent?.();
    const sending = this.exchange({
      url: route.url,
      wire,
      apiKey,
      body,
      signal: onLateUsage ? AbortSignal.timeout(timeoutMs + LATE_USAGE_WAIT_MS) : giveUp,
    });
    let reply: LlmReply;
    try {
      reply = await untilAborted({ answer: sending, signal: giveUp });
    } catch (error) {
      if (giveUp.aborted && onLateUsage) {
        void this.tellLateUsage({ wire, model, sent: body, sending, onLateUsage });
      } else {
        this.logUnreadUsage({ wire, model });
      }
      if (signal?.aborted) throw error;
      return {
        ...this.skip({ wire, reason: "classifier_provider_unavailable" }),
        ...unreadOf(timeout),
      };
    }
    if (reply.outcome === "refused") {
      return this.refused({ wire, model, ...reply });
    }
    // A body cut off mid-read carries no usage either.
    if (reply.outcome === "cut") {
      this.logUnreadUsage({ wire, model });
      return { ...this.skip({ wire, reason: "classifier_failed" }), ...unreadOf(timeout) };
    }
    return reply;
  }

  /** Whether the gateway may be sent to: the key check's answer, or no once `giveUp` fires. */
  private async isGatewayOpen(giveUp: AbortSignal): Promise<boolean> {
    if (!this.gatewayGuard) return true;
    const isOpen = await untilAborted({ answer: this.gatewayGuard(), signal: giveUp }).catch(
      () => false,
    );
    return isOpen && !giveUp.aborted;
  }

  /** The request and its whole answer; rejects when the socket fails or `signal` ends it. */
  private async exchange({
    url,
    wire,
    apiKey,
    body,
    signal,
  }: {
    url: string;
    wire: InstantEvalLlmJudgeWire;
    apiKey: string;
    body: Record<string, unknown>;
    signal: AbortSignal;
  }): Promise<LlmReply> {
    const response = await undiciFetch(url, {
      method: "POST",
      // A redirect would carry the key to another host; undici keeps custom key headers.
      redirect: "error",
      headers: { ...authHeadersOf({ wire, apiKey }), "content-type": "application/json" },
      body: JSON.stringify(body),
      signal,
      ...(this.dispatcher ? { dispatcher: this.dispatcher } : {}),
    });
    const { status } = response;
    if (status !== 200) {
      const errorBody = status === 400 || status === 402 ? await readJson(response) : undefined;
      const isBudgetExceeded =
        Boolean(this.gatewayBaseUrl) && status === 402 && isGatewayBudgetRefusal(errorBody);
      const isContentFiltered = isContentFilterRefusal({ status, body: errorBody });
      await response.body?.cancel().catch(() => undefined);
      const retryAfterMs = instantEvalRetryAfterMsOf({
        header: response.headers.get("retry-after"),
      });
      return { outcome: "refused", status, isBudgetExceeded, isContentFiltered, retryAfterMs };
    }
    const parsed = await readJson(response);
    return parsed === undefined ? { outcome: "cut" } : { outcome: "sent", body: parsed };
  }

  /** The model, or its provider's content filter, declined the text: counted apart from outages. */
  private refusedText(call: {
    wire: InstantEvalLlmJudgeWire;
    model: string;
    status?: number;
  }): SkippedAnswer {
    const reason = "classifier_refused";
    this.logger.warn({ reason, ...call, refused: 1, asked: 1 }, INSTANT_EVAL_REFUSAL_LOG);
    return skipped(reason);
  }

  private refused({
    wire,
    model,
    status,
    isBudgetExceeded,
    isContentFiltered,
    retryAfterMs,
  }: {
    wire: InstantEvalLlmJudgeWire;
    model: string;
    status: number;
    isBudgetExceeded: boolean;
    isContentFiltered: boolean;
    retryAfterMs: number;
  }): SkippedAnswer {
    if (isContentFiltered) return this.refusedText({ wire, model, status });
    const isGateway = Boolean(this.gatewayBaseUrl);
    const { kind, reason } = decisionFailureOf({
      status,
      isOwnModel: false,
      isGatewayMetered: isGateway,
      isBudgetExceeded,
      isOperatorGatewayKey: isGateway,
    });
    if (isGateway && isKeyRefusal(status)) {
      this.logger.error({ wire, status }, operatorKeyRefusalLogOf({ isBudgetExceeded }));
    }
    const refusal = this.skip({ wire, reason, status });
    if (kind !== "retry") return refusal;
    return { ...refusal, isRetryable: true, ...(retryAfterMs ? { retryAfterMs } : {}) };
  }

  /** A given-up send's tokens once its answer lands; one that never lands is logged unbilled. */
  private async tellLateUsage({
    wire,
    model,
    sent,
    sending,
    onLateUsage,
  }: {
    wire: InstantEvalLlmJudgeWire;
    model: string;
    sent: unknown;
    sending: Promise<LlmReply>;
    onLateUsage: InstantEvalLlmLateUsage;
  }): Promise<void> {
    const reply = await sending.catch(() => undefined);
    if (reply?.outcome === "sent") {
      onLateUsage(this.usageOf({ wire, sent, answer: reply.body }));
      return;
    }
    // A refusal charges nothing; an outage may have come after the provider ran the call.
    if (reply?.outcome === "refused" && reply.status < 500) return;
    this.logUnreadUsage({ wire, model });
  }

  /** A send that may have been charged and names no usage: LangWatch's cost, so it is an error. */
  private logUnreadUsage(sent: { wire: InstantEvalLlmJudgeWire; model: string }): void {
    this.logger.error(
      sent,
      "Instant Evals LLM send never reported its usage; any charge for it is unbilled",
    );
  }

  /** What an answer billed; one that reports no tokens is counted from its bytes, and logged. */
  private usageOf(answered: { wire: InstantEvalLlmJudgeWire; sent: unknown; answer: unknown }): {
    inputTokens: number;
    outputTokens: number;
  } {
    const { isEstimated, ...usage } = readInstantEvalLlmUsage(answered);
    if (isEstimated) {
      this.logger.error(
        { wire: answered.wire, ...usage },
        "Instant Evals LLM answer reported no usage; it is billed from its size",
      );
    }
    return usage;
  }

  private skip({
    wire,
    reason,
    status,
  }: {
    wire: InstantEvalLlmJudgeWire;
    reason: InstantEvalSkipReason;
    status?: number;
  }): SkippedAnswer {
    this.logger.warn({ wire, reason, status }, "Instant Evals LLM leg did not answer");
    return skipped(reason);
  }
}

async function readJson(response: { json(): Promise<unknown> }): Promise<unknown> {
  return response.json().catch(() => undefined);
}

type SkippedAnswer = Extract<InstantEvalLlmJudgeAnswer, { outcome: "skipped" }>;

function skipped(reason: InstantEvalSkipReason): SkippedAnswer {
  return { outcome: "skipped", reason, inputTokens: 0, outputTokens: 0 };
}

/** Read from the send's own timer, never from the clock: a slow refusal is not a timeout. */
function unreadOf(timeout: AbortSignal): Pick<SkippedAnswer, "isUsageUnread" | "isTimedOut"> {
  return { isUsageUnread: true, ...timedOutBy(timeout) };
}

function timedOutBy(timeout: AbortSignal): Pick<SkippedAnswer, "isTimedOut"> {
  return timeout.aborted ? { isTimedOut: true } : {};
}

function requestSignal({
  signal,
  timeout,
}: {
  signal: AbortSignal | undefined;
  timeout: AbortSignal;
}): AbortSignal {
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

function authHeadersOf({
  wire,
  apiKey,
}: {
  wire: InstantEvalLlmJudgeWire;
  apiKey: string;
}): Record<string, string> {
  if (wire === "anthropic_messages") {
    return { "x-api-key": apiKey, "anthropic-version": ANTHROPIC_VERSION };
  }
  if (wire === "gemini_generate_content") return { "x-goog-api-key": apiKey };
  return { authorization: `Bearer ${apiKey}` };
}
