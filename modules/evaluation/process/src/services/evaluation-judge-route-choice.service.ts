/**
 * Which route one judge call sends, if any: a guardrail's own, `llm_judge` under the judge router
 * flag, else `search` on LangWatch Instant (preview) under its flags, or wherever the table names
 * no hosted classifier. The judge routes by it and the online evaluation cost estimate prices by it.
 * @see dev/docs/adr/190-instant-evals-routed-judgement-is-priced-from-summed-call-cost.md
 */
import {
  GUARDRAIL_ROUTE,
  type InstantEvalJudgeApi,
  type InstantEvalJudgeRouteRequest,
  type InstantEvalQuestion,
  SEARCH_ROUTE,
} from "@langwatch/instant-eval-judge-contract";
import type { ModelProviderApi } from "@langwatch/model-provider-contract";
import { createLogger } from "@langwatch/observability";

import type { EvaluationJudgeRouting } from "./evaluation-judge-routing.service.ts";

type DecisionResolution = Awaited<ReturnType<ModelProviderApi["resolveDecisionModel"]>>;

type EvaluationJudgeRouteDeps = Readonly<{
  judges: Pick<InstantEvalJudgeApi, "routedSearchCall">;
  judgeRouting: Pick<EvaluationJudgeRouting, "isRouted" | "isInstantRouted">;
}>;

/** One call as the rule reads it: what it runs on, what it asks, and for which project. */
type JudgeRouteCall = Readonly<{
  projectId: string;
  /** Asked only when a flag read needs it. */
  organizationOf: () => Promise<string | undefined>;
  resolved: DecisionResolution;
  /** The judge picked LangWatch Evals (preview), so the judge router flag weighs first. */
  isRoutable: boolean;
  isGuardrail: boolean;
  text: string;
  questions: readonly InstantEvalQuestion[];
}>;

/** One Instant judge call, asking which route it sends. */
type InstantRouteCall = Pick<JudgeRouteCall, "projectId" | "organizationOf" | "text" | "questions">;

const logger = createLogger("langwatch:evaluation:judging");

/** What an LLM-as-judge evaluator asks the router for; the table picks its slot and mode. */
const LLM_JUDGE_ROUTE: InstantEvalJudgeRouteRequest = { job: "llm_judge" };

export class EvaluationJudgeRouteChoiceService {
  static create(deps: EvaluationJudgeRouteDeps): EvaluationJudgeRouteChoiceService {
    return new EvaluationJudgeRouteChoiceService(deps);
  }

  private constructor(private readonly deps: EvaluationJudgeRouteDeps) {}

  async findRoute({
    resolved,
    isRoutable,
    isGuardrail,
    ...call
  }: JudgeRouteCall): Promise<InstantEvalJudgeRouteRequest | undefined> {
    // Never an own decision model: only LangWatch's hosted model is routed.
    if (resolved.kind !== "langwatch") return undefined;
    // A guardrail has 0.8 s or 5 s to answer: it asks one backend, or keeps what it had.
    const guardrail = isGuardrail ? await this.guardrailRouteOf(call) : undefined;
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
    return this.instantRouteOf(call);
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
    try {
      const routed = await judges.routedSearchCall({
        text,
        questions,
        coverage: "every_call",
        isGuardrail: true,
      });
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
      logger.warn({ error, projectId }, "routed guardrail read failed; unrouted");
      return undefined;
    }
  }

  /** A flag or leaf read that throws leaves the call unrouted, as runs and the door do. */
  private async instantRouteOf({
    projectId,
    organizationOf,
    text,
    questions,
  }: InstantRouteCall): Promise<InstantEvalJudgeRouteRequest | undefined> {
    const { judgeRouting, judges } = this.deps;
    try {
      // The lookup is inside the try: with the flag off a failing one must not fail the judge.
      const organizationId = await organizationOf();
      const target = { projectId, organizationId };
      const isEveryCall = await judgeRouting.isInstantRouted({ ...target, isEveryCall: true });
      const isFlagged = isEveryCall || (await judgeRouting.isInstantRouted(target));
      const routed = await judges.routedSearchCall({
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
}
