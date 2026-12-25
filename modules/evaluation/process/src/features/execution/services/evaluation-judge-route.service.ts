/**
 * Which route a judge call on LangWatch's hosted model sends: the judge router's, else the routed
 * Instant one (ADR-190 decisions 8, 14 and 18). A guardrail check sends the same, marked as one.
 * @see modules/instant-eval-judge/specs/instant-eval-judge-router.feature
 */
import {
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
  isGuardrail: boolean;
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
    if (!route) return {};
    return { route: call.isGuardrail ? { ...route, isGuardrail: true } : route };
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
    if (
      isRoutable &&
      (await this.deps.judgeRouting.isRouted({
        projectId: call.projectId,
        organizationId: await call.organizationOf(),
      }))
    ) {
      return LLM_JUDGE_ROUTE;
    }
    return this.instantRouteOf({ ...call, text, questions, isGuardrail });
  }

  /**
   * A leaf read that throws leaves the call unrouted, as runs and the door do. A flag read that
   * throws is off, and the leaf is still asked: it may have no classifier and route anyway. While
   * a classifier is there, only the every-call flag moves a guardrail off it.
   */
  private async instantRouteOf({
    projectId,
    organizationOf,
    text,
    questions,
    isGuardrail,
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
      const isSwitchedOn = isGuardrail ? isEveryCall : isFlagged;
      return isSwitchedOn || routed.isOnlyAnswer ? SEARCH_ROUTE : undefined;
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
