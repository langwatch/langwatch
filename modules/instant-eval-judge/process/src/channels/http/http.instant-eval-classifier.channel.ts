/**
 * The cloud classifier: one POST per text, with LangWatch's own key. A customer key is never sent
 * here; the judge owns it (ADR-174 decision 13). @see modules/instant-eval/specs/classifier.feature
 */

import {
  classifierResponseSchema,
  estimateJudgedTextTokens,
  INSTANT_EVAL_CLASSIFIER_LIMITS,
  InstantEvalClassifierUnavailableError,
  instantEvalQuestionTokens,
  instantEvalSkipped,
  instantEvalTextBudget,
  toClassifierQuestions,
  type InstantEvalClassifierLimits,
  type InstantEvalJudgement,
} from "@langwatch/instant-eval-judge-contract";
import { createLogger, type Logger } from "@langwatch/observability";
import { nowInstant } from "@langwatch/time";
import { type Dispatcher, Pool, fetch as undiciFetch } from "undici";

import {
  classifierBreakerAllowsSend,
  CLOSED_CLASSIFIER_BREAKER,
  recordClassifierSend,
  type ClassifierBreakerState,
  type ClassifierSendHealth,
} from "../../rules/instant-eval-classifier-breaker.rules.ts";
import {
  cutInstantEvalTextForRetry,
  instantEvalTextFittingOf,
  prepareInstantEvalText,
} from "../../rules/instant-eval-classifier-text.rules.ts";
import {
  INSTANT_EVAL_REFUSAL_LOG,
  instantEvalAnsweredFieldsOf,
} from "../../rules/instant-eval-model-refusal.rules.ts";
import { instantEvalRetryAfterMsOf } from "../../rules/instant-eval-retry-after.rules.ts";
import type {
  InstantEvalClassifierChannel,
  InstantEvalClassifyRequest,
} from "../instant-eval-classifier.channel.ts";

const logger = createLogger("langwatch:instant-evals:jev");

export const JEV_DEFAULT_BASE_URL = "https://api.typesafe.ai";
const JEV_PATH = "/v1/systemone";

/**
 * `jev-latest` resolves to a concrete version in the response; a version
 * written out is refused as an unknown model, so this is not a placeholder.
 */
const JEV_DEFAULT_MODEL = "jev-latest";

/** Attempts one text gets before it is given up on. */
const MAX_ATTEMPTS = 5;

/** Longest we will honour a `Retry-After` inside a synchronous query. */
const MAX_RETRY_AFTER_MS = 30_000;

const REQUEST_TIMEOUT_MS = 120_000;

/** At least the classifications one page keeps in flight. */
const POOL_CONNECTIONS = 128;

interface HttpInstantEvalClassifierOptions {
  readonly apiKey: string;
  /** Origin only; the path is this channel's own. */
  readonly baseUrl?: string;
  readonly model?: string;
  /** Injected by suites; a keep-alive pool to the judge otherwise. */
  readonly dispatcher?: Dispatcher;
  readonly sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  /** Epoch milliseconds for the breaker; injected by suites. */
  readonly now?: () => number;
  /** Takes the refusal line; injected by suites. */
  readonly logger?: Pick<Logger, "warn">;
}

/** What one attempt came back as. */
type Attempt =
  | { readonly kind: "answered"; readonly judgement: InstantEvalJudgement }
  | { readonly kind: "retry"; readonly waitMs: number; readonly isRateLimited: boolean }
  | { readonly kind: "too_large" }
  | { readonly kind: "permanent"; readonly error: Error };

export class HttpInstantEvalClassifierChannel implements InstantEvalClassifierChannel {
  private readonly limits = INSTANT_EVAL_CLASSIFIER_LIMITS;

  private readonly endpoint: string;
  private readonly model: string;
  private readonly dispatcher: Dispatcher;
  private readonly ownsDispatcher: boolean;
  private readonly sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
  private readonly now: () => number;
  /** Shared by every text on this pod: one destination, LangWatch's own key. */
  private breaker: ClassifierBreakerState = CLOSED_CLASSIFIER_BREAKER;

  private constructor(private readonly options: HttpInstantEvalClassifierOptions) {
    const baseUrl = options.baseUrl?.trim() ?? JEV_DEFAULT_BASE_URL;
    this.endpoint = new URL(JEV_PATH, baseUrl).toString();
    this.model = options.model?.trim() ?? JEV_DEFAULT_MODEL;
    this.ownsDispatcher = options.dispatcher === undefined;
    this.dispatcher =
      options.dispatcher ??
      new Pool(new URL(baseUrl).origin, {
        connections: POOL_CONNECTIONS,
        keepAliveTimeout: 30_000,
        // HTTP/1.1 on purpose: a cancelled page aborts every classification at
        // once, and that many stream resets on one HTTP/2 session left Node's
        // writer spinning until the process stopped answering.
        allowH2: false,
      });
    this.sleep = options.sleep ?? abortableSleep;
    this.now = options.now ?? (() => nowInstant().epochMilliseconds);
  }

  static create(options: HttpInstantEvalClassifierOptions): HttpInstantEvalClassifierChannel {
    return new HttpInstantEvalClassifierChannel(options);
  }

  async close(): Promise<void> {
    if (this.ownsDispatcher) await this.dispatcher.close();
  }

  async classify(
    request: InstantEvalClassifyRequest,
    signal?: AbortSignal,
  ): Promise<InstantEvalJudgement> {
    const budget = instantEvalTextBudget({ questions: request.questions, limits: this.limits });
    if (budget === 0) return instantEvalSkipped("classifier_input_too_large");

    const prepared = prepareInstantEvalText({
      text: request.text,
      budgetTokens: budget,
      limits: this.limits,
    });
    return this.attempt({
      request,
      text: prepared.text,
      budgetTokens: budget,
      isTextTruncated: prepared.isTruncated,
      ...(signal ? { signal } : {}),
    });
  }

  /** The retry loop: one text, up to {@link MAX_ATTEMPTS} sends. */
  private async attempt({
    request,
    text,
    budgetTokens,
    isTextTruncated,
    signal,
  }: {
    request: InstantEvalClassifyRequest;
    text: string;
    budgetTokens: number;
    isTextTruncated: boolean;
    signal?: AbortSignal;
  }): Promise<InstantEvalJudgement> {
    const state: AttemptState = {
      text,
      budgetTokens,
      limits: this.limits,
      isTruncated: isTextTruncated,
      isCutForSize: false,
    };

    // The questions cost the same on every attempt; the text may be cut
    // between them, so it is measured per send, with the judge's own ratio.
    const questionTokens = instantEvalQuestionTokens(request.questions);
    let limiterWaitMs = 0;

    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      const gate = this.breakerAllowsSend();
      if (!gate.isAllowed) {
        const held = await this.holdBack({
          isAwaitingProbe: gate.isAwaitingProbe,
          attempt,
          state,
          signal,
        });
        if (held.judgement) return { ...held.judgement, limiterWaitMs };
        attempt -= 1 - held.attemptsSpent;
        continue;
      }
      let outcome: Attempt;
      try {
        const waitedFrom = nowInstant().epochMilliseconds;
        await request.limiter.acquire(
          {
            tokens:
              estimateJudgedTextTokens({ text: state.text, limits: this.limits }) + questionTokens,
            tenantId: request.projectId,
          },
          signal,
        );
        limiterWaitMs += nowInstant().epochMilliseconds - waitedFrom;
        outcome = await this.send({
          text: state.text,
          request,
          isTruncated: state.isTruncated,
          attempt,
          ...(signal ? { signal } : {}),
        });
      } catch (error) {
        // A cancelled or broken send says nothing about the classifier, but frees the probe.
        this.recordSend("neutral", gate.probe);
        throw error;
      }
      this.recordSend(breakerHealthOf({ outcome, request }), gate.probe);

      const settled = settle({ outcome, state, isLastAttempt: attempt === MAX_ATTEMPTS });
      if (settled.kind === "settled") {
        return {
          ...fittingAnnouncedOn({ judgement: settled.judgement, request, state }),
          limiterWaitMs,
        };
      }
      if (outcome.kind === "retry") await this.sleep(outcome.waitMs, signal);
    }
    return { ...instantEvalSkipped("classifier_rate_limited"), limiterWaitMs };
  }

  /**
   * One held-back turn, not sent. Behind an unanswered probe it is free until the probe is
   * overdue, and an answer lets the text use every attempt it has left.
   * Otherwise it fails as a 500 would, with the same wait.
   */
  private async holdBack({
    isAwaitingProbe,
    attempt,
    state,
    signal,
  }: {
    isAwaitingProbe: boolean;
    attempt: number;
    state: AttemptState;
    signal: AbortSignal | undefined;
  }): Promise<{ judgement?: InstantEvalJudgement; attemptsSpent: 0 | 1 }> {
    const waitMs = backoffMs(attempt);
    if (!isAwaitingProbe) {
      const held: Attempt = { kind: "retry", waitMs, isRateLimited: false };
      const settled = settle({ outcome: held, state, isLastAttempt: attempt === MAX_ATTEMPTS });
      if (settled.kind === "settled") return { judgement: settled.judgement, attemptsSpent: 1 };
    }
    await this.sleep(waitMs, signal);
    return { attemptsSpent: isAwaitingProbe ? 0 : 1 };
  }

  private breakerAllowsSend(): {
    isAllowed: boolean;
    probe: number | null;
    isAwaitingProbe: boolean;
  } {
    const { state, ...decision } = classifierBreakerAllowsSend({
      state: this.breaker,
      now: this.now(),
    });
    this.breaker = state;
    return decision;
  }

  private recordSend(health: ClassifierSendHealth, probe: number | null): void {
    const before = this.breaker;
    this.breaker = recordClassifierSend({ state: before, health, now: this.now(), probe });
    if (before.openedAt === null && this.breaker.openedAt !== null) {
      logger.warn(
        { consecutiveFailures: this.breaker.consecutiveFailures },
        "Instant Evals judge is down; holding sends back and probing",
      );
    } else if (before.openedAt !== null && this.breaker.openedAt === null) {
      logger.info("Instant Evals judge answered a probe; sending again");
    }
  }

  /**
   * One send, classified into an {@link Attempt}. `attempt` sizes the backoff
   * when the API names no wait of its own.
   */
  private async send({
    text,
    request,
    isTruncated,
    attempt,
    signal,
  }: {
    text: string;
    request: InstantEvalClassifyRequest;
    isTruncated: boolean;
    attempt: number;
    signal?: AbortSignal;
  }): Promise<Attempt> {
    const body = JSON.stringify({
      state: text,
      model: this.model,
      questions: toClassifierQuestions(request.questions),
    });

    let response: Awaited<ReturnType<typeof undiciFetch>>;
    try {
      response = await undiciFetch(this.endpoint, {
        method: "POST",
        headers: {
          authorization: `Bearer ${this.options.apiKey}`,
          "content-type": "application/json",
        },
        body,
        dispatcher: this.dispatcher,
        signal: requestSignal(signal),
      });
    } catch (error) {
      if (signal?.aborted) throw error;
      // A transport failure is worth another try: one dropped socket in a
      // thousand-row query should not cost that row its answer.
      return { kind: "retry", waitMs: backoffMs(attempt), isRateLimited: false };
    }

    if (response.status === 200) {
      const answer = await readBody({ response, signal }).catch((error: unknown) => {
        request.onUsageUnread?.();
        throw error;
      });
      // A cut-off body or a proxy's page is a failed send, worth another try like a dropped socket.
      if (answer.kind === "unreadable") {
        request.onUsageUnread?.();
        return { kind: "retry", waitMs: backoffMs(attempt), isRateLimited: false };
      }
      return readAnswer({
        body: answer.body,
        request,
        isTruncated,
        model: this.model,
        log: this.options.logger,
      });
    }
    return classifyFailure({ response, attempt });
  }
}

type BodyReading = { kind: "read"; body: unknown } | { kind: "unreadable" };

/** The JSON body, or unreadable when the read fails or the text is not JSON. */
async function readBody({
  response,
  signal,
}: {
  response: Awaited<ReturnType<typeof undiciFetch>>;
  signal: AbortSignal | undefined;
}): Promise<BodyReading> {
  let text: string;
  try {
    text = await response.text();
  } catch (error) {
    if (signal?.aborted) throw error;
    return { kind: "unreadable" };
  }
  try {
    return { kind: "read", body: JSON.parse(text) as unknown };
  } catch {
    return { kind: "unreadable" };
  }
}

function readAnswer({
  body,
  request,
  isTruncated,
  model,
  log = logger,
}: {
  body: unknown;
  request: InstantEvalClassifyRequest;
  isTruncated: boolean;
  model: string;
  log?: HttpInstantEvalClassifierOptions["logger"];
}): Attempt {
  const parsed = classifierResponseSchema.safeParse(body);
  // An answer always read some tokens: none, or zero, is a usage that never came back.
  if (!parsed.data?.usage?.input_tokens) request.onUsageUnread?.();
  if (!parsed.success) {
    return {
      kind: "permanent",
      error: new Error("the judge answered with a body that is not its published shape"),
    };
  }
  // Carried for a routed leg's output price; the unrouted price reads input tokens alone.
  const outputTokens = parsed.data.usage?.output_tokens;
  const { questions } = request;
  const answered = instantEvalAnsweredFieldsOf({ questions, response: parsed.data });
  const refused = answered.refusedQuestionIds?.length ?? 0;
  if (refused > 0) {
    log.warn(
      { reason: "classifier_refused", model, refused, asked: questions.length },
      INSTANT_EVAL_REFUSAL_LOG,
    );
  }
  return {
    kind: "answered",
    judgement: {
      ...answered,
      inputTokens: parsed.data.usage?.input_tokens ?? 0,
      ...(outputTokens === undefined ? {} : { outputTokens }),
      isTextTruncated: isTruncated,
    },
  };
}

/** What a send tells the breaker: a caller outside it never reports the classifier down. */
function breakerHealthOf({
  outcome,
  request,
}: {
  outcome: Attempt;
  request: InstantEvalClassifyRequest;
}): ClassifierSendHealth {
  const health = sendHealthOf(outcome);
  return request.countsTowardBreaker === false && health === "down" ? "neutral" : health;
}

/**
 * What a send says about the classifier for the breaker: a rate limit (429, 529) or a permanent
 * refusal is neutral; any other retry is a 5xx, a transport error or our own timeout.
 */
function sendHealthOf(outcome: Attempt): ClassifierSendHealth {
  if (outcome.kind === "answered" || outcome.kind === "too_large") return "up";
  if (outcome.kind === "permanent" || outcome.isRateLimited) return "neutral";
  return "down";
}

/**
 * An answered judgement with what cutting the text cost, from the caller's text to the one last
 * sent, and the cut logged; a judgement with no verdict, or from a whole text, is returned as is.
 */
function fittingAnnouncedOn({
  judgement,
  request,
  state,
}: {
  judgement: InstantEvalJudgement;
  request: InstantEvalClassifyRequest;
  state: AttemptState;
}): InstantEvalJudgement {
  if (!state.isTruncated || judgement.verdicts.length === 0) return judgement;
  const textFitting = instantEvalTextFittingOf({
    original: request.text,
    fitted: state.text,
    limits: state.limits,
  });
  logger.warn(textFitting, "Instant Evals shortened the text to fit the judge");
  return { ...judgement, textFitting };
}

/** What one text has become across the attempts so far. */
interface AttemptState {
  text: string;
  readonly budgetTokens: number;
  readonly limits: InstantEvalClassifierLimits;
  isTruncated: boolean;
  /** Whether the too-large retry has already spent its one cut. */
  isCutForSize: boolean;
}

/** Whether this attempt settled the text, or the loop goes round again. */
type Settlement =
  | { readonly kind: "settled"; readonly judgement: InstantEvalJudgement }
  | { readonly kind: "retry" };

/**
 * What this attempt settles on. Throws only for a permanent refusal, which
 * would fail identically for every row.
 */
function settle({
  outcome,
  state,
  isLastAttempt,
}: {
  outcome: Attempt;
  state: AttemptState;
  isLastAttempt: boolean;
}): Settlement {
  if (outcome.kind === "answered") return settled(outcome.judgement);
  if (outcome.kind === "permanent") {
    throw new InstantEvalClassifierUnavailableError({ reasons: [outcome.error] });
  }
  if (outcome.kind === "too_large") {
    // On the last attempt there is no send left to cut for, and reporting it
    // as rate limited would name the wrong cause entirely.
    return isLastAttempt
      ? settled(instantEvalSkipped("classifier_input_too_large"))
      : cutForRetry(state);
  }
  return isLastAttempt
    ? settled(
        instantEvalSkipped(outcome.isRateLimited ? "classifier_rate_limited" : "classifier_failed"),
      )
    : { kind: "retry" };
}

function settled(judgement: InstantEvalJudgement): Settlement {
  return { kind: "settled", judgement };
}

/**
 * Cuts the text once so it can be sent again, or gives up: the retry's ratio
 * is below any judged text measured, so a second refusal is a text too large.
 */
function cutForRetry(state: AttemptState): Settlement {
  if (state.isCutForSize) return settled(instantEvalSkipped("classifier_input_too_large"));
  state.isCutForSize = true;
  state.isTruncated = true;
  state.text = cutInstantEvalTextForRetry({
    text: state.text,
    budgetTokens: state.budgetTokens,
    limits: state.limits,
  });
  return { kind: "retry" };
}

/** Reads one non-200 into an outcome. */
async function classifyFailure({
  response,
  attempt,
}: {
  response: Awaited<ReturnType<typeof undiciFetch>>;
  attempt: number;
}): Promise<Attempt> {
  const body = await response.text().catch(() => "");
  const { status } = response;

  if (status === 400 && body.includes("max_tokens_exceeded")) return { kind: "too_large" };
  if (status === 429 || status === 529 || status >= 500) {
    const waitMs = instantEvalRetryAfterMsOf({
      header: response.headers.get("retry-after"),
      otherwiseMs: backoffMs(attempt),
    });
    const isRateLimited = status === 429 || status === 529;
    if (waitMs > MAX_RETRY_AFTER_MS) {
      logger.warn(
        { status, waitMs },
        "Instant Evals judge asked for a wait past the cap; waiting the cap",
      );
    }
    return { kind: "retry", waitMs: Math.min(waitMs, MAX_RETRY_AFTER_MS), isRateLimited };
  }
  return {
    kind: "permanent",
    error: new Error(`the judge refused the request with ${status}`),
  };
}

/** 1s, 2s, 4s, 8s: doubles per attempt, capped, when the API names no wait. */
function backoffMs(attempt: number): number {
  return Math.min(1_000 * 2 ** (attempt - 1), MAX_RETRY_AFTER_MS);
}

/**
 * Waits, and stops waiting when the caller cancels: a plain `setTimeout` would
 * hold a cancelled query for the whole `Retry-After` after nobody was
 * listening.
 */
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

/** The caller's cancellation and our own timeout, together. */
function requestSignal(signal?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}
