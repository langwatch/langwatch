/**
 * One backend's send in a routed run: a decision model's leg, or one LLM call per question in
 * parallel, asked its sureness where the run compares it. Only the caller's stop is rethrown: the
 * leg's own timeout is a failed leg, so the paid legs stay billed and the page is not retried.
 * @see modules/instant-eval-judge/specs/instant-eval-judge-router.feature
 */

import type {
  InstantEvalJudgeLlmKind,
  InstantEvalJudgeReasoningEffort,
  InstantEvalJudgeRouteTable,
  InstantEvalQuestion,
} from "@langwatch/instant-eval-judge-contract";
import type { Logger } from "@langwatch/observability";

import type {
  InstantEvalClassifierChannel,
  InstantEvalRateLimiter,
} from "../channels/instant-eval-classifier.channel.ts";
import type { InstantEvalHostedDecisionsChannel } from "../channels/instant-eval-hosted-decisions.channel.ts";
import type { InstantEvalLlmJudgeChannel } from "../channels/instant-eval-llm-judge.channel.ts";
import type {
  InstantEvalJudgeLeg as Leg,
  InstantEvalJudgeRoutePlan,
} from "../rules/instant-eval-judge-route.rules.ts";
import { instantEvalLlmSurenessOf } from "../rules/instant-eval-llm-sureness.rules.ts";
import { instantEvalScenarioLlmVerdictOf } from "../rules/instant-eval-scenario-judge.rules.ts";
import { InstantEvalJudgeDecisionLegService } from "./instant-eval-judge-decision-leg.service.ts";
import { InstantEvalJudgeLlmLegService } from "./instant-eval-judge-llm-leg.service.ts";
import type { InstantEvalJudgeScenarioLeg } from "./instant-eval-judge-route-run.service.ts";
import type { InstantEvalScenarioLlmVerdictCall } from "./instant-eval-scenario-llm-verdict.service.ts";

/** One send's tokens; `isUsageUnread` when the call went out and no usage came back. */
export type InstantEvalJudgeSendSpend = {
  backend: string;
  inputTokens: number;
  outputTokens: number;
  isUsageUnread?: boolean;
};

type InstantEvalJudgeBackendSendInput = Readonly<{
  table: InstantEvalJudgeRouteTable;
  classifier: InstantEvalClassifierChannel | undefined;
  hostedDecisions: InstantEvalHostedDecisionsChannel | undefined;
  llmJudge: InstantEvalLlmJudgeChannel;
  limiter: InstantEvalRateLimiter;
  projectId: string;
  plan: InstantEvalJudgeRoutePlan;
  signal: AbortSignal | undefined;
  logger: Pick<Logger, "error">;
  /** Adds a routing flag to the run's. */
  flag: (flag: string) => void;
  /** A scenario criterion's run: its LLM legs read the judge's shared verdict call. */
  scenario?: InstantEvalJudgeScenarioLeg;
}>;

export class InstantEvalJudgeBackendSendService {
  private constructor(private readonly input: InstantEvalJudgeBackendSendInput) {}

  static create(input: InstantEvalJudgeBackendSendInput): InstantEvalJudgeBackendSendService {
    return new InstantEvalJudgeBackendSendService(input);
  }

  /**
   * `text` in place of the plan's view is the gate's framing of the case. `limitMs` shortens the
   * backend's own timeout, for a guardrail. An LLM is asked how sure it is for `comparedIds`.
   */
  async send({
    backend,
    questions,
    text,
    limitMs = Infinity,
    comparedIds,
    paid,
  }: {
    backend: string;
    questions: readonly InstantEvalQuestion[];
    text?: string | undefined;
    limitMs?: number | undefined;
    comparedIds?: ReadonlySet<string> | undefined;
    paid: (spend: InstantEvalJudgeSendSpend) => void;
  }): Promise<Leg> {
    const config = this.input.table.backends[backend];
    if (!config) return { outcome: "failed", reason: "classifier_provider_unavailable" };
    // Switched off, by the table or at start for want of a price or a key: never called.
    if (!config.enabled) return { outcome: "failed", reason: "classifier_not_configured" };
    const timeoutMs = Math.min(config.timeoutMs, limitMs);
    if (config.kind !== "jev" && config.kind !== "decisions") {
      return this.askLlm({
        backend,
        wire: config.kind,
        model: config.model,
        questions,
        timeoutMs,
        reasoningEffort: config.reasoningEffort,
        maxOutputTokens: config.maxOutputTokens,
        comparedIds,
        paid,
      });
    }
    const { table, classifier, hostedDecisions, limiter, projectId, plan, signal, flag } =
      this.input;
    const leg = InstantEvalJudgeDecisionLegService.create({
      table,
      classifier,
      hostedDecisions,
      limiter,
      projectId,
      plan,
      signal,
      flag,
      paid,
    });
    const { kind, model } = config;
    return leg.ask({ backend, kind, model, timeoutMs, questions, text });
  }

  /** One LLM call per question, in parallel, or a scenario's shared verdict call. */
  private async askLlm({
    backend,
    wire,
    model,
    questions,
    timeoutMs,
    reasoningEffort,
    maxOutputTokens,
    comparedIds,
    paid,
  }: {
    backend: string;
    wire: InstantEvalJudgeLlmKind;
    model: string | undefined;
    questions: readonly InstantEvalQuestion[];
    timeoutMs: number;
    reasoningEffort: InstantEvalJudgeReasoningEffort | undefined;
    maxOutputTokens: number | undefined;
    comparedIds: ReadonlySet<string> | undefined;
    paid: (spend: InstantEvalJudgeSendSpend) => void;
  }): Promise<Leg> {
    // The table refuses an LLM backend with no model at boot; this keeps the type honest.
    if (!model) return { outcome: "failed", reason: "classifier_not_configured" };
    const call = {
      wire,
      model,
      timeoutMs,
      ...(reasoningEffort ? { reasoningEffort } : {}),
      ...(maxOutputTokens === undefined ? {} : { maxOutputTokens }),
    };
    const { scenario } = this.input;
    if (scenario)
      return this.readScenarioVerdict({ scenario, backend, call, questions, comparedIds, paid });
    const { llmJudge, limiter, projectId, plan, signal, logger } = this.input;
    const leg = InstantEvalJudgeLlmLegService.create({
      llmJudge,
      limiter,
      projectId,
      job: plan.job,
      text: plan.fullText,
      signal,
      logger,
      paid: (spend) => paid({ backend, ...spend }),
    });
    const { answers, reason, isTimedOut } = await leg.ask({ call, questions, comparedIds });
    if (answers.size === 0) {
      return { outcome: "failed", reason, ...(isTimedOut ? { isTimedOut } : {}) };
    }
    if (answers.size < questions.length) this.input.flag(`${backend}_partial:${reason}`);
    return { outcome: "answered", backend, answers, isTextTruncated: false, limiterWaitMs: 0 };
  }

  /** The judgement's shared verdict call on this backend, read by this criterion's key. */
  private async readScenarioVerdict({
    scenario: { criterionKey, verdicts },
    backend,
    call,
    questions,
    comparedIds,
    paid,
  }: {
    scenario: InstantEvalJudgeScenarioLeg;
    backend: string;
    call: InstantEvalScenarioLlmVerdictCall;
    questions: readonly InstantEvalQuestion[];
    comparedIds: ReadonlySet<string> | undefined;
    paid: (spend: InstantEvalJudgeSendSpend) => void;
  }): Promise<Leg> {
    // One criterion is one question, so the call asks for sureness or it does not.
    const asksSureness = questions.some(({ id }) => comparedIds?.has(id));
    const reading = await verdicts.read({
      backend,
      call,
      asksSureness,
      paid: (spend) => paid({ backend, ...spend }),
    });
    if (reading.outcome === "failed") return { outcome: "failed", reason: reading.reason };
    const answer = reading.criteria.get(criterionKey);
    if (answer === undefined) return { outcome: "failed", reason: "classifier_failed" };
    const verdictOf = (questionId: string) =>
      instantEvalScenarioLlmVerdictOf({ questionId, answer });
    const sureness = asksSureness
      ? instantEvalLlmSurenessOf(reading.statedPercents.get(criterionKey))
      : 1;
    const answers = new Map(questions.map(({ id }) => [id, { verdict: verdictOf(id), sureness }]));
    return { outcome: "answered", backend, answers, isTextTruncated: false, limiterWaitMs: 0 };
  }
}
