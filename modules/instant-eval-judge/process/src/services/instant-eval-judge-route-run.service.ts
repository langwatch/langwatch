/**
 * One routed call's legs for questions of one kind: the plan's primary (a first send it may share
 * with other kinds), then the pair in parallel or the later steps for unsure answers, with
 * fallbacks for a backend that is down. A gated plan asks its gate, then one of the two alone.
 * @see modules/instant-eval-judge/specs/instant-eval-judge-router.feature
 */

import {
  InstantEvalJudgeStoppedError,
  instantEvalJudgeStepsOf,
  instantEvalSkipped,
  isInstantEvalJudgeLlmKind,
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
import { instantEvalTextFittingFieldOf } from "../rules/instant-eval-classifier-text.rules.ts";
import {
  instantEvalJudgeComparedIdsOn,
  instantEvalJudgeComparedOf,
  instantEvalJudgeSurerLegOf,
  type InstantEvalJudgeCompared,
} from "../rules/instant-eval-judge-compared.rules.ts";
import {
  instantEvalJudgeLongestTextOf,
  instantEvalJudgeSendWorstCaseNanoUsd,
} from "../rules/instant-eval-judge-route-cost.rules.ts";
import {
  instantEvalJudgeLegsJoined,
  instantEvalJudgePendingAfter,
  instantEvalRoutedVerdictsOf,
  isInstantEvalJudgeLegAnswered,
  type InstantEvalJudgeAnsweredLeg,
  type InstantEvalJudgeFirstLeg,
  type InstantEvalJudgeLeg as Leg,
  type InstantEvalJudgeRoutePlan,
} from "../rules/instant-eval-judge-route.rules.ts";
import {
  findInstantEvalFailureBeside,
  instantEvalFailureKeptPast,
} from "../rules/instant-eval-model-refusal.rules.ts";
import { InstantEvalJudgeBackendSendService } from "./instant-eval-judge-backend-send.service.ts";
import { InstantEvalJudgeCeilingSendService } from "./instant-eval-judge-ceiling-send.service.ts";
import { InstantEvalJudgeGatedLegsService } from "./instant-eval-judge-gated-legs.service.ts";
import { InstantEvalJudgeGuardrailTriesService } from "./instant-eval-judge-guardrail-tries.service.ts";
import { InstantEvalJudgeLegRecordService } from "./instant-eval-judge-leg-record.service.ts";
import { InstantEvalJudgePairAskService } from "./instant-eval-judge-pair-ask.service.ts";
import { InstantEvalJudgeRouteSpendService } from "./instant-eval-judge-route-spend.service.ts";
import {
  InstantEvalJudgeStepLegsService,
  type InstantEvalJudgeQuestionsAsk,
} from "./instant-eval-judge-step-legs.service.ts";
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

type AskOneInput = {
  backend: string;
  questions: readonly InstantEvalQuestion[];
  /** A decision model's own text in place of the plan's view: a gate's, or the full trace. */
  text?: string;
  /** Shorter than the backend's own timeout, on a guardrail. */
  limitMs?: number | undefined;
  comparedIds?: ReadonlySet<string> | undefined;
  /** It rates the case and judges none of the questions. */
  isGate?: true;
};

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
  private readonly spend: InstantEvalJudgeRouteSpendService;
  private readonly tries: InstantEvalJudgeGuardrailTriesService;
  private readonly flags: string[] = [];
  private readonly record = InstantEvalJudgeLegRecordService.create();
  private isTimedOut = false;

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
    this.spend = InstantEvalJudgeRouteSpendService.create({
      pricing: input.deps.pricing,
      logger,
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
      const compared = instantEvalJudgeComparedOf({ plan: this.plan, questions });
      const firstSend = await (first ?? this.firstLeg({ questions, compared }));
      if (first) this.record.noteShared({ questions, first: firstSend });
      return await this.judgeLegs({ questions, firstSend });
    } catch (error) {
      if (this.signal?.aborted && (this.spend.isPaid() || this.spend.spent().mayStillBeCharged)) {
        throw new InstantEvalJudgeStoppedError({ ...this.spend.spent(), cause: error });
      }
      if (!this.spend.isPaid()) throw error;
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
    compared,
    laterStepIds,
  }: {
    questions: readonly InstantEvalQuestion[];
    compared: InstantEvalJudgeCompared;
    /** The questions whose own plan has a later step; those of this run's plan when absent. */
    laterStepIds?: ReadonlySet<string>;
  }): Promise<InstantEvalJudgeFirstLeg> {
    const { primary, pairWith } = this.plan;
    const send = { questions, compared, isFirstTry: true };
    if (!pairWith) {
      const leg = await this.ask({
        ...send,
        backend: primary,
        next: this.secondStep,
        laterStepIds,
      });
      return { primary: leg, tried: this.tries.state, refusedBy: this.record.refusedBy };
    }
    const own = { ...send, backend: primary, skip: [pairWith] };
    const isRetryHeld = this.tries.holdsRetry(own);
    const partner = { ...send, backend: pairWith, skip: [primary], isRetryHeld };
    const { isGuardrail } = this.tries;
    const legs = await InstantEvalJudgePairAskService.create({ isGuardrail }).askBoth({
      primary: (beside) => this.ask({ ...own, beside }),
      pairWith: (beside) => this.ask({ ...partner, beside }),
    });
    return { ...legs, tried: this.tries.state, refusedBy: this.record.refusedBy };
  }

  private async judgeLegs({
    questions,
    firstSend,
  }: {
    questions: readonly InstantEvalQuestion[];
    firstSend: InstantEvalJudgeFirstLeg;
  }): Promise<InstantEvalJudgement> {
    this.tries.resume(firstSend.tried);
    if (firstSend.pairWith)
      return this.pair({ questions, a: firstSend.primary, b: firstSend.pairWith });
    const first = await this.ownAnswer({ questions, first: firstSend.primary });
    const { legs, last, escalated } = await InstantEvalJudgeStepLegsService.create({
      plan: this.plan,
      tries: this.tries,
      flag: (flag) => this.flags.push(flag),
      ask: (input) => this.ask(input),
    }).askAfter({ questions, first });
    if (last.outcome === "failed" && legs.length === 0) return this.nothingAnswered(last);
    return this.result({ questions, legs, escalated });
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
    const { asked, failed, escalated, waitMs } = await InstantEvalJudgeGatedLegsService.create({
      plan: this.plan,
      gate,
      escalateTo,
      logger: this.logger,
      flag: (flag) => this.flags.push(flag),
      ask: (input) => this.ask(input),
      askGate: (input) => this.askOne({ ...input, isGate: true, limitMs: this.tries.gateLimitMs }),
      isRetryLeft: () => this.tries.isRetryLeft,
      holdsRetry: (ask) => this.tries.holdsRetry(ask),
      taskOf: (question) => this.scenario?.criterionText ?? question.instructions,
    }).ask(questions);
    const legs = asked.filter(isInstantEvalJudgeLegAnswered);
    if (legs.length === 0 && failed) return this.nothingAnswered(failed);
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
    const isRefused = questions.some((question) => this.record.isRefused(question));
    const reason = isRefused ? "classifier_refused" : "classifier_provider_unavailable";
    this.flags.push(`${primary}_failed:${reason}`);
    const compared = instantEvalJudgeComparedOf({ plan: this.plan, questions });
    const next = this.secondStep;
    return this.ask({ backend: primary, questions, compared, skip: [primary], next });
  }

  /** The step asked after the first one, whose time a guardrail keeps for it. */
  private get secondStep(): string | undefined {
    const later = instantEvalJudgeStepsOf(this.plan).slice(1);
    return this.tries.findNext(later.map((step) => step.backend))[0];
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
    if (a.outcome === "failed" && b.outcome === "failed")
      return this.nothingAnswered(findInstantEvalFailureBeside([a, b]) ?? a);
    const legs = [a, b].filter(isInstantEvalJudgeLegAnswered);
    const pick = (questionId: string) => instantEvalJudgeSurerLegOf({ questionId, legs });
    return this.result({ questions, legs, pick });
  }

  /**
   * A backend, then its enabled fallbacks, leaving out those in `skip`; the last failure otherwise.
   * `instantEvalJudgePendingAfter` names the questions an answer leaves to the next fallback.
   */
  private async ask({
    questions,
    compared,
    answeredBy,
    laterStepIds,
    beside,
    text,
    ...ask
  }: InstantEvalJudgeQuestionsAsk): Promise<Leg> {
    const { backend } = ask;
    let last = this.record.unaskedLegOf(questions);
    let answered: InstantEvalJudgeAnsweredLeg | undefined;
    let pending = questions;
    const pendingFor = (name: string) =>
      this.record.openTo({ backend: name, questions: pending, answeredBy });
    const isNeeded = (name: string) => pendingFor(name).length > 0;
    const hasLaterStep = ({ id }: InstantEvalQuestion) =>
      laterStepIds ? laterStepIds.has(id) : ask.next !== undefined;
    for (const { candidate, limitMs } of this.tries.turnsOf({ ...ask, isNeeded })) {
      const asked = pendingFor(candidate);
      const comparedIds =
        compared && instantEvalJudgeComparedIdsOn({ compared, backend: candidate });
      const leg = await this.askOne({
        backend: candidate,
        questions: asked,
        ...(text === undefined ? {} : { text }),
        limitMs,
        comparedIds,
      });
      pending = await InstantEvalJudgePairAskService.openAfter({ beside, pending, asked, leg });
      last = this.isOff(candidate) ? instantEvalFailureKeptPast({ last, off: leg }) : leg;
      if (leg.outcome === "failed") {
        this.isTimedOut ||= leg.isTimedOut === true;
        this.flags.push(`${candidate}_failed:${leg.reason}`);
        continue;
      }
      if (candidate !== backend) this.flags.push(`fallback:${backend}->${candidate}`);
      answered = instantEvalJudgeLegsJoined({ first: answered, next: leg });
      const isRestLeft = ask.isRestPassedOn === true || this.isLlm(candidate);
      pending = instantEvalJudgePendingAfter({ pending, asked, leg, isRestLeft, hasLaterStep });
      if (pending.length === 0) return answered;
    }
    return answered ?? last;
  }

  private isOff(backend: string): boolean {
    return this.deps.table.backends[backend]?.enabled === false;
  }

  private isLlm(backend: string): boolean {
    return isInstantEvalJudgeLlmKind(this.deps.table.backends[backend]?.kind);
  }

  /** One backend's answer, kept in the run's record: its time, any time limit, its refusals. */
  private askOne(input: AskOneInput): Promise<Leg> {
    const { backend, questions } = input;
    const isJudging = input.isGate !== true && !this.isOff(backend);
    return this.record.keep({ backend, questions, isJudging, send: () => this.sendOne(input) });
  }

  /**
   * One backend's answer. Under a cost ceiling the send first holds its worst case, and a send the
   * ceiling cannot hold is a failed leg that sends nothing; the hold becomes what the send billed.
   */
  private async sendOne(input: AskOneInput): Promise<Leg> {
    const { ceilingSend } = this;
    const { backend, questions, text, comparedIds } = input;
    // A scenario's LLM leg reads the judgement's one shared send, which holds its own worst case.
    if (!ceilingSend || (this.scenario && this.isLlm(backend)))
      return this.backends.send({ ...input, paid: (spend) => void this.spend.bill(spend) });
    const { table, pricing } = this.deps;
    // A switched-off backend sends nothing, so it holds nothing: it fails as not configured.
    if (this.isOff(backend)) {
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
    const askedAt = performance.now();
    const sent = await ceilingSend.send<Leg>({
      heldNanoUsd,
      signal: this.signal,
      backend,
      send: async (bill, unread) => {
        // The wait for the hold is part of the send's limit, as its wait on the limiter is.
        const limitMs = input.limitMs && Math.floor(input.limitMs - (performance.now() - askedAt));
        if (limitMs !== undefined && limitMs <= 0) {
          this.flags.push(`${backend}_timed_out`);
          return {
            outcome: "failed",
            reason: "classifier_provider_unavailable",
            isTimedOut: true,
          };
        }
        return this.backends.send({
          ...input,
          limitMs,
          paid: (spend) => {
            bill(this.spend.bill(spend));
            if (spend.isUsageUnread) unread();
          },
        });
      },
    });
    if (sent.isHeld) return sent.value;
    this.flags.push(`cost_ceiling:${backend}`);
    return { outcome: "failed", reason: "query_cost_ceiling" };
  }

  /**
   * Nothing answered: the platform's skip reason, carrying any paid legs' spend. A channel's throw
   * is rethrown, as an unrouted call does, only when nothing was paid and no guardrail timed out.
   */
  private nothingAnswered(leg: Extract<Leg, { outcome: "failed" }>): InstantEvalJudgement {
    const isGuardrailTimeout = this.isTimedOut && this.tries.isGuardrail;
    if (leg.error !== undefined && !this.spend.isPaid() && !isGuardrailTimeout) throw leg.error;
    return {
      ...instantEvalSkipped(leg.reason),
      ...this.spend.spent(),
      ...(this.isTimedOut ? { isTimedOut: true } : {}),
      ...this.record.refusedFieldOf({ answered: [] }),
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
    const { verdicts, answeredBy, supplyingLegs } = instantEvalRoutedVerdictsOf({
      questions,
      legs,
      pick,
    });
    const waits = legs.map((leg) => leg.limiterWaitMs);
    const legsWaitMs =
      waitMs ?? (pick ? Math.max(0, ...waits) : waits.reduce((sum, ms) => sum + ms, 0));
    return {
      verdicts,
      ...this.record.refusedFieldOf({ answered: verdicts.map((one) => one.questionId) }),
      isTextTruncated: legs.some((leg) => leg.isTextTruncated),
      // Only a leg whose verdict is returned tells what its text lost.
      ...instantEvalTextFittingFieldOf(supplyingLegs.map((leg) => leg.textFitting)),
      limiterWaitMs: legsWaitMs,
      ...this.spend.spent(),
      routing: this.routing({ answeredBy, escalated }),
    };
  }

  private routing(answers: { answeredBy?: Record<string, number>; escalated?: number }) {
    const { plan, flags } = this;
    return this.record.routingOf({ plan, flags, table: this.deps.table, ...answers });
  }
}
