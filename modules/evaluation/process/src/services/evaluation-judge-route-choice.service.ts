/**
 * Which route one judge call sends, if any: `llm_judge` under the judge router flag, else `search`
 * for yes or no questions on LangWatch Instant (preview) under the routed Instant flag. The one
 * rule the judge routes by and the online evaluation cost estimate prices by.
 * @see dev/docs/adr/190-instant-evals-routed-judgement-is-priced-from-summed-call-cost.md
 */
import {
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
  /** Read only with the routed Instant flag on. */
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
    if (
      isRoutable &&
      (await this.deps.judgeRouting.isRouted({
        projectId: call.projectId,
        organizationId: await call.organizationOf(),
      }))
    ) {
      return LLM_JUDGE_ROUTE;
    }
    // A guardrail has 0.8 s or 5 s to answer: it keeps the single call (ADR-190 decision 14).
    if (isGuardrail) return undefined;
    return this.instantRouteOf(call);
  }

  /** A flag or leaf read that throws leaves the call unrouted, as runs and the door do. */
  private async instantRouteOf({
    projectId,
    organizationOf,
    text,
    questions,
  }: Pick<JudgeRouteCall, "projectId" | "organizationOf" | "text" | "questions">): Promise<
    InstantEvalJudgeRouteRequest | undefined
  > {
    const { judgeRouting, judges } = this.deps;
    try {
      // The lookup is inside the try: with the flag off a failing one must not fail the judge.
      const organizationId = await organizationOf();
      if (!(await judgeRouting.isInstantRouted({ projectId, organizationId }))) return undefined;
      const routed = await judges.routedSearchCall({ text, questions });
      return routed.outcome === "routed" ? SEARCH_ROUTE : undefined;
    } catch (error) {
      logger.warn({ error, projectId }, "routed Instant read failed; unrouted");
      return undefined;
    }
  }
}
