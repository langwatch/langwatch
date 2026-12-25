/**
 * The sign-up screening's decision model (ADR-223 decision 6): Claude Haiku on Bedrock EU, asked
 * in the tagged prompt's words, answers allow, unsure or refuse with a probability, or gives no
 * answer; it never throws or overruns its limit. Spec: specs/auth/sign-up-screening.feature
 */
import type {
  InstantEvalJudgement,
  InstantEvalSkipReason,
} from "@langwatch/instant-eval-judge-contract";
import { counter } from "@langwatch/observability/metrics";
import {
  SIGN_UP_DECISION_QUESTION_ID,
  signUpDecisionAnswerOf,
  signUpDecisionTextOf,
  signUpDecisionWordsFor,
  signUpModelNoAnswerReasonSchema,
  type SignUpDecisionSubject,
  type SignUpDoor,
  type SignUpModelAnswerValue,
  type SignUpModelNoAnswerReason,
  type SignUpScreeningGatewayKeysCheck,
} from "@langwatch/organization-contract";
import type { Span } from "@opentelemetry/api";
import { getLangWatchTracer } from "langwatch";

import type { SignUpDecisionModelChannel } from "../channels/sign-up-decision-model.channel.ts";
import { refuseProbabilityOf } from "../rules/sign-up-decision-model.rules.ts";
import {
  signUpScreeningSubjectOf,
  type SignUpScreeningSubject,
} from "../rules/sign-up-screening-gateway.rules.ts";
import { signUpScreeningGatewayTraceOf } from "../rules/sign-up-screening-trace.rules.ts";
import type { OrganizationSignals } from "./organization-signals.service.ts";
import type { SignUpDecisionPromptService } from "./sign-up-decision-prompt.service.ts";

/** How long a sign-up waits on the model before the address stays unsure. */
export const SIGN_UP_MODEL_TIMEOUT_MS = 2_000;

const SIGN_UP_MODEL_RESULTS = [
  "allow",
  "unsure",
  "refuse",
  ...signUpModelNoAnswerReasonSchema.options,
] as const;

/** The metric name is an external interface: an alert reads the share of no answers from it. */
const signUpScreeningModelResultsTotal = counter({
  name: "langwatch_sign_up_screening_model_results_total",
  description:
    "Sign-up screening decision model calls by result: the answer, or why there was none",
  zeroSeries: (["sign_ups", "companies"] satisfies SignUpScreeningSubject[]).flatMap((subject) =>
    SIGN_UP_MODEL_RESULTS.map((result) => ({ subject, result })),
  ),
});

/** The screening id names the trace the gateway call joins; it is never shown to the model. */
export type SignUpModelQuestion = SignUpDecisionSubject &
  Readonly<{ door: SignUpDoor; screeningId: string }>;

/** The prompt version a question was asked in: its handle and number, never its words. */
export type SignUpModelPrompt = Readonly<{ handle: string; version: number }>;

/** The model's answer and its probability of refuse; with no answer, why; and the prompt asked. */
export type SignUpModelAnswer =
  | Readonly<{
      outcome: "answered";
      answer: SignUpModelAnswerValue;
      refuseProbability: number;
      prompt: SignUpModelPrompt;
    }>
  | Readonly<{
      outcome: "no_answer";
      reason: SignUpModelNoAnswerReason;
      prompt: SignUpModelPrompt | null;
    }>;

/** Our own limit passing, told apart from a classifier failure. */
class SignUpModelTimedOut extends Error {}

/** The classifier's skips that say nothing is wrong with it: no key here, or its rate is spent. */
const QUIET_SKIPS: Readonly<Partial<Record<InstantEvalSkipReason, SignUpModelNoAnswerReason>>> = {
  classifier_not_configured: "model_unavailable",
  classifier_rate_limited: "model_capped",
  query_cost_ceiling: "model_capped",
};

export class SignUpDecisionModelService {
  static create(dependencies: {
    channel: SignUpDecisionModelChannel;
    prompt: Pick<SignUpDecisionPromptService, "current">;
    signals: Pick<OrganizationSignals, "reportError">;
  }): SignUpDecisionModelService {
    return new SignUpDecisionModelService(dependencies);
  }

  readonly #tracer = getLangWatchTracer("langwatch.organization.sign-up-screening");

  private constructor(
    private readonly dependencies: Parameters<typeof SignUpDecisionModelService.create>[0],
  ) {}

  decide(question: SignUpModelQuestion): Promise<SignUpModelAnswer> {
    return this.#tracer.withActiveSpan(
      "SignUpDecisionModel.decide",
      // The answer is screening data: the span carries the named attributes and no output
      { attributes: { "signup.screening.door": question.door }, dataCapture: "none" },
      async (span: Span) => {
        const answer = await this.#ask(question);
        span.setAttribute("signup.screening.model.outcome", answer.outcome);
        if (answer.outcome === "answered") {
          span.setAttribute("signup.screening.model.answer", answer.answer);
          span.setAttribute("signup.screening.model.refuse_probability", answer.refuseProbability);
        } else {
          span.setAttribute("signup.screening.model.reason", answer.reason);
        }
        signUpScreeningModelResultsTotal.inc({
          subject: signUpScreeningSubjectOf({ door: question.door }),
          result: answer.outcome === "answered" ? answer.answer : answer.reason,
        });
        return answer;
      },
    );
  }

  /** One deadline covers the prompt read and the call, so a stalled read never overruns it. */
  async #ask(question: SignUpModelQuestion): Promise<SignUpModelAnswer> {
    const stop = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const limit = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        const timedOut = new SignUpModelTimedOut();
        stop.abort(timedOut);
        reject(timedOut);
      }, SIGN_UP_MODEL_TIMEOUT_MS);
    });
    limit.catch(() => {});
    let prompt: SignUpModelPrompt | null = null;
    try {
      const current = await Promise.race([this.dependencies.prompt.current(), limit]);
      if (current.kind === "unavailable") {
        return noAnswer({ reason: "prompt_unavailable", prompt: null });
      }
      prompt = { handle: current.handle, version: current.version };
      const call = this.dependencies.channel.ask({
        door: question.door,
        text: signUpDecisionTextOf(question),
        question: signUpDecisionWordsFor({
          words: current.question,
          googleAccount: question.googleAccount,
        }),
        signal: stop.signal,
        gatewayTrace: signUpScreeningGatewayTraceOf({
          screeningId: question.screeningId,
          door: question.door,
          prompt,
        }),
      });
      return this.#read({ judgement: await Promise.race([call, limit]), prompt });
    } catch (failure) {
      if (stop.signal.aborted || isTimeout(failure)) {
        return noAnswer({ reason: "model_timed_out", prompt });
      }
      this.#report(summaryOf(failure));
      return noAnswer({ reason: "model_failed", prompt });
    } finally {
      clearTimeout(timer);
    }
  }

  /** A skip is no answer; a verdict's probability of refuse, read through the bands, is. */
  #read({
    judgement,
    prompt,
  }: {
    judgement: InstantEvalJudgement;
    prompt: SignUpModelPrompt;
  }): SignUpModelAnswer {
    const verdict = judgement.verdicts.find(
      (candidate) => candidate.questionId === SIGN_UP_DECISION_QUESTION_ID,
    );
    if (verdict) {
      const refuseProbability = refuseProbabilityOf(verdict);
      return {
        outcome: "answered",
        answer: signUpDecisionAnswerOf({ refuseProbability }),
        refuseProbability,
        prompt,
      };
    }
    const skipped = judgement.skippedReason;
    const quiet = skipped ? QUIET_SKIPS[skipped] : undefined;
    if (quiet) return noAnswer({ reason: quiet, prompt });
    this.#report(new Error(`sign-up decision model gave no verdict: ${skipped ?? "none"}`));
    return noAnswer({ reason: "model_failed", prompt });
  }

  /** Both gateway keys' states for the Ops checkup (ADR-223); never a key. */
  async checkGatewayKeys({
    modelRequested,
  }: {
    modelRequested: boolean;
  }): Promise<SignUpScreeningGatewayKeysCheck> {
    const [signUps, companies] = await Promise.all([
      this.dependencies.channel.checkKey("sign_ups"),
      this.dependencies.channel.checkKey("companies"),
    ]);
    return { modelRequested, keys: { signUps, companies } };
  }

  #report(failure: Error): void {
    this.dependencies.signals.reportError(failure, { tags: { part: "sign-up-decision-model" } });
  }
}

function noAnswer({
  reason,
  prompt,
}: {
  reason: SignUpModelNoAnswerReason;
  prompt: SignUpModelPrompt | null;
}): SignUpModelAnswer {
  return { outcome: "no_answer", reason, prompt };
}

function isTimeout(failure: unknown): boolean {
  if (failure instanceof SignUpModelTimedOut) return true;
  return failure instanceof Error && failure.name === "TimeoutError";
}

/**
 * A failed call may carry the text it sent, and so the address and name: only its kind and
 * status are reported, so neither reaches a log line the attempt store's retention cannot reach.
 */
function summaryOf(failure: unknown): Error {
  const kind = failure instanceof Error ? failure.name : typeof failure;
  const status =
    failure instanceof Error && "statusCode" in failure ? ` ${String(failure.statusCode)}` : "";
  return new Error(`sign-up decision model failed: ${kind}${status}`);
}
