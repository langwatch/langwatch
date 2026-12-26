/**
 * The router's LLM legs over HTTP, on LangWatch's keys: one forced tool call per question of any
 * kind, no retry (the router decides what a failure means). Only the status is read from a refusal.
 * @see modules/instant-eval-judge/specs/instant-eval-judge-router.feature
 */

import type { InstantEvalSkipReason } from "@langwatch/instant-eval-judge-contract";
import { createLogger, type Logger } from "@langwatch/observability";
import { type Dispatcher, fetch as undiciFetch } from "undici";

import { prepareInstantEvalText } from "../../rules/instant-eval-classifier-text.rules.ts";
import {
  decisionFailureOf,
  isGatewayBudgetRefusal,
  isKeyRefusal,
} from "../../rules/instant-eval-decision-wire.rules.ts";
import {
  INSTANT_EVAL_OPENAI_EU_ORIGIN,
  instantEvalDirectRouteOf,
  type InstantEvalLegRoute,
} from "../../rules/instant-eval-eu-endpoint.rules.ts";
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
} from "../../rules/instant-eval-llm-tool-call-wire.rules.ts";
import type {
  InstantEvalLlmJudgeAnswer,
  InstantEvalLlmJudgeChannel,
  InstantEvalLlmJudgeRequest,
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
    }: InstantEvalLlmJudgeRequest,
    signal?: AbortSignal,
  ): Promise<InstantEvalLlmJudgeAnswer> {
    const apiKey = this.keys[wire];
    if (!apiKey || !model) return skipped("classifier_not_configured");
    const fitted = prepareInstantEvalText({
      text,
      budgetTokens: instantEvalLlmContentBudgetTokensOf(wire),
    });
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
    const sent = await this.post({ wire, model, apiKey, body, signal, timeoutMs });
    if (sent.outcome === "skipped") return sent;
    const reading = readInstantEvalLlmJudgeAnswer({ wire, body: sent.body, question });
    const { inputTokens, outputTokens } = reading;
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
    };
  }

  async call(
    request: InstantEvalLlmToolCallRequest,
    signal?: AbortSignal,
  ): Promise<InstantEvalLlmToolCallAnswer> {
    const { wire, model, system, user, tools, forcedTool, timeoutMs, reasoningEffort } = request;
    const { maxOutputTokens } = request;
    const apiKey = this.keys[wire];
    if (!apiKey || !model) return skipped("classifier_not_configured");
    const fitted = prepareInstantEvalText({
      text: user,
      budgetTokens: instantEvalLlmContentBudgetTokensOf(wire),
    });
    const prompt = { system, user: fitted.text, tools, ...(forcedTool ? { forcedTool } : {}) };
    const body = instantEvalLlmToolCallBodyOf({
      wire,
      model,
      prompt,
      ...(reasoningEffort ? { reasoningEffort } : {}),
      ...(maxOutputTokens === undefined ? {} : { maxOutputTokens }),
    });
    const sent = await this.post({ wire, model, apiKey, body, signal, timeoutMs });
    if (sent.outcome === "skipped") return sent;
    const offered = forcedTool ? [forcedTool] : tools.map((tool) => tool.name);
    const reading = readInstantEvalLlmToolCall({ wire, body: sent.body, tools: offered });
    const { inputTokens, outputTokens } = reading;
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
    return { outcome: "answered", tool, input, inputTokens, outputTokens };
  }

  /** One send, never a retry: the parsed answer, or the platform's skip for what went wrong. */
  private async post({
    wire,
    model,
    apiKey,
    body,
    signal,
    timeoutMs,
  }: {
    wire: InstantEvalLlmJudgeWire;
    model: string;
    apiKey: string;
    body: Record<string, unknown>;
    signal: AbortSignal | undefined;
    timeoutMs: number;
  }): Promise<Readonly<{ outcome: "sent"; body: unknown }> | SkippedAnswer> {
    const route = routeOf({
      wire,
      model,
      openAiOrigin: this.openAiOrigin,
      ...(this.gatewayBaseUrl ? { gatewayBaseUrl: this.gatewayBaseUrl } : {}),
    });
    if (this.gatewayGuard && !(await this.gatewayGuard())) {
      return this.skip({ wire, reason: "classifier_provider_unavailable" });
    }
    if (route.outcome === "no_eu_endpoint") {
      return this.skip({ wire, reason: "classifier_not_configured" });
    }
    let response: Awaited<ReturnType<typeof undiciFetch>>;
    const timeout = AbortSignal.timeout(timeoutMs);
    try {
      response = await undiciFetch(route.url, {
        method: "POST",
        // A redirect would carry the key to another host; undici keeps custom key headers.
        redirect: "error",
        headers: { ...authHeadersOf({ wire, apiKey }), "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: requestSignal({ signal, timeout }),
        ...(this.dispatcher ? { dispatcher: this.dispatcher } : {}),
      });
    } catch (error) {
      if (signal?.aborted) throw error;
      return {
        ...this.skip({ wire, reason: "classifier_provider_unavailable" }),
        ...unreadOf(timeout),
      };
    }
    if (response.status !== 200) {
      const isGateway = Boolean(this.gatewayBaseUrl);
      const isBudgetExceeded =
        isGateway && response.status === 402 && isGatewayBudgetRefusal(await readJson(response));
      await response.body?.cancel().catch(() => undefined);
      const { reason } = decisionFailureOf({
        status: response.status,
        isOwnModel: false,
        isGatewayMetered: isGateway,
        isBudgetExceeded,
        isOperatorGatewayKey: isGateway,
      });
      if (isGateway && isKeyRefusal(response.status)) {
        this.logger.error(
          { wire, status: response.status },
          "Instant Evals gateway key was refused by the gateway; every gateway leg skips until it is fixed",
        );
      }
      return this.skip({ wire, reason, status: response.status });
    }
    const parsed: unknown = await response.json().catch(() => undefined);
    // A body cut off mid-read (the timeout fires after the headers) carries no usage either.
    if (parsed === undefined) {
      return { ...this.skip({ wire, reason: "classifier_failed" }), ...unreadOf(timeout) };
    }
    return { outcome: "sent", body: parsed };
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
  return { isUsageUnread: true, ...(timeout.aborted ? { isTimedOut: true } : {}) };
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
