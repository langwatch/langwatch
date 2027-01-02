/**
 * The judge router: takes the place of the one hosted classifier call when a call carries a route.
 * Plans each kind the table routes; kinds sharing a first send send it once, each escalates alone.
 * @see dev/docs/adr/190-instant-evals-routed-judgement-is-priced-from-summed-call-cost.md
 * @see modules/instant-eval-judge/specs/instant-eval-judge-router.feature
 */

import {
  GUARDRAIL_JUDGE_LIMITS,
  INSTANT_EVAL_QUESTION_KINDS,
  InstantEvalJudgeStoppedError,
  instantEvalSkipped,
  isInstantEvalSpendBillable,
  type InstantEvalClassification,
  type InstantEvalJudgeRouteRequest,
  type InstantEvalJudgement,
  type InstantEvalQuestion,
  type InstantEvalQuestionKind,
} from "@langwatch/instant-eval-judge-contract";
import { createLogger, type Logger } from "@langwatch/observability";

import { instantEvalJudgeComparedOf } from "../rules/instant-eval-judge-compared.rules.ts";
import {
  instantEvalJudgeClassifierCostOf,
  instantEvalJudgeClassifierWorstCaseNanoUsd,
} from "../rules/instant-eval-judge-route-cost.rules.ts";
import {
  instantEvalJudgeFirstSendLeadsOf,
  instantEvalJudgeKindGroupsOf,
  instantEvalMergedJudgementOf,
  type InstantEvalJudgeKindPart,
} from "../rules/instant-eval-judge-route-merge.rules.ts";
import { instantEvalJudgeRoutePlanOf } from "../rules/instant-eval-judge-route.rules.ts";
import { InstantEvalJudgeCeilingSendService } from "./instant-eval-judge-ceiling-send.service.ts";
import {
  InstantEvalJudgeRouteRunService,
  type InstantEvalJudgeRouteRunDeps,
  type InstantEvalJudgeScenarioLeg,
} from "./instant-eval-judge-route-run.service.ts";

const defaultLogger: Logger = createLogger("langwatch:instant-eval-judge:router");

type InstantEvalJudgeRouterServiceDeps = InstantEvalJudgeRouteRunDeps &
  Readonly<{ logger?: Pick<Logger, "error" | "warn"> }>;

/** A routed classification: today's input with the route it carries. */
type RoutedClassification = Omit<InstantEvalClassification, "route" | "decisionModel"> & {
  readonly route: InstantEvalJudgeRouteRequest;
  /** Present for a scenario criterion: its LLM legs read the judge's own verdict call. */
  readonly scenario?: InstantEvalJudgeScenarioLeg;
};

export class InstantEvalJudgeRouterService {
  private readonly logger: Pick<Logger, "error" | "warn">;

  private constructor(private readonly deps: InstantEvalJudgeRouterServiceDeps) {
    this.logger = deps.logger ?? defaultLogger;
  }

  static create(deps: InstantEvalJudgeRouterServiceDeps): InstantEvalJudgeRouterService {
    return new InstantEvalJudgeRouterService(deps);
  }

  /**
   * A guardrail check answers within its limit, or is a skip that says a model or the whole check
   * ran out of time and carries what its sends paid. Any other call keeps its backends' timeouts.
   */
  async classify(input: RoutedClassification): Promise<InstantEvalJudgement> {
    if (!input.route.isGuardrail) return this.routed(input);
    const limit = AbortSignal.timeout(GUARDRAIL_JUDGE_LIMITS.totalMs);
    const signal = input.signal ? AbortSignal.any([input.signal, limit]) : limit;
    try {
      const judgement = await this.routed({ ...input, signal });
      const isTimedOut = judgement.isTimedOut || (limit.aborted && !input.signal?.aborted);
      if (!judgement.skippedReason || !isTimedOut) return judgement;
      return { ...judgement, isTimedOut: true, skippedReason: "classifier_timed_out" };
    } catch (error) {
      if (!limit.aborted || input.signal?.aborted) throw error;
      const skipped = instantEvalSkipped("classifier_timed_out");
      if (!(error instanceof InstantEvalJudgeStoppedError)) return skipped;
      const { inputTokens, outputTokens, costNanoUsd, mayStillBeCharged } = error;
      const late = mayStillBeCharged ? { mayStillBeCharged } : {};
      return { ...skipped, inputTokens, outputTokens, costNanoUsd, ...late };
    }
  }

  /**
   * Routed when the router can take every question (yes or no always, a score or category when
   * the table routes its kind); otherwise the whole call takes today's classifier call, priced as
   * a routed one so a run never bills some tokens at zero, or a skip on LangWatch Judge.
   */
  private async routed(input: RoutedClassification): Promise<InstantEvalJudgement> {
    const { questions } = input;
    const groups = instantEvalJudgeKindGroupsOf({ questions, table: this.deps.table });
    if (groups.length === 0) {
      return input.route.job === "scenario_judge" ? this.unanswered(input) : this.unrouted(input);
    }
    const parts = this.routedRuns({ input, groups });
    if (parts.length === 1) return (await parts[0]!).judgement;
    return this.merged({ questions, parts, signal: input.signal });
  }

  /**
   * One run per kind, in the kinds' order. Kinds whose plans make the same decision-model first
   * send share one send of all their questions; each kind then escalates from it on its own.
   */
  private routedRuns({
    input,
    groups,
  }: {
    input: RoutedClassification;
    groups: readonly { kind: InstantEvalQuestionKind; questions: readonly InstantEvalQuestion[] }[];
  }): Promise<InstantEvalJudgeKindPart>[] {
    const { projectId, text, signal, route, scenario, costCeiling, onLateSpend } = input;
    const { table } = this.deps;
    const plans = groups.map(({ kind, questions }) =>
      instantEvalJudgeRoutePlanOf({ route, text, questions, table, kind }),
    );
    const runs = plans.map((plan) =>
      InstantEvalJudgeRouteRunService.create({
        deps: this.deps,
        plan,
        projectId,
        signal,
        logger: this.logger,
        scenario,
        costCeiling,
        onLateSpend,
      }),
    );
    const leads = instantEvalJudgeFirstSendLeadsOf({ plans, table });
    const firstSends = runs.map((run, at) => {
      // A gated plan sends nothing first: its gate picks the backend that is asked.
      if (leads[at] !== at || plans[at]!.gate) return undefined;
      const shared = groups.flatMap(({ questions }, other) =>
        leads[other] === at
          ? [
              {
                questions,
                compared: instantEvalJudgeComparedOf({ plan: plans[other]!, questions }),
              },
            ]
          : [],
      );
      return run.firstLeg({
        questions: shared.flatMap(({ questions }) => questions),
        compared: new Map(shared.flatMap(({ compared }) => [...compared])),
      });
    });
    return groups.map(async ({ kind, questions }, at) => {
      const first = firstSends[leads[at]!];
      return { kind, judgement: await runs[at]!.judgeFrom({ questions, first }) };
    });
  }

  /**
   * Every part's verdicts in the order asked. A kind whose run threw is a skip of that kind, so the
   * paid parts stay billed; when none answered and none paid, the throw is today's. On a caller's
   * stop the error carries every part's paid spend, so the stopped batch bills it.
   */
  private async merged({
    questions,
    parts,
    signal,
  }: {
    questions: readonly InstantEvalQuestion[];
    parts: readonly Promise<InstantEvalJudgeKindPart>[];
    signal: AbortSignal | undefined;
  }): Promise<InstantEvalJudgement> {
    const settled = await Promise.allSettled(parts);
    const done = settled.flatMap((part) => (part.status === "fulfilled" ? [part.value] : []));
    const failure = settled.find((part) => part.status === "rejected");
    if (!failure) return instantEvalMergedJudgementOf({ questions, parts: done });
    if (signal?.aborted) throw this.stopped({ settled, done, cause: failure.reason });
    const isPaid = done.some((part) => isInstantEvalSpendBillable(part.judgement));
    if (!isPaid && !done.some((part) => part.judgement.verdicts.length > 0)) throw failure.reason;
    const failed = groupsThatThrew({ settled, kinds: kindsOf(questions) });
    const skips = failed.map((kind) => ({
      kind,
      judgement: instantEvalSkipped("classifier_failed"),
    }));
    return instantEvalMergedJudgementOf({ questions, parts: [...done, ...skips] });
  }

  /** The caller's stop, carrying what every part paid; the bare stop when nothing was sent. */
  private stopped({
    settled,
    done,
    cause,
  }: {
    settled: readonly PromiseSettledResult<InstantEvalJudgeKindPart>[];
    done: readonly InstantEvalJudgeKindPart[];
    cause: unknown;
  }): unknown {
    const stopped = settled.flatMap((part) =>
      part.status === "rejected" && part.reason instanceof InstantEvalJudgeStoppedError
        ? [part.reason]
        : [],
    );
    let inputTokens = 0;
    let outputTokens = 0;
    let costNanoUsd = 0;
    let mayStillBeCharged: true | undefined;
    for (const paid of [...done.map((part) => part.judgement), ...stopped]) {
      inputTokens += paid.inputTokens;
      outputTokens += paid.outputTokens ?? 0;
      costNanoUsd += paid.costNanoUsd ?? 0;
      mayStillBeCharged ||= paid.mayStillBeCharged;
    }
    const spent = { inputTokens, outputTokens, costNanoUsd, mayStillBeCharged };
    if (!isInstantEvalSpendBillable(spent) && !mayStillBeCharged) return cause;
    return new InstantEvalJudgeStoppedError({ ...spent, cause });
  }

  /** LangWatch Judge is never answered by the classifier, so a question no slot takes is a skip. */
  private unanswered({ projectId, questions }: RoutedClassification): InstantEvalJudgement {
    this.logger.error(
      { projectId, kinds: kindsOf(questions) },
      "Instant Evals route: no slot answers this LangWatch Judge call; it is skipped",
    );
    return instantEvalSkipped("classifier_not_configured");
  }

  /** Today's classifier call, priced as routed; under a ceiling it holds its worst case first. */
  private async unrouted({
    projectId,
    text,
    questions,
    signal,
    route,
    costCeiling,
  }: RoutedClassification): Promise<InstantEvalJudgement> {
    const { classifier, limiter, table, pricing } = this.deps;
    if (!classifier) return instantEvalSkipped("classifier_not_configured");
    const classify = async (bill: (costNanoUsd: number) => void) => {
      const judgement = await classifier.classify(
        { projectId, text, questions, limiter },
        ...(signal ? [signal] : []),
      );
      const { inputTokens, outputTokens = 0 } = judgement;
      const costNanoUsd = instantEvalJudgeClassifierCostOf({
        table,
        pricing,
        inputTokens,
        outputTokens,
      });
      bill(costNanoUsd);
      return { ...judgement, costNanoUsd };
    };
    if (!costCeiling) return classify(() => undefined);
    const heldNanoUsd = instantEvalJudgeClassifierWorstCaseNanoUsd({
      table,
      pricing,
      job: route.job,
      text,
      questions,
    });
    const sent = await InstantEvalJudgeCeilingSendService.create({
      costCeiling,
      logger: this.logger,
    }).send({ heldNanoUsd, signal, backend: "classifier", send: classify });
    if (sent.isHeld) return sent.value;
    this.logger.warn(
      { projectId, job: route.job, heldNanoUsd },
      "Instant Evals unrouted send refused by the query cost ceiling",
    );
    return instantEvalSkipped("query_cost_ceiling");
  }
}

/** The kinds asked, in the order the parts were started (the kinds' own order). */
function kindsOf(questions: readonly InstantEvalQuestion[]): InstantEvalQuestionKind[] {
  return INSTANT_EVAL_QUESTION_KINDS.filter((kind) => questions.some((q) => q.kind === kind));
}

/** The kinds whose run threw, by position: parts start in the kinds' order. */
function groupsThatThrew({
  settled,
  kinds,
}: {
  settled: readonly PromiseSettledResult<InstantEvalJudgeKindPart>[];
  kinds: readonly InstantEvalQuestionKind[];
}): InstantEvalQuestionKind[] {
  return kinds.filter((_, at) => settled[at]?.status === "rejected");
}
