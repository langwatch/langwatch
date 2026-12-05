/**
 * The sign-up screening's decision model (ADR-223 decision 6): the hosted Jev classifier answers
 * refuse or allow with a probability, or gives no answer; it never throws or overruns its limit.
 * Spec: specs/auth/sign-up-screening.feature
 */
import type {
  InstantEvalJudgement,
  InstantEvalSkipReason,
} from "@langwatch/instant-eval-judge-contract";
import {
  SIGN_UP_DECISION_QUESTION,
  signUpDecisionAnswerOf,
  signUpDecisionTextOf,
  type SignUpDecisionSubject,
  type SignUpDoor,
  type SignUpModelAnswerValue,
  type SignUpModelNoAnswerReason,
} from "@langwatch/organization-contract";
import type { Span } from "@opentelemetry/api";
import { getLangWatchTracer } from "langwatch";

import type { SignUpDecisionModelChannel } from "../channels/sign-up-decision-model.channel.ts";
import { refuseProbabilityOf } from "../rules/sign-up-decision-model.rules.ts";
import type { OrganizationSignals } from "./organization-signals.service.ts";

/** How long a sign-up waits on the model before the address stays unsure. */
export const SIGN_UP_MODEL_TIMEOUT_MS = 2_000;

export type SignUpModelQuestion = SignUpDecisionSubject & Readonly<{ door: SignUpDoor }>;

/** The model's answer and its probability of refuse; with no answer, why. */
export type SignUpModelAnswer =
  | Readonly<{
      outcome: "answered";
      answer: SignUpModelAnswerValue;
      refuseProbability: number;
    }>
  | Readonly<{ outcome: "no_answer"; reason: SignUpModelNoAnswerReason }>;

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
      { attributes: { "signup.screening.door": question.door } },
      async (span: Span) => {
        const answer = await this.#ask(question);
        span.setAttribute("signup.screening.model.outcome", answer.outcome);
        if (answer.outcome === "answered") {
          span.setAttribute("signup.screening.model.answer", answer.answer);
          span.setAttribute("signup.screening.model.refuse_probability", answer.refuseProbability);
        } else {
          span.setAttribute("signup.screening.model.reason", answer.reason);
        }
        return answer;
      },
    );
  }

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
    try {
      const call = this.dependencies.channel.ask({
        text: signUpDecisionTextOf(question),
        signal: stop.signal,
      });
      return this.#read(await Promise.race([call, limit]));
    } catch (failure) {
      if (stop.signal.aborted || isTimeout(failure)) return noAnswer("model_timed_out");
      this.#report(summaryOf(failure));
      return noAnswer("model_failed");
    } finally {
      clearTimeout(timer);
    }
  }

  /** A skip is no answer; a verdict's probability of refuse is the answer. */
  #read(judgement: InstantEvalJudgement): SignUpModelAnswer {
    const verdict = judgement.verdicts.find(
      (candidate) => candidate.questionId === SIGN_UP_DECISION_QUESTION.id,
    );
    if (verdict) {
      const refuseProbability = refuseProbabilityOf(verdict);
      return {
        outcome: "answered",
        answer: signUpDecisionAnswerOf({ refuseProbability }),
        refuseProbability,
      };
    }
    const skipped = judgement.skippedReason;
    const quiet = skipped ? QUIET_SKIPS[skipped] : undefined;
    if (quiet) return noAnswer(quiet);
    this.#report(new Error(`sign-up decision model gave no verdict: ${skipped ?? "none"}`));
    return noAnswer("model_failed");
  }

  #report(failure: Error): void {
    this.dependencies.signals.reportError(failure, { tags: { part: "sign-up-decision-model" } });
  }
}

function noAnswer(reason: SignUpModelNoAnswerReason): SignUpModelAnswer {
  return { outcome: "no_answer", reason };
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
