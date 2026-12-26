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
  type InstantEvalJudgeRouteStep,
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
  instantEvalJudgeComparedIdsOn,
  instantEvalJudgeComparedOf,
  instantEvalJudgeSurerLegOf,
  instantEvalJudgeUnsureQuestionsOf,
  type InstantEvalJudgeCompared,
  type InstantEvalJudgeStepLeg,
} from "../rules/instant-eval-judge-compared.rules.ts";
import {
  instantEvalJudgeLongestTextOf,
  instantEvalJudgeSendWorstCaseNanoUsd,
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
import { InstantEvalJudgeBackendSendService } from "./instant-eval-judge-backend-send.service.ts";
import { InstantEvalJudgeCeilingSendService } from "./instant-eval-judge-ceiling-send.service.ts";
import { InstantEvalJudgeGatedLegsService } from "./instant-eval-judge-gated-legs.service.ts";
import {
  InstantEvalJudgeGuardrailTriesService,
  type InstantEvalJudgeAsk,
} from "./instant-eval-judge-guardrail-tries.service.ts";
import { InstantEvalJudgeRouteSpendService } from "./instant-eval-judge-route-spend.service.ts";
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
  private readonly spend: InstantEvalJudgeRouteSpendService;
  private readonly tries: InstantEvalJudgeGuardrailTriesService;
  private readonly flags: string[] = [];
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
      return await this.judgeLegs({ questions, firstSend });
    } catch (error) {
      if (this.signal?.aborted && (this.isPaid() || this.spent().mayStillBeCharged)) {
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
    compared,
  }: {
    questions: readonly InstantEvalQuestion[];
    compared: InstantEvalJudgeCompared;
  }): Promise<InstantEvalJudgeFirstLeg> {
    const { primary, pairWith } = this.plan;
    const send = { questions, compared, isFirstTry: true };
    if (!pairWith) {
      const later = instantEvalJudgeStepsOf(this.plan).slice(1);
      const [next] = this.tries.findNext(later.map((step) => step.backend));
      const leg = await this.ask({ ...send, backend: primary, next });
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
    this.tries.resume(firstSend.tried);
    if (firstSend.pairWith)
      return this.pair({ questions, a: firstSend.primary, b: firstSend.pairWith });
    const first = await this.ownAnswer({ questions, first: firstSend.primary });
    return this.passOnUnsure({ questions, first });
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
    const compared = instantEvalJudgeComparedOf({ plan: this.plan, questions });
    return this.ask({ backend: primary, questions, compared, skip: [primary] });
  }

  /**
   * The steps after the first: each is asked the questions whose latest answer is missing or under
   * its own step's threshold, and its answer replaces that one. A step that fails or runs out of
   * time leaves its questions to the next; when none answers one, its latest answer is kept.
   */
  private async passOnUnsure({
    questions,
    first,
  }: {
    questions: readonly InstantEvalQuestion[];
    first: Leg;
  }): Promise<InstantEvalJudgement> {
    const steps = instantEvalJudgeStepsOf(this.plan);
    const answered: InstantEvalJudgeStepLeg[] = [];
    let last = first;
    if (first.outcome === "answered") answered.push({ at: 0, leg: first });
    for (let at = 1; at < steps.length; at++) {
      const step = instantEvalJudgeUnsureQuestionsOf({ steps, at, questions, answered });
      if (step.unsure.length === 0) continue;
      const isAnswerKept = answered.length > 0;
      if (!this.tries.isStepLeft({ at, isAnswerKept })) {
        if (isAnswerKept) this.flags.push("escalation_skipped");
        break;
      }
      last = await this.askStep({ steps, at, ...step, isAnswerKept });
      if (last.outcome === "answered") answered.unshift({ at, leg: last });
    }
    if (last.outcome === "failed" && answered.length === 0) return this.nothingAnswered(last);
    const later = answered.filter(({ at }) => at > 0);
    const isPassedOn = ({ id }: InstantEvalQuestion) =>
      later.some(({ leg }) => leg.answers.has(id));
    const escalated = questions.filter(isPassedOn).length;
    return this.result({ questions, legs: answered.map(({ leg }) => leg), escalated });
  }

  /**
   * One later step on the questions left to it. Its fallbacks never ask another step, nor a backend
   * what it answered; all but the last step are asked how sure they are.
   */
  private async askStep({
    steps,
    at,
    unsure,
    answeredBy,
    isAnswerKept,
  }: {
    steps: readonly InstantEvalJudgeRouteStep[];
    at: number;
    unsure: readonly InstantEvalQuestion[];
    answeredBy: ReadonlyMap<string, string>;
    isAnswerKept: boolean;
  }): Promise<Leg> {
    const { backend } = steps[at]!;
    const others = steps.map((step) => step.backend).filter((name) => name !== backend);
    const hasAnsweredAll = (name: string) => unsure.every(({ id }) => answeredBy.get(id) === name);
    const behind = steps.slice(at + 1).map((step) => step.backend);
    const isMiddleStep = behind.length > 0;
    if (at === 1 && !isAnswerKept) this.flags.push("primary_failed");
    const leg = await this.ask({
      backend,
      questions: unsure,
      skip: [...new Set([...others, ...[...answeredBy.values()].filter(hasAnsweredAll)])],
      isFirstTry: this.tries.state === 0,
      isAnswerKept,
      ...(isAnswerKept ? { answeredBy } : {}),
      ...(isMiddleStep
        ? {
            isMiddleStep,
            next: this.tries.findNext(behind)[0],
            compared: instantEvalJudgeComparedOf({ plan: this.plan, questions: unsure }),
          }
        : {}),
    });
    const answers = leg.outcome === "answered" ? leg.answers.size : 0;
    if (!isMiddleStep && isAnswerKept && answers < unsure.length) {
      this.flags.push("escalation_failed");
    }
    return leg;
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
   * An LLM that answered only some questions leaves the rest to the next fallback, and so does any
   * backend of an escalation, whose questions have no later leg to go to.
   */
  private async ask({
    questions,
    compared,
    answeredBy,
    ...ask
  }: InstantEvalJudgeAsk & {
    questions: readonly InstantEvalQuestion[];
    /** The questions whose answers the run compares; the last step's are compared with nothing. */
    compared?: InstantEvalJudgeCompared;
    /** A later step's: the backend that already answered a question, not asked it again. */
    answeredBy?: ReadonlyMap<string, string>;
  }): Promise<Leg> {
    const { backend } = ask;
    let last: Leg = { outcome: "failed", reason: "classifier_provider_unavailable" };
    let answered: InstantEvalJudgeAnsweredLeg | undefined;
    let pending = questions;
    for (const { candidate, limitMs } of this.tries.turnsOf(ask)) {
      const asked = pending.filter(({ id }) => answeredBy?.get(id) !== candidate);
      if (asked.length === 0) continue;
      const comparedIds =
        compared && instantEvalJudgeComparedIdsOn({ compared, backend: candidate });
      const leg = await this.askOne({
        backend: candidate,
        questions: asked,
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
      const isRestLeft = answeredBy !== undefined || this.isLlm(candidate);
      pending = pending.filter(
        (question) => !leg.answers.has(question.id) && (isRestLeft || !asked.includes(question)),
      );
      if (pending.length === 0) return answered;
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
      return this.backends.send({ ...input, paid: (spend) => void this.spend.bill(spend) });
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
            bill(this.spend.bill(spend));
            if (spend.isUsageUnread) unread();
          },
        }),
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
    return this.spend.spent();
  }

  private isPaid(): boolean {
    return this.spend.isPaid();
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
