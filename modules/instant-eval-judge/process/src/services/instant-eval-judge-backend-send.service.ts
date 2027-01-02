/**
 * One backend's send in a routed run: a decision model's leg, or one LLM call per question in
 * parallel, asked its sureness where the run compares it. Only the caller's stop is rethrown: the
 * leg's own timeout is a failed leg, so the paid legs stay billed and the page is not retried.
 * @see modules/instant-eval-judge/specs/instant-eval-judge-router.feature
 */

import {
  isInstantEvalJudgeLlmKind,
  type InstantEvalJudgeLlmKind,
  type InstantEvalJudgeReasoningEffort,
  type InstantEvalClassification,
  type InstantEvalJudgeRoutePricing,
  type InstantEvalJudgeRouteTable,
  type InstantEvalQuestion,
} from "@langwatch/instant-eval-judge-contract";
import type { Logger } from "@langwatch/observability";

import type {
  InstantEvalClassifierChannel,
  InstantEvalRateLimiter,
} from "../channels/instant-eval-classifier.channel.ts";
import type { InstantEvalHostedDecisionsChannel } from "../channels/instant-eval-hosted-decisions.channel.ts";
import type { InstantEvalLlmJudgeChannel } from "../channels/instant-eval-llm-judge.channel.ts";
import { instantEvalJudgeLateSpendOf } from "../rules/instant-eval-judge-route-cost.rules.ts";
import type {
  InstantEvalJudgeLeg as Leg,
  InstantEvalJudgeRoutePlan,
} from "../rules/instant-eval-judge-route.rules.ts";
import { instantEvalLlmPromptJobOf } from "../rules/instant-eval-llm-judge-wire.rules.ts";
import { instantEvalLlmSurenessOf } from "../rules/instant-eval-llm-sureness.rules.ts";
import { instantEvalScenarioLlmVerdictOf } from "../rules/instant-eval-scenario-judge.rules.ts";
import { InstantEvalJudgeDecisionLegService } from "./instant-eval-judge-decision-leg.service.ts";
import { InstantEvalJudgeLlmLegService } from "./instant-eval-judge-llm-leg.service.ts";
import type { InstantEvalJudgeScenarioLeg } from "./instant-eval-judge-route-run.service.ts";
import type { InstantEvalScenarioLlmVerdictCall } from "./instant-eval-scenario-llm-verdict.service.ts";

/**
 * One send's tokens. `isUsageUnread`: the call went out and no usage came back.
 * `mayStillBeCharged`: it was given up on while open, so its usage may be billed later.
 */
export type InstantEvalJudgeSendSpend = {
  backend: string;
  inputTokens: number;
  outputTokens: number;
  isUsageUnread?: boolean;
  mayStillBeCharged?: true;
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
  pricing: InstantEvalJudgeRoutePricing;
  /** Told what a given-up LLM or Decisions send cost once known; absent, that send is cut off. */
  onLateSpend?: InstantEvalClassification["onLateSpend"];
  /** Adds a routing flag to the run's. */
  flag: (flag: string) => void;
  /** A scenario criterion's run: its LLM legs read the judge's shared verdict call. */
  scenario?: InstantEvalJudgeScenarioLeg | undefined;
}>;

export class InstantEvalJudgeBackendSendService {
  private constructor(private readonly input: InstantEvalJudgeBackendSendInput) {}

  static create(input: InstantEvalJudgeBackendSendInput): InstantEvalJudgeBackendSendService {
    return new InstantEvalJudgeBackendSendService(input);
  }

  /** Prices a given-up send's tokens and reports them; undefined when the caller takes none. */
  private get onLateUsage() {
    const { onLateSpend, pricing } = this.input;
    if (!onLateSpend) return undefined;
    return (usage: Omit<InstantEvalJudgeSendSpend, "isUsageUnread" | "mayStillBeCharged">) =>
      onLateSpend(instantEvalJudgeLateSpendOf({ ...usage, pricing }));
  }

  /**
   * `text` in place of the plan's view is the gate's framing of the case, or a later step's full
   * trace. `limitMs`, a guardrail's, bounds the send and its wait on the limiter. An LLM says how
   * sure it is for `comparedIds`.
   */
  async send({
    backend,
    questions,
    text,
    limitMs,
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
    const timeoutMs = Math.min(config.timeoutMs, limitMs ?? Infinity);
    if (isInstantEvalJudgeLlmKind(config.kind)) {
      return this.askLlm({
        backend,
        wire: config.kind,
        model: config.model,
        questions,
        timeoutMs,
        limitMs,
        reasoningEffort: config.reasoningEffort,
        maxOutputTokens: config.maxOutputTokens,
        comparedIds,
        paid,
      });
    }
    const { table, classifier, hostedDecisions, limiter, projectId, plan, signal, flag } =
      this.input;
    const { onLateUsage } = this;
    const { logger } = this.input;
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
      onLateUsage,
      logger,
    });
    const { kind, model, retries } = config;
    return leg.ask({ backend, kind, model, timeoutMs, limitMs, retries, questions, text });
  }

  /** One LLM call per question, in parallel, or a scenario's shared verdict call. */
  private async askLlm({
    backend,
    wire,
    model,
    questions,
    timeoutMs,
    limitMs,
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
    limitMs: number | undefined;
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
    const { llmJudge, limiter, projectId, plan, signal, logger, table } = this.input;
    const { onLateUsage } = this;
    const config = table.backends[backend];
    const leg = InstantEvalJudgeLlmLegService.create({
      llmJudge,
      limiter,
      projectId,
      job: instantEvalLlmPromptJobOf({ backend: config, job: plan.job, kind: plan.kind }),
      text: plan.fullText,
      signal,
      retries: config?.retries,
      limitMs,
      logger,
      paid: (spend) => paid({ backend, ...spend }),
      ...(onLateUsage ? { onLateUsage: (usage) => onLateUsage({ backend, ...usage }) } : {}),
    });
    const { answers, reason, isTimedOut, textFitting, refusedIds } = await leg.ask({
      call,
      questions,
      comparedIds,
    });
    const refused = refusedIds ? { refusedIds } : {};
    if (answers.size === 0) {
      return { outcome: "failed", reason, ...(isTimedOut ? { isTimedOut } : {}), ...refused };
    }
    if (answers.size < questions.length) this.input.flag(`${backend}_partial:${reason}`);
    return {
      outcome: "answered",
      backend,
      answers,
      isTextTruncated: textFitting !== undefined,
      ...(textFitting ? { textFitting } : {}),
      limiterWaitMs: 0,
      ...(isTimedOut ? { isTimedOut } : {}),
      ...refused,
    };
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
    const { textFitting } = reading;
    return {
      outcome: "answered",
      backend,
      answers,
      isTextTruncated: textFitting !== undefined,
      ...(textFitting ? { textFitting } : {}),
      limiterWaitMs: 0,
    };
  }
}
