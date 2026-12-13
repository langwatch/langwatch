/**
 * Answers one LLM judge on Instant Evals through the judge leaf, before any provider lookup
 * (ADR-174 d1, 7, 9, 16); a refusal is an error result, never thrown. LangWatch's model is routed
 * under ADR-190's flag; a monitor's verdict is recalled and kept (ADR-189); extra asks: ADR-240.
 * @see modules/instant-eval/specs/instant-eval-judge-model.feature
 */
import type { GuardrailCheckDirection } from "@langwatch/evaluation-contract";
import type { EvaluatorApi, SingleEvaluationResult } from "@langwatch/evaluator-contract";
import { instantEvalJudgeModelOf } from "@langwatch/instant-eval-contract";
import {
  instantEvalOwnDecisionModelOf,
  instantEvalUnavailableDecisionModelSkipOf,
  type InstantEvalJudgeApi,
  type InstantEvalJudgeRouteRequest,
  type InstantEvalJudgement,
  type InstantEvalQuestion,
} from "@langwatch/instant-eval-judge-contract";
import type { ModelProviderApi } from "@langwatch/model-provider-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import type { Trace } from "@langwatch/trace-contract";

import {
  decisionExtraQuestionsOf,
  withDecisionAnswers,
} from "../../../rules/evaluation-decision-questions.rules.ts";
import { instantEvalGuardrailSkipOf } from "../../../rules/instant-eval-guardrail-skip.rules.ts";
import { instantEvalJudgeInputsOf } from "../../../rules/instant-eval-judge-dispatch.rules.ts";
import {
  buildInstantEvalJudgeRequest,
  type InstantEvalJudge,
} from "../../../rules/instant-eval-judge-question.rules.ts";
import {
  instantEvalJudgeResult,
  instantEvalRecalledResultOf,
  instantEvalRefusalResultOf,
  instantEvalSkipResultOf,
} from "../../../rules/instant-eval-judge-result.rules.ts";
import type { EvaluationLlmJudgeService } from "./evaluation-llm-judge.service.ts";
import type {
  EvaluationMonitorJudgmentsService,
  EvaluationMonitorRun,
} from "./evaluation-monitor-judgments.service.ts";

type EvaluationJudgingDeps = Readonly<{
  judges: Pick<InstantEvalJudgeApi, "judge">;
  /** The project's Instant Evals column: LangWatch's classifier or its own model (ADR-182). */
  decisionModels: Pick<ModelProviderApi, "resolveDecisionModel">;
  /** The shared augmenter every judge's result runs through, so a leak is never hidden. */
  evaluators: Pick<EvaluatorApi, "augmentResult">;
  /** What the project's organization's flags say about LangWatch's hosted judge. */
  judgeRouting: EvaluationJudgeRouting;
  /** A monitor's kept verdicts, behind `release_instant_eval_results` (ADR-189 section 5). */
  monitorJudgments: Pick<EvaluationMonitorJudgmentsService, "recall" | "keep">;
  /** The project's organization, looked up at most once per judge call for every flag read. */
  projects: Pick<ProjectApi, "findOrganizationId">;
  /** Whether release_online_evaluations_editor is on; absent, no extra question is asked. */
  llmJudge?: Pick<EvaluationLlmJudgeService, "isOn"> | undefined;
}>;

type RecallCall = Parameters<EvaluationJudgingDeps["monitorJudgments"]["recall"]>[0];
type DecisionResolution = Awaited<
  ReturnType<EvaluationJudgingDeps["decisionModels"]["resolveDecisionModel"]>
>;

/** The project and its organization, which every organization-ruled flag is read for. */
type EvaluationFlagTarget = { projectId: string; organizationId: string | undefined };

export type EvaluationJudgeRouting = Readonly<{
  /** The judge router flag (ADR-190 decision 8). */
  isRouted: (input: EvaluationFlagTarget) => Promise<boolean>;
  /** Whether LangWatch switched its hosted model off for the organization, whatever its plan. */
  isHostedOff: (input: EvaluationFlagTarget) => Promise<boolean>;
}>;

/** A judge call's result, and the judgement it read when the classifier answered. */
type JudgedAnswer = { result: SingleEvaluationResult; judgement?: InstantEvalJudgement };

/** What an LLM-as-judge evaluator asks the router for; the table picks its slot and mode. */
const LLM_JUDGE_ROUTE: InstantEvalJudgeRouteRequest = { job: "llm_judge" };

export class EvaluationJudgingService {
  private constructor(private readonly deps: EvaluationJudgingDeps) {}

  static create(deps: EvaluationJudgingDeps): EvaluationJudgingService {
    return new EvaluationJudgingService(deps);
  }

  async answer({
    judge,
    data,
    settings,
    droppedCategories,
    ...call
  }: {
    projectId: string;
    judge: InstantEvalJudge;
    data: Readonly<{ data: Record<string, unknown> }>;
    settings?: Record<string, unknown> | undefined;
    droppedCategories: string[];
    /** The decision model this judge picked; the resolver weighs it, the guards are unchanged. */
    decisionModel?: string | undefined;
    /** The judge picked LangWatch Evals (preview), so the router flag decides if it is routed. */
    isRoutable?: boolean | undefined;
    /** Only a queued monitor command carries one; it becomes the retry key (decision 9). */
    idempotencyKey?: string | undefined;
    guardrailDirection?: GuardrailCheckDirection | undefined;
    signal?: AbortSignal | undefined;
    /** Only a queued monitor's run carries one; with a trace, its verdict is kept (ADR-189). */
    monitor?: EvaluationMonitorRun | undefined;
    trace?: Pick<Trace, "trace_id" | "timestamps"> | undefined;
  }): Promise<SingleEvaluationResult> {
    // One lookup per call, made only when a flag read needs it, never cached across calls.
    let organization: Promise<string | undefined> | undefined;
    const organizationOf = () =>
      (organization ??= this.deps.projects.findOrganizationId(call.projectId));
    const extraQuestions = await this.extraQuestionsOf({ ...call, judge, organizationOf });
    const { result, judgement } = await this.judged({
      ...call,
      judge,
      extraQuestions,
      organizationOf,
      mappedData: data.data,
    });
    const augmented = this.deps.evaluators.augmentResult({
      evaluatorType: judge.evaluatorType,
      mappedData: data.data,
      settings,
      droppedCategories,
      result,
    });
    if (!judgement) return augmented;
    return withDecisionAnswers({
      result: augmented,
      verdictQuestion: judge.settings.prompt,
      extraQuestions,
      judgement,
    });
  }

  /**
   * A monitor's decision engine asks its questions and reasons while the project has
   * release_online_evaluations_editor on; any other run asks the verdict question alone.
   */
  private async extraQuestionsOf({
    projectId,
    judge,
    monitor,
    organizationOf,
  }: {
    projectId: string;
    judge: InstantEvalJudge;
    monitor?: EvaluationMonitorRun | undefined;
    organizationOf: () => Promise<string | undefined>;
  }): Promise<InstantEvalQuestion[]> {
    const extra = decisionExtraQuestionsOf({
      engine: monitor?.engine,
      verdictInstructions: judge.settings.prompt,
    });
    if (extra.length === 0 || !this.deps.llmJudge) return [];
    return (await this.deps.llmJudge.isOn({ projectId, organizationOf })) ? extra : [];
  }

  private async judged({
    projectId,
    judge,
    extraQuestions,
    organizationOf,
    mappedData,
    idempotencyKey,
    guardrailDirection,
    signal,
    decisionModel,
    isRoutable = false,
    monitor,
    trace,
  }: {
    projectId: string;
    judge: InstantEvalJudge;
    extraQuestions: readonly InstantEvalQuestion[];
    organizationOf: () => Promise<string | undefined>;
    mappedData: Record<string, unknown>;
    idempotencyKey?: string | undefined;
    guardrailDirection?: GuardrailCheckDirection | undefined;
    signal?: AbortSignal | undefined;
    decisionModel?: string | undefined;
    isRoutable?: boolean | undefined;
    monitor?: EvaluationMonitorRun | undefined;
    trace?: Pick<Trace, "trace_id" | "timestamps"> | undefined;
  }): Promise<JudgedAnswer> {
    const guardrailSkip = instantEvalGuardrailSkipOf({ direction: guardrailDirection });
    if (guardrailSkip.kind === "skipped") return { result: guardrailSkip.result };

    const inputs = instantEvalJudgeInputsOf(mappedData);
    const request = buildInstantEvalJudgeRequest({ judge, inputs, extraQuestions });
    if (request.kind === "nothing_to_judge") {
      return { result: instantEvalSkipResultOf("nothing_to_judge") };
    }
    if (request.kind === "no_room_for_text") {
      return { result: instantEvalSkipResultOf("classifier_input_too_large") };
    }

    const resolved = await this.deps.decisionModels.resolveDecisionModel({
      projectId,
      ...(decisionModel === undefined ? {} : { model: decisionModel }),
    });
    // A broken own key never falls back to LangWatch's classifier (ADR-182 decision 9).
    if (resolved.kind === "own_unavailable") {
      return {
        result: instantEvalSkipResultOf(instantEvalUnavailableDecisionModelSkipOf(resolved)),
      };
    }
    // An organization LangWatch keeps on its own models never reaches the hosted judge.
    if (
      resolved.kind === "langwatch" &&
      (await this.deps.judgeRouting.isHostedOff({
        projectId,
        organizationId: await organizationOf(),
      }))
    ) {
      return { result: instantEvalSkipResultOf("classifier_not_configured") };
    }
    const { isRouted, recall } = await this.recalled({
      projectId,
      organizationOf,
      monitor,
      traceId: trace?.trace_id,
      occurredAt: trace?.timestamps.started_at,
      question: request.question,
      inputs,
      resolved,
      isRoutable,
    });
    // A kept verdict holds the verdict question's answer only, so extra questions judge afresh.
    if (recall.kind === "recalled" && extraQuestions.length === 0) {
      return { result: instantEvalRecalledResultOf({ judge, verdict: recall.verdict }) };
    }
    const answer = await this.deps.judges.judge({
      projectId,
      text: request.text,
      questions: request.questions,
      ...(idempotencyKey === undefined ? {} : { requestKey: idempotencyKey }),
      ...(signal === undefined ? {} : { signal }),
      ...(resolved.kind === "own"
        ? { decisionModel: instantEvalOwnDecisionModelOf(resolved) }
        : {}),
      ...(isRouted ? { route: LLM_JUDGE_ROUTE } : {}),
    });
    if (answer.outcome === "refused") {
      return { result: instantEvalRefusalResultOf({ code: answer.code, message: answer.message }) };
    }
    if (recall.kind === "missed") {
      await this.deps.monitorJudgments.keep({
        judgment: recall.judgment,
        judgement: answer.judgement,
      });
    }
    const { judgement, priceUsd } = answer;
    return { result: instantEvalJudgeResult({ judge, judgement, priceUsd }), judgement };
  }

  /** Decides routing first, then recalls, so a verdict is recalled only from the judge used. */
  private async recalled({
    resolved,
    isRoutable,
    ...call
  }: Omit<RecallCall, "judgeModel"> & { resolved: DecisionResolution; isRoutable: boolean }) {
    // Only LangWatch Evals (preview) is routed: never LangWatch Instant (preview), never an own
    // decision model.
    const isRouted =
      isRoutable &&
      resolved.kind === "langwatch" &&
      (await this.deps.judgeRouting.isRouted({
        projectId: call.projectId,
        organizationId: await call.organizationOf(),
      }));
    const recall = await this.deps.monitorJudgments.recall({
      ...call,
      judgeModel: instantEvalJudgeModelOf({
        resolution: resolved,
        ...(isRouted ? { route: LLM_JUDGE_ROUTE } : {}),
      }),
    });
    return { isRouted, recall };
  }
}
