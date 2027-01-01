/**
 * Which route a judge call on LangWatch's hosted model sends, and the cost estimate prices: the
 * judge router's, else the routed Instant one (ADR-190 decisions 8, 14 and 18). A guardrail check
 * sends the same, marked as one.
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

/** The rollout flags one judge call reads, each off where it could not be read in time. */
type EvaluationRouteFlags = Readonly<{
  isJudgeRouted: boolean;
  isEveryCall: boolean;
  isInstant: boolean;
}>;

/** One Instant judge call, asking which route it sends. */
type InstantRouteCall = Readonly<{
  projectId: string;
  text: string;
  questions: readonly InstantEvalQuestion[];
  flags: EvaluationRouteFlags;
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
  /** Whether the organization has LangWatch Judge (preview). */
  isLangWatchJudgeOn: (input: EvaluationFlagTarget) => Promise<boolean>;
}>;

type JudgeRouteCall = Readonly<{
  /** False on an own decision model, which is never routed. */
  isHostedModel: boolean;
  /** The judge picked LangWatch Evals (preview). */
  isRoutable: boolean;
  /** The judge picked LangWatch Judge (preview), which has one route whatever the flags say. */
  isLangWatchJudge?: boolean | undefined;
  isGuardrail: boolean;
  text: string;
  questions: readonly InstantEvalQuestion[];
  call: Readonly<{ projectId: string; organizationOf: () => Promise<string | undefined> }>;
}>;

type EvaluationJudgeRouteDeps = Readonly<{
  judges: Pick<InstantEvalJudgeApi, "routedSearchCall">;
  judgeRouting: EvaluationJudgeRouting;
}>;

const logger = createLogger("langwatch:evaluation:judging");

/** How long a call waits on its routing flags, as the models door does. */
export const ROUTE_FLAG_WAIT_MS = 2_000;

/** What an LLM-as-judge evaluator asks the router for; the table picks its slot and mode. */
const LLM_JUDGE_ROUTE: InstantEvalJudgeRouteRequest = { job: "llm_judge" };
/** What LangWatch Judge (preview) is asked as, here and on a scenario. */
const LANGWATCH_JUDGE_ROUTE: InstantEvalJudgeRouteRequest = { job: "scenario_judge" };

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
    isLangWatchJudge = false,
    text,
    questions,
    call,
  }: JudgeRouteCall): Promise<InstantEvalJudgeRouteRequest | undefined> {
    if (!isHostedModel) return undefined;
    if (isLangWatchJudge) return LANGWATCH_JUDGE_ROUTE;
    const flags = await this.flagsOf({ isRoutable, call });
    if (flags.isJudgeRouted) return LLM_JUDGE_ROUTE;
    return this.instantRouteOf({ projectId: call.projectId, text, questions, flags });
  }

  /**
   * A leaf read that throws leaves the call unrouted, as runs and the door do. The leaf is asked
   * with every flag off too: it may have no classifier and route anyway. A guardrail reads the
   * same flags the same way, so it is judged by the model of the same check run directly.
   */
  private async instantRouteOf({
    projectId,
    text,
    questions,
    flags: { isEveryCall, isInstant },
  }: InstantRouteCall): Promise<InstantEvalJudgeRouteRequest | undefined> {
    try {
      const routed = await this.deps.judges.routedSearchCall({
        text,
        questions,
        ...(isEveryCall ? { coverage: "every_call" } : {}),
      });
      if (routed.outcome !== "routed") return undefined;
      // With no hosted classifier here the call is routed anyway: recall it as one.
      const isSwitchedOn = isEveryCall || isInstant;
      return isSwitchedOn || routed.isOnlyAnswer ? SEARCH_ROUTE : undefined;
    } catch (error) {
      logger.warn({ error, projectId }, "routed Instant read failed; unrouted");
      return undefined;
    }
  }

  /**
   * The call's flags, under one wait for them all. One that throws, or is still out after it, is
   * off: a guardrail judges inside its caller's request, so a slow flag store never holds it up.
   */
  private async flagsOf({
    isRoutable,
    call: { projectId, organizationOf },
  }: Pick<JudgeRouteCall, "isRoutable" | "call">): Promise<EvaluationRouteFlags> {
    const { judgeRouting } = this.deps;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error("the routing flag did not answer in time")),
        ROUTE_FLAG_WAIT_MS,
      );
    });
    const target = organizationOf().then((organizationId) => ({ projectId, organizationId }));
    const isOn = async (read: (target: EvaluationFlagTarget) => Promise<boolean>) => {
      try {
        return await Promise.race([target.then(read), late]);
      } catch (error) {
        logger.warn({ error, projectId }, "routing flag could not be read; read as off");
        return false;
      }
    };
    try {
      if (isRoutable && (await isOn((input) => judgeRouting.isRouted(input)))) {
        return { isJudgeRouted: true, isEveryCall: false, isInstant: false };
      }
      const [isEveryCall, isInstant] = await Promise.all([
        isOn((input) => judgeRouting.isInstantRouted({ ...input, isEveryCall: true })),
        isOn((input) => judgeRouting.isInstantRouted(input)),
      ]);
      return { isJudgeRouted: false, isEveryCall, isInstant };
    } finally {
      clearTimeout(timer);
    }
  }
}
