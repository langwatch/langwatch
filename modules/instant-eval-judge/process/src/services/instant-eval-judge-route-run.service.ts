/**
 * One routed call's legs for questions of one kind: the plan's primary (a first send it may share
 * with other kinds), then the pair in parallel or an escalation for unsure answers, with fallbacks
 * for a backend that is down. A gated plan asks its gate, then the primary or the escalation alone.
 * @see modules/instant-eval-judge/specs/instant-eval-judge-router.feature
 */

import {
  InstantEvalJudgeStoppedError,
  instantEvalSkipped,
  isInstantEvalJudgeLlmKind,
  isInstantEvalSpendBillable,
  type InstantEvalClassification,
  type InstantEvalJudgeCostCeiling,
  type InstantEvalJudgeRoutePricing,
  type InstantEvalJudgeRouteGate,
  type InstantEvalJudgeRouteTable,
  type InstantEvalJudgement,
  type InstantEvalQuestion,
} from "@langwatch/instant-eval-judge-contract";
import type { Logger } from "@langwatch/observability";

import type {
  InstantEvalClassifierChannel,
  InstantEvalRateLimiter,
} from "../channels/instant-eval-classifier.channel.ts";
import type { InstantEvalHostedDecisionsChannel } from "../channels/instant-eval-hosted-decisions.channel.ts";
import type { InstantEvalLlmJudgeChannel } from "../channels/instant-eval-llm-judge.channel.ts";
import {
  instantEvalJudgeComparedIdsOf,
  instantEvalJudgeSurerLegOf,
  instantEvalJudgeUnsureQuestionsOf,
} from "../rules/instant-eval-judge-compared.rules.ts";
import {
  instantEvalJudgeLongestTextOf,
  instantEvalJudgeSendWorstCaseNanoUsd,
  instantEvalJudgeSpendAfterCall,
} from "../rules/instant-eval-judge-route-cost.rules.ts";
import {
  instantEvalJudgeLegsJoined,
  instantEvalRoutedVerdictsOf,
  isInstantEvalJudgeLegAnswered,
  type InstantEvalJudgeAnsweredLeg,
  type InstantEvalJudgeFirstLeg,
  type InstantEvalJudgeLeg as Leg,
  type InstantEvalJudgeRoutePlan,
} from "../rules/instant-eval-judge-route.rules.ts";
import {
  InstantEvalJudgeBackendSendService,
  type InstantEvalJudgeSendSpend,
} from "./instant-eval-judge-backend-send.service.ts";
import { InstantEvalJudgeCeilingSendService } from "./instant-eval-judge-ceiling-send.service.ts";
import { InstantEvalJudgeGatedLegsService } from "./instant-eval-judge-gated-legs.service.ts";
import {
  InstantEvalJudgeGuardrailTriesService,
  type InstantEvalJudgeAsk,
} from "./instant-eval-judge-guardrail-tries.service.ts";
import type { InstantEvalScenarioLlmVerdictService } from "./instant-eval-scenario-llm-verdict.service.ts";

export type InstantEvalJudgeRouteRunDeps = Readonly<{
  table: InstantEvalJudgeRouteTable;
  pricing: InstantEvalJudgeRoutePricing;
  classifier: InstantEvalClassifierChannel | undefined;
  hostedDecisions: InstantEvalHostedDecisionsChannel | undefined;
  llmJudge: InstantEvalLlmJudgeChannel;
  limiter: InstantEvalRateLimiter;
}>;

/**
 * A scenario criterion's routed call: its LLM legs read the judge's own verdict call, shared by
 * every criterion of the judgement, by this criterion's key instead of asking a question.
 */
export type InstantEvalJudgeScenarioLeg = Readonly<{
  criterionKey: string;
  /** The raw criterion: the gate's task line as the benchmark measured it, unframed. */
  criterionText: string;
  verdicts: InstantEvalScenarioLlmVerdictService;
}>;

type InstantEvalJudgeRouteRunInput = Readonly<{
  deps: InstantEvalJudgeRouteRunDeps;
  plan: InstantEvalJudgeRoutePlan;
  projectId: string;
  signal: AbortSignal | undefined;
  logger: Pick<Logger, "error">;
  scenario?: InstantEvalJudgeScenarioLeg | undefined;
  /** A judged query's spend cap: each send holds its worst case first (ADR-190 decision 13). */
  costCeiling?: InstantEvalJudgeCostCeiling | undefined;
  onLateSpend?: InstantEvalClassification["onLateSpend"];
}>;

/** One routed call's legs, the calls they paid for and what the routing reports. */
export class InstantEvalJudgeRouteRunService {
  private readonly deps: InstantEvalJudgeRouteRunDeps;
  private readonly plan: InstantEvalJudgeRoutePlan;
  private readonly projectId: string;
  private readonly signal: AbortSignal | undefined;
  private readonly logger: Pick<Logger, "error">;
  private readonly scenario: InstantEvalJudgeScenarioLeg | undefined;
  private readonly ceilingSend: InstantEvalJudgeCeilingSendService | undefined;
  private readonly backends: InstantEvalJudgeBackendSendService;
  private readonly tries: InstantEvalJudgeGuardrailTriesService;
  private readonly flags: string[] = [];
  private isTimedOut = false;
  private mayStillBeCharged: true | undefined;
  private inputTokens = 0;
  private outputTokens = 0;
  private costNanoUsd = 0;

  private constructor(input: InstantEvalJudgeRouteRunInput) {
    this.deps = input.deps;
    this.plan = input.plan;
    this.projectId = input.projectId;
    this.signal = input.signal;
    this.logger = input.logger;
    this.scenario = input.scenario;
    const { costCeiling, logger, plan } = input;
    this.tries = InstantEvalJudgeGuardrailTriesService.create({ plan, table: input.deps.table });
    this.backends = InstantEvalJudgeBackendSendService.create({
      ...input.deps,
      ...input,
      flag: (flag) => this.flags.push(flag),
    });
    this.ceilingSend = costCeiling
      ? InstantEvalJudgeCeilingSendService.create({ costCeiling, logger })
      : undefined;
    const { inputView, isViewMissing, refusedView, longerView } = plan;
    if (isViewMissing) this.flags.push(`${inputView}_view_missing`);
    if (refusedView) this.flags.push(`${refusedView}_view_refused`);
    if (longerView) this.flags.push(`${longerView}_view_not_shorter`);
  }

  static create(input: InstantEvalJudgeRouteRunInput): InstantEvalJudgeRouteRunService {
    return new InstantEvalJudgeRouteRunService(input);
  }

  /**
   * One kind's judgement from a first send, its own or one shared; a gated plan takes none. A
   * caller's stop after paid legs carries their spend, so the stopped batch still bills it; any
   * other throw after paid legs is a skip carrying that spend, so a merged call bills it too.
   */
  async judgeFrom({
    questions,
    first,
  }: {
    questions: readonly InstantEvalQuestion[];
    first?: Promise<InstantEvalJudgeFirstLeg> | undefined;
  }): Promise<InstantEvalJudgement> {
    try {
      const { gate, escalateTo } = this.plan;
      // The table refuses a gate with no escalation at boot; without one the plan runs ungated.
      if (gate && escalateTo) return await this.judgeGated({ questions, gate, escalateTo });
      const comparedIds = instantEvalJudgeComparedIdsOf({ plan: this.plan, questions });
      const firstSend = await (first ?? this.firstLeg({ questions, comparedIds }));
      return await this.judgeLegs({ questions, firstSend });
    } catch (error) {
      if (this.signal?.aborted && (this.isPaid() || this.mayStillBeCharged)) {
        throw new InstantEvalJudgeStoppedError({ ...this.spent(), cause: error });
      }
      if (!this.isPaid()) throw error;
      this.logger.error({ error }, "Instant Evals routed run failed after paid legs");
      return this.nothingAnswered({ outcome: "failed", reason: "classifier_failed" });
    }
  }

  /**
   * The plan's first send for these questions: the primary, or both legs of a pair at once. A send
   * shared by several kinds is told which questions their own plans compare.
   */
  async firstLeg({
    questions,
    comparedIds,
  }: {
    questions: readonly InstantEvalQuestion[];
    comparedIds: ReadonlySet<string>;
  }): Promise<InstantEvalJudgeFirstLeg> {
    const { primary, pairWith, escalateTo } = this.plan;
    const send = { questions, comparedIds, isFirstTry: true };
    if (!pairWith) {
      const leg = await this.ask({ ...send, backend: primary, next: escalateTo });
      return { primary: leg, tried: this.tries.state };
    }
    const own = { ...send, backend: primary, skip: [pairWith] };
    const isRetryHeld = this.tries.holdsRetry(own);
    const a = this.ask(own);
    const b = this.ask({ ...send, backend: pairWith, skip: [primary], isRetryHeld });
    // Both settle before a stop is rethrown, so a leg answering after the other stopped is billed.
    await Promise.allSettled([a, b]);
    return { primary: await a, pairWith: await b, tried: this.tries.state };
  }

  private async judgeLegs({
    questions,
    firstSend,
  }: {
    questions: readonly InstantEvalQuestion[];
    firstSend: InstantEvalJudgeFirstLeg;
  }): Promise<InstantEvalJudgement> {
    const { primary, escalateTo } = this.plan;
    this.tries.resume(firstSend.tried);
    if (firstSend.pairWith)
      return this.pair({ questions, a: firstSend.primary, b: firstSend.pairWith });
    const first = await this.ownAnswer({ questions, first: firstSend.primary });
    if (first.outcome === "failed") {
      if (!escalateTo || !this.tries.isRetryLeft) return this.nothingAnswered(first);
      this.flags.push("primary_failed");
      const second = await this.ask({
        backend: escalateTo,
        questions,
        skip: [primary],
        isFirstTry: this.tries.state === "none",
      });
      if (second.outcome === "failed") return this.nothingAnswered(second);
      return this.result({ questions, legs: [second], escalated: second.answers.size });
    }
    return this.escalateUnsure({ questions, first });
  }

  /** A gated plan: its gate, then each question's branch alone (ADR-190 decision 11). */
  private async judgeGated({
    questions,
    gate,
    escalateTo,
  }: {
    questions: readonly InstantEvalQuestion[];
    gate: InstantEvalJudgeRouteGate;
    escalateTo: string;
  }): Promise<InstantEvalJudgement> {
    const { asked, escalated, waitMs } = await InstantEvalJudgeGatedLegsService.create({
      plan: this.plan,
      gate,
      escalateTo,
      logger: this.logger,
      flag: (flag) => this.flags.push(flag),
      ask: (input) => this.ask(input),
      askGate: (input) => this.askOne({ ...input, limitMs: this.tries.gateLimitMs }),
      isRetryLeft: () => this.tries.isRetryLeft,
      holdsRetry: (ask) => this.tries.holdsRetry(ask),
      taskOf: (question) => this.scenario?.criterionText ?? question.instructions,
    }).ask(questions);
    const legs = asked.filter(isInstantEvalJudgeLegAnswered);
    const failed = asked.findLast((leg) => leg.outcome === "failed");
    if (legs.length === 0 && failed?.outcome === "failed") return this.nothingAnswered(failed);
    return this.result({ questions, legs, escalated, waitMs });
  }

  /**
   * The first send as this kind's own leg. A shared send that answered none of this kind's
   * questions failed for this kind, so they go to the primary's fallbacks, as a failed send would.
   */
  private async ownAnswer({
    questions,
    first,
  }: {
    questions: readonly InstantEvalQuestion[];
    first: Leg;
  }): Promise<Leg> {
    if (first.outcome === "failed" || questions.some((q) => first.answers.has(q.id))) return first;
    const { primary } = this.plan;
    this.flags.push(`${primary}_failed:classifier_provider_unavailable`);
    const comparedIds = instantEvalJudgeComparedIdsOf({ plan: this.plan, questions });
    return this.ask({ backend: primary, questions, comparedIds, skip: [primary] });
  }

  private async escalateUnsure({
    questions,
    first,
  }: {
    questions: readonly InstantEvalQuestion[];
    first: InstantEvalJudgeAnsweredLeg;
  }): Promise<InstantEvalJudgement> {
    const { plan } = this;
    const { escalateTo } = plan;
    const unsure = instantEvalJudgeUnsureQuestionsOf({ plan, questions, answers: first.answers });
    if (!escalateTo || unsure.length === 0) return this.result({ questions, legs: [first] });
    if (!this.tries.isEscalationLeft) {
      this.flags.push("escalation_skipped");
      return this.result({ questions, legs: [first] });
    }
    // The escalation's fallbacks never ask the primary again: it already answered or failed.
    const second = await this.ask({
      backend: escalateTo,
      questions: unsure,
      skip: [plan.primary],
      isAnswerKept: true,
    });
    const escalated = second.outcome === "answered" ? second.answers.size : 0;
    if (escalated < unsure.length) this.flags.push("escalation_failed");
    if (second.outcome === "failed") return this.result({ questions, legs: [first] });
    return this.result({ questions, legs: [second, first], escalated });
  }

  /** A pair's two legs; per question the surer answer by its kind's rule wins, primary on a tie. */
  private pair({
    questions,
    a,
    b,
  }: {
    questions: readonly InstantEvalQuestion[];
    a: Leg;
    b: Leg;
  }): InstantEvalJudgement {
    if (a.outcome === "failed" && b.outcome === "failed") return this.nothingAnswered(a);
    const legs = [a, b].filter(isInstantEvalJudgeLegAnswered);
    const pick = (questionId: string) => instantEvalJudgeSurerLegOf({ questionId, legs });
    return this.result({ questions, legs, pick });
  }

  /**
   * A backend, then its enabled fallbacks, leaving out those in `skip`; the last failure otherwise.
   * An LLM that answered only some questions leaves the rest to the next fallback.
   */
  private async ask({
    questions,
    comparedIds,
    ...ask
  }: InstantEvalJudgeAsk & {
    questions: readonly InstantEvalQuestion[];
    /** The questions whose answers the run compares; an escalation's are compared with nothing. */
    comparedIds?: ReadonlySet<string>;
  }): Promise<Leg> {
    const { backend } = ask;
    let last: Leg = { outcome: "failed", reason: "classifier_provider_unavailable" };
    let answered: InstantEvalJudgeAnsweredLeg | undefined;
    let pending = questions;
    for (const { candidate, limitMs } of this.tries.turnsOf(ask)) {
      const leg = await this.askOne({
        backend: candidate,
        questions: pending,
        limitMs,
        comparedIds,
      });
      last = leg;
      if (leg.outcome === "failed") {
        this.isTimedOut ||= leg.isTimedOut === true;
        this.flags.push(`${candidate}_failed:${leg.reason}`);
        continue;
      }
      if (candidate !== backend) this.flags.push(`fallback:${backend}->${candidate}`);
      answered = instantEvalJudgeLegsJoined({ first: answered, next: leg });
      pending = pending.filter((question) => !leg.answers.has(question.id));
      if (pending.length === 0 || !this.isLlm(candidate)) return answered;
    }
    return answered ?? last;
  }

  private isLlm(backend: string): boolean {
    return isInstantEvalJudgeLlmKind(this.deps.table.backends[backend]?.kind);
  }

  /**
   * One backend's answer. Under a cost ceiling the send first holds its worst case, and a send the
   * ceiling cannot hold is a failed leg that sends nothing; the hold becomes what the send billed.
   */
  private async askOne(input: {
    backend: string;
    questions: readonly InstantEvalQuestion[];
    /** A decision model's own text in place of the plan's view: the gate's framing of the case. */
    text?: string;
    /** Shorter than the backend's own timeout, on a guardrail. */
    limitMs?: number | undefined;
    comparedIds?: ReadonlySet<string> | undefined;
  }): Promise<Leg> {
    const { ceilingSend } = this;
    const { backend, questions, text, comparedIds } = input;
    // A scenario's LLM leg reads the judgement's one shared send, which holds its own worst case.
    if (!ceilingSend || (this.scenario && this.isLlm(backend)))
      return this.backends.send({ ...input, paid: (spend) => void this.paid(spend) });
    const { table, pricing } = this.deps;
    // A switched-off backend sends nothing, so it holds nothing: it fails as not configured.
    if (table.backends[backend]?.enabled === false) {
      return { outcome: "failed", reason: "classifier_not_configured" };
    }
    const heldNanoUsd = instantEvalJudgeSendWorstCaseNanoUsd({
      backend,
      table,
      pricing,
      job: this.plan.job,
      text: text ?? instantEvalJudgeLongestTextOf(this.plan),
      questions,
      comparedIds,
    });
    const sent = await ceilingSend.send({
      heldNanoUsd,
      signal: this.signal,
      backend,
      send: (bill, unread) =>
        this.backends.send({
          ...input,
          paid: (spend) => {
            bill(this.paid(spend));
            if (spend.isUsageUnread) unread();
          },
        }),
    });
    if (sent.isHeld) return sent.value;
    this.flags.push(`cost_ceiling:${backend}`);
    return { outcome: "failed", reason: "query_cost_ceiling" };
  }

  /** Bills one send into the run's spend and answers what it cost us. */
  private paid({ backend, inputTokens, outputTokens, ...sent }: InstantEvalJudgeSendSpend): number {
    this.mayStillBeCharged ||= sent.mayStillBeCharged;
    const before = this.costNanoUsd;
    const after = instantEvalJudgeSpendAfterCall({
      spend: {
        inputTokens: this.inputTokens,
        outputTokens: this.outputTokens,
        costNanoUsd: before,
      },
      backend,
      inputTokens,
      outputTokens,
      pricing: this.deps.pricing,
    });
    this.inputTokens = after.spend.inputTokens;
    this.outputTokens = after.spend.outputTokens;
    this.costNanoUsd = after.spend.costNanoUsd;
    if (!after.isUnpriced) return this.costNanoUsd - before;
    this.flags.push(`unpriced:${backend}`);
    // Boot refuses a table with an unpriced reachable backend, so this is a bug, not a deploy slip.
    this.logger.error(
      { backend },
      "Instant Evals router called a backend with no configured price",
    );
    return 0;
  }

  /**
   * Nothing answered: the platform's skip reason, carrying any paid legs' spend. A channel's throw
   * is rethrown, as an unrouted call does, only when nothing was paid and no guardrail timed out.
   */
  private nothingAnswered(leg: Extract<Leg, { outcome: "failed" }>): InstantEvalJudgement {
    const isGuardrailTimeout = this.isTimedOut && this.tries.isGuardrail;
    if (leg.error !== undefined && !this.isPaid() && !isGuardrailTimeout) throw leg.error;
    return {
      ...instantEvalSkipped(leg.reason),
      ...this.spent(),
      ...(this.isTimedOut ? { isTimedOut: true } : {}),
      routing: this.routing({}),
    };
  }

  /**
   * The verdicts the legs supplied; a pair's legs waited side by side, so the longer wait. A gated
   * plan gives its branches' wait itself.
   */
  private result({
    questions,
    legs,
    escalated = 0,
    pick,
    waitMs,
  }: {
    questions: readonly InstantEvalQuestion[];
    legs: readonly InstantEvalJudgeAnsweredLeg[];
    escalated?: number;
    pick?: (questionId: string) => InstantEvalJudgeAnsweredLeg | undefined;
    waitMs?: number;
  }): InstantEvalJudgement {
    const { verdicts, answeredBy } = instantEvalRoutedVerdictsOf({ questions, legs, pick });
    const waits = legs.map((leg) => leg.limiterWaitMs);
    const legsWaitMs =
      waitMs ?? (pick ? Math.max(0, ...waits) : waits.reduce((sum, ms) => sum + ms, 0));
    return {
      verdicts,
      isTextTruncated: legs.some((leg) => leg.isTextTruncated),
      limiterWaitMs: legsWaitMs,
      ...this.spent(),
      routing: this.routing({ answeredBy, escalated }),
    };
  }

  private spent() {
    const { inputTokens, outputTokens, costNanoUsd, mayStillBeCharged } = this;
    const late = mayStillBeCharged ? { mayStillBeCharged } : {};
    return { inputTokens, outputTokens, costNanoUsd, ...late };
  }

  /** Whether a leg billed anything, input tokens or a cost for output alone. */
  private isPaid(): boolean {
    return isInstantEvalSpendBillable(this.spent());
  }

  private routing({
    answeredBy = {},
    escalated = 0,
  }: {
    answeredBy?: Record<string, number>;
    escalated?: number;
  }) {
    const { mode, slot, inputView } = this.plan;
    return { answeredBy, escalated, mode, slot, inputView, flags: [...this.flags] };
  }
}
