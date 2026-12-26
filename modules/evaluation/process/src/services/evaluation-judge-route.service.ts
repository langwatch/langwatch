/**
 * Which route a judge call on LangWatch's hosted model sends: a guardrail's own, else the judge
 * router's, else the routed Instant one (ADR-190 decisions 8, 14 and 18). The judge routes by it
 * and the online evaluation cost estimate prices by it.
 * @see modules/instant-eval-judge/specs/instant-eval-judge-router.feature
 */
import {
  GUARDRAIL_ROUTE,
  SEARCH_ROUTE,
  type InstantEvalJudgeApi,
  type InstantEvalJudgeRouteRequest,
  type InstantEvalQuestion,
} from "@langwatch/instant-eval-judge-contract";
import { createLogger } from "@langwatch/observability";

/** The project and its organization, which every organization-ruled flag is read for. */
type EvaluationFlagTarget = { projectId: string; organizationId: string | undefined };

/** One Instant judge call, asking which route it sends. */
type InstantRouteCall = Readonly<{
  projectId: string;
  organizationOf: () => Promise<string | undefined>;
  text: string;
  questions: readonly InstantEvalQuestion[];
}>;

export type EvaluationJudgeRouting = Readonly<{
  /** The judge router flag (ADR-190 decision 8). */
  isRouted: (input: EvaluationFlagTarget) => Promise<boolean>;
  /**
   * The routed Instant flag (ADR-190 decision 14): yes or no questions on LangWatch Instant
   * (preview). With `isEveryCall`, the flag that routes the rest too (decision 18).
   */
  isInstantRouted: (input: EvaluationFlagTarget & { isEveryCall?: true }) => Promise<boolean>;
  /** Whether LangWatch switched its hosted model off for the organization, whatever its plan. */
  isHostedOff: (input: EvaluationFlagTarget) => Promise<boolean>;
}>;

type JudgeRouteCall = Readonly<{
  /** False on an own decision model, which is never routed. */
  isHostedModel: boolean;
  /** The judge picked LangWatch Evals (preview). */
  isRoutable: boolean;
  isGuardrail: boolean;
  text: string;
  questions: readonly InstantEvalQuestion[];
  call: Pick<InstantRouteCall, "projectId" | "organizationOf">;
}>;

type EvaluationJudgeRouteDeps = Readonly<{
  judges: Pick<InstantEvalJudgeApi, "routedSearchCall">;
  judgeRouting: EvaluationJudgeRouting;
}>;

const logger = createLogger("langwatch:evaluation:judging");

/** What an LLM-as-judge evaluator asks the router for; the table picks its slot and mode. */
const LLM_JUDGE_ROUTE: InstantEvalJudgeRouteRequest = { job: "llm_judge" };

export class EvaluationJudgeRouteService {
  private constructor(private readonly deps: EvaluationJudgeRouteDeps) {}

  static create(deps: EvaluationJudgeRouteDeps): EvaluationJudgeRouteService {
    return new EvaluationJudgeRouteService(deps);
  }

  /** The one route a judge call sends; none where the flags and the table leave it unrouted. */
  async routingOf(call: JudgeRouteCall): Promise<{ route?: InstantEvalJudgeRouteRequest }> {
    const route = await this.routeOf(call);
    return route ? { route } : {};
  }

  private async routeOf({
    isHostedModel,
    isRoutable,
    isGuardrail,
    text,
    questions,
    call,
  }: JudgeRouteCall): Promise<InstantEvalJudgeRouteRequest | undefined> {
    if (!isHostedModel) return undefined;
    // A guardrail has 0.8 s or 5 s to answer: it asks one backend, or keeps what it had.
    const guardrail = isGuardrail
      ? await this.guardrailRouteOf({ ...call, text, questions })
      : undefined;
    if (guardrail) return guardrail;
    if (
      isRoutable &&
      (await this.deps.judgeRouting.isRouted({
        projectId: call.projectId,
        organizationId: await call.organizationOf(),
      }))
    ) {
      return LLM_JUDGE_ROUTE;
    }
    if (isGuardrail) return undefined;
    return this.instantRouteOf({ ...call, text, questions });
  }

  /**
   * The guardrail route behind the every-call flag, or with no flag read where no hosted
   * classifier can answer. The leaf is asked first: it reads its own table, the flag is a store.
   */
  private async guardrailRouteOf({
    projectId,
    organizationOf,
    text,
    questions,
  }: InstantRouteCall): Promise<InstantEvalJudgeRouteRequest | undefined> {
    const { judgeRouting, judges } = this.deps;
    let isLeafRead = false;
    try {
      const routed = await judges.routedSearchCall({
        text,
        questions,
        coverage: "every_call",
        isGuardrail: true,
      });
      isLeafRead = true;
      if (routed.outcome !== "routed") return undefined;
      if (routed.isOnlyAnswer) return GUARDRAIL_ROUTE;
      const organizationId = await organizationOf();
      const isFlagged = await judgeRouting.isInstantRouted({
        projectId,
        organizationId,
        isEveryCall: true,
      });
      return isFlagged ? GUARDRAIL_ROUTE : undefined;
    } catch (error) {
      logger.warn({ error, projectId, isLeafRead }, "routed guardrail read failed");
      // Past the leaf's answer a hosted classifier is there to ask; before it none may be, and a
      // call with no route would then take the search plan, which can ask a second model.
      return isLeafRead ? undefined : GUARDRAIL_ROUTE;
    }
  }

  /**
   * A leaf read that throws leaves the call unrouted, as runs and the door do. A flag read that
   * throws is off, and the leaf is still asked: it may have no classifier and route anyway.
   */
  private async instantRouteOf({
    projectId,
    organizationOf,
    text,
    questions,
  }: InstantRouteCall): Promise<InstantEvalJudgeRouteRequest | undefined> {
    try {
      const { isEveryCall, isFlagged } = await this.instantFlagsOf({ projectId, organizationOf });
      const routed = await this.deps.judges.routedSearchCall({
        text,
        questions,
        ...(isEveryCall ? { coverage: "every_call" } : {}),
      });
      if (routed.outcome !== "routed") return undefined;
      // With no hosted classifier here the call is routed anyway: recall it as one.
      return isFlagged || routed.isOnlyAnswer ? SEARCH_ROUTE : undefined;
    } catch (error) {
      logger.warn({ error, projectId }, "routed Instant read failed; unrouted");
      return undefined;
    }
  }

  /** The two rollout flags; the organization lookup is inside, so a failing one reads as off. */
  private async instantFlagsOf({
    projectId,
    organizationOf,
  }: Pick<InstantRouteCall, "projectId" | "organizationOf">): Promise<{
    isEveryCall: boolean;
    isFlagged: boolean;
  }> {
    const { judgeRouting } = this.deps;
    try {
      const target = { projectId, organizationId: await organizationOf() };
      const isEveryCall = await judgeRouting.isInstantRouted({ ...target, isEveryCall: true });
      return {
        isEveryCall,
        isFlagged: isEveryCall || (await judgeRouting.isInstantRouted(target)),
      };
    } catch (error) {
      logger.warn({ error, projectId }, "routed Instant flags could not be read; read as off");
      return { isEveryCall: false, isFlagged: false };
    }
  }
}
