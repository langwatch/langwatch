import type { AuthzApi } from "@langwatch/authz-contract";
import type { DataPrivacyApi } from "@langwatch/data-privacy-contract";
import { mappingStateSchema } from "@langwatch/dataset-contract";
import type { MappingState } from "@langwatch/dataset-contract";
import {
  type EvaluationExecutionResult,
  type EvaluationRunOutcome,
  type ExecuteEvaluationCommand,
  EvaluatorNotFoundError,
  type GuardrailCheckDirection,
  type RunTraceEvaluationInput,
  safeEvaluatorResult,
} from "@langwatch/evaluation-contract";
import {
  AVAILABLE_EVALUATORS,
  type CodeEvaluatorConfig,
  type EvaluatorApi,
  type EvaluatorTypes,
  PII_DETECTION_EVALUATOR,
  type RagasJudge,
  type SingleEvaluationResult,
  isExactCheckType,
  isLlmJudgeEvaluator,
  isNativeEvaluatorType,
} from "@langwatch/evaluator-contract";
import type { OnlineEvaluationSpendReference } from "@langwatch/gateway-contract";
import type { InstantEvalJudgeApi } from "@langwatch/instant-eval-judge-contract";
import type { ModelProviderApi } from "@langwatch/model-provider-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import type { Trace, TraceApi } from "@langwatch/trace-contract";

import type { EvaluationRunRepository } from "../../../repositories/evaluation.repository.ts";
import { maxCausalityDepthOfSpans } from "../../../rules/evaluation-causality.rules.ts";
import {
  executionResultOf,
  skippedForEmptyField,
} from "../../../rules/evaluation-execution-result.rules.ts";
import {
  type JudgeTraceMedia,
  judgeTraceMediaOf,
} from "../../../rules/evaluation-judge-media-scan.rules.ts";
import {
  HIDDEN_CONTENT_SKIP_DETAILS,
  INTERNAL_PROTECTIONS,
  type ReadProtections,
} from "../../../rules/evaluation-read-protections.rules.ts";
import { evaluationRenderBudget } from "../../../rules/evaluation-render-budget.rules.ts";
import { hasThreadMappings } from "../../../rules/evaluation-thread-mapping-service.rules.ts";
import { instantEvalJudgeOf } from "../../../rules/instant-eval-judge-dispatch.rules.ts";
import { EvaluationDataService } from "../../../services/evaluation-data.service.ts";
import type { EvaluationJudgeRouting } from "../../../services/evaluation-judge-route.service.ts";
import type { EvaluatorModelEnvService } from "../../evaluators/services/evaluator-model-env.service.ts";
import type { LangevalsEvaluatorService } from "../../evaluators/services/langevals-evaluator.service.ts";
import type { WorkflowEvaluationService } from "../../evaluators/services/workflow-evaluation.service.ts";
import { EvaluationCustomEvaluationService } from "./evaluation-custom-evaluation.service.ts";
import { EvaluationExactCheckService } from "./evaluation-exact-check.service.ts";
import type { EvaluationExecutionMetricsService } from "./evaluation-execution-metrics.service.ts";
import type { EvaluationJudgeMediaService } from "./evaluation-judge-media.service.ts";
import type { EvaluationPlanReader } from "./evaluation-judge-refusal.service.ts";
import { EvaluationJudgingService } from "./evaluation-judging.service.ts";
import { EvaluationLangevalsRunService } from "./evaluation-langevals-run.service.ts";
import type { EvaluationLlmJudgeService } from "./evaluation-llm-judge.service.ts";
import type { EvaluationModelCascadeService } from "./evaluation-model-cascade.service.ts";
import type {
  EvaluationMonitorJudgmentsService,
  EvaluationMonitorReference,
  EvaluationMonitorRun,
} from "./evaluation-monitor-judgments.service.ts";
import { EvaluationNativeRunService } from "./evaluation-native-run.service.ts";
import { EvaluationPiiModelService } from "./evaluation-pii-model.service.ts";
import { EvaluationReaderAccessService } from "./evaluation-reader-access.service.ts";
import { EvaluationRetiredEvaluatorService } from "./evaluation-retired-evaluator.service.ts";
import type { EvaluationSpanDigestService } from "./evaluation-span-digest.service.ts";
import { EvaluationTraceLoadingService } from "./evaluation-trace-loading.service.ts";

// ---------------------------------------------------------------------------
// Dependency interfaces (colocated — not shared)
// ---------------------------------------------------------------------------

export interface EvaluationExecutionDeps {
  traces: Pick<TraceApi, "readTracesWithSpans" | "readThreadsTraces">;
  /** Where a field mapping's earlier evaluations are read: evaluation's own runs. */
  runs: Pick<EvaluationRunRepository, "findTraceEvaluations">;
  /** Mints the own-only proof the runs read is fenced by (ruling AGG-EVAL-PROOF). */
  authz: Pick<AuthzApi, "authorizeInternal">;
  spanDigest: Pick<EvaluationSpanDigestService, "format" | "formatThread">;
  modelEnvResolver: Pick<EvaluatorModelEnvService, "resolveForEvaluator">;
  langevalsClient: Pick<LangevalsEvaluatorService, "evaluate">;
  evaluators: EvaluatorApi;
  workflowExecutor: Pick<WorkflowEvaluationService, "run">;
  /** Answers a judge whose model is Instant Evals (ADR-174 decision 1). */
  judges: Pick<InstantEvalJudgeApi, "judge" | "routedSearchCall">;
  /** Checks a PII evaluator's text on the PII redaction model where routed (ADR-213). */
  privacy: Pick<DataPrivacyApi, "evaluatePiiOnModel">;
  /** The project's Instant Evals column: LangWatch's classifier or its own model (ADR-182). */
  decisionModels: Pick<ModelProviderApi, "resolveDecisionModel" | "listDecisionModelsForProject">;
  /** The project's normal evaluator model, asked where no decision model can answer. */
  projectModels: Pick<EvaluationModelCascadeService, "findModelToCall">;
  /**
   * The hosted product, where LangWatch Instant answers when the project has no model of its own
   * for Instant Evals.
   */
  isSaas: boolean;
  /** Whether an organization's Instant Evals judges go through the judge router (ADR-190). */
  judgeRouting: EvaluationJudgeRouting;
  /** A monitor's kept Instant Evals verdicts, behind `release_instant_eval_results` (ADR-189). */
  monitorJudgments: Pick<EvaluationMonitorJudgmentsService, "recall" | "keep">;
  /** The project's organization, looked up at most once per judge call for every flag read. */
  projects: Pick<ProjectApi, "findOrganizationId">;
  /** Absent on a process that composes no metrics registry. */
  telemetry?: Pick<EvaluationExecutionMetricsService, "record">;
  /** Runs a monitor's LLM judge engine in TypeScript where the project has it on (ADR-238). */
  llmJudge?: Pick<EvaluationLlmJudgeService, "judgeHere" | "judgeAs" | "isOn">;
  /** The organization's plan, read only when the judge refuses at the $1 limit (ADR-174 d. 19). */
  plans?: EvaluationPlanReader;
  editorFlag?: { isOn(projectId: string): Promise<boolean> };
  /** Reads the images and audio a judge is asked about. */
  media: Pick<EvaluationJudgeMediaService, "read">;
}

// ---------------------------------------------------------------------------
// Internal types
// ---------------------------------------------------------------------------

/** A queued command, and the monitor it runs for when a monitor queued it (ADR-189 section 5). */
export type EvaluationExecutionCommand = ExecuteEvaluationCommand & {
  monitor?: EvaluationMonitorReference | undefined;
  onlineEvaluation?: OnlineEvaluationSpendReference | undefined;
};

/** What the evaluator dispatch is handed, in the engine's own terms. */
export type DataForEvaluation =
  | { type: "default"; data: Record<string, unknown>; placeholders?: Record<string, unknown> }
  | { type: "custom"; data: Record<string, unknown> };

type TraceEvaluationParams = {
  projectId: string;
  traceId: string;
  evaluatorType: string;
  settings: Record<string, unknown> | string | number | boolean | null;
  mappings: MappingState | null;
  level?: "trace" | "thread";
  workflowId?: string | null;
  /** The evaluator a workflow run belongs to. */
  evaluatorId?: string | null;
  /** The evaluator version a code evaluator runs; absent, its latest. */
  evaluatorVersion?: number | null;
  idempotencyKey?: string;
  variables?: Record<string, unknown>;
  upstream?: Record<string, unknown>;
  /** The reader's redactions; a monitor or queued run reads with full access. */
  protections?: ReadProtections;
  monitor?: EvaluationMonitorReference | undefined;
  /** The online evaluation the run is for, which every engine's spend row names (ADR-275). */
  onlineEvaluation?: OnlineEvaluationSpendReference | undefined;
};

/** What one trace gives an evaluator before any call, or the reason it gives nothing. */
export type TraceInputs =
  | { kind: "skipped"; details: string }
  | {
      kind: "built";
      data: DataForEvaluation;
      droppedCategories: string[];
      /** The trace's own system instructions, which the LLM judge reads as context (ADR-249). */
      systemInstructions: string;
      /** The files of the trace's input and output, which its captured text leaves out. */
      traceMedia: JudgeTraceMedia;
    };

/** One trace scored, or the reason it was not, before either caller shapes it. */
type ScoredTrace =
  | { kind: "skipped"; details: string }
  | {
      kind: "scored";
      result: SingleEvaluationResult;
      evaluationThreadId: string | undefined;
      inputs: Record<string, unknown>;
    };

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------

type RunEvaluationParams = {
  projectId: string;
  evaluatorType: string;
  data: DataForEvaluation;
  settings?: Record<string, unknown>;
  trace?: Trace;
  /** What the trace lost at ingestion, for a caller that holds its data and not the trace. */
  droppedCategories?: string[] | undefined;
  /** The trace's own system instructions, for that same caller. */
  systemInstructions?: string | undefined;
  /** The files an LLM judge reads beside the captured text; absent without a trace. */
  traceMedia?: JudgeTraceMedia | undefined;
  workflowId?: string | null;
  evaluatorId?: string | null;
  evaluatorVersion?: number | null;
  /** A draft's code, run in place of a saved version's. */
  unsavedCode?: CodeEvaluatorConfig | undefined;
  parentCausalityDepth?: number;
  idempotencyKey?: string;
  signal?: AbortSignal | undefined;
  /** How long the caller waits for the answer; absent, as long as the engine call can take. */
  answerWithinMs?: number | undefined;
  guardrailDirection?: GuardrailCheckDirection | undefined;
  isGuardrail?: boolean | undefined;
  monitor?: EvaluationMonitorRun | undefined;
  onlineEvaluation?: OnlineEvaluationSpendReference | undefined;
  /** The statement's variables as selected; the LLM judge reads its stable ones here. */
  variables?: Readonly<Record<string, unknown>> | undefined;
};

export class EvaluationExecutionService {
  static create(deps: EvaluationExecutionDeps): EvaluationExecutionService {
    return new EvaluationExecutionService(deps);
  }

  private readonly evaluationData: EvaluationDataService;
  private readonly instantEvals: EvaluationJudgingService;
  private readonly customEvaluations: EvaluationCustomEvaluationService;
  private readonly piiModel: EvaluationPiiModelService;
  private readonly nativeRun: EvaluationNativeRunService;
  private readonly langevalsRun: EvaluationLangevalsRunService;
  private readonly retired: EvaluationRetiredEvaluatorService;
  private readonly exactChecks: EvaluationExactCheckService;
  private readonly traceLoading: EvaluationTraceLoadingService;
  private readonly readerAccess: EvaluationReaderAccessService;

  private constructor(private readonly deps: EvaluationExecutionDeps) {
    this.evaluationData = EvaluationDataService.create(deps);
    this.instantEvals = EvaluationJudgingService.create(deps);
    this.customEvaluations = EvaluationCustomEvaluationService.create(deps);
    this.piiModel = EvaluationPiiModelService.create(deps);
    this.nativeRun = EvaluationNativeRunService.create(deps);
    this.langevalsRun = EvaluationLangevalsRunService.create(deps);
    this.retired = EvaluationRetiredEvaluatorService.create(deps);
    const { langevalsRun } = this;
    this.exactChecks = EvaluationExactCheckService.create({ ...deps, langevalsRun });
    this.traceLoading = EvaluationTraceLoadingService.create(deps);
    this.readerAccess = EvaluationReaderAccessService.create({ traceLoading: this.traceLoading });
  }

  /** The command carries its mappings as JSON; the engine reads them parsed. */
  execute(input: EvaluationExecutionCommand): Promise<EvaluationExecutionResult> {
    return this.executeForTrace({
      ...input,
      mappings: input.mappings === null ? null : mappingStateSchema.parse(input.mappings),
    });
  }

  async executeForTrace(params: TraceEvaluationParams): Promise<EvaluationExecutionResult> {
    const scored = await this.scoreTrace(params);
    if (scored.kind === "skipped") {
      return { status: "skipped", details: scored.details, notEvaluatable: true };
    }

    return executionResultOf(scored);
  }

  /** A re-score a person asked for: the evaluator's own answer, read through their protections. */
  async rescoreTrace({
    input,
    protections,
  }: {
    input: RunTraceEvaluationInput;
    protections: ReadProtections;
  }): Promise<EvaluationRunOutcome> {
    const scored = await this.scoreTrace({
      ...input,
      mappings: input.mappings === null ? null : mappingStateSchema.parse(input.mappings),
      protections,
    }).catch(skippedForEmptyField);
    if (scored.kind === "skipped") {
      return safeEvaluatorResult({ status: "skipped" as const, details: scored.details });
    }

    return {
      ...safeEvaluatorResult(scored.result),
      evaluation_thread_id: scored.evaluationThreadId,
      inputs: scored.inputs,
    };
  }

  /** The data a run on this trace hands its evaluator, with no call made; or why it has none. */
  async readInputs(params: TraceEvaluationParams): Promise<TraceInputs> {
    const built = await this.buildInputs(params).catch(skippedForEmptyField);
    if (built.kind === "skipped") return built;
    const droppedCategories = built.trace.privacy?.droppedCategories ?? [];
    const { data, systemInstructions, traceMedia } = built;
    return { kind: "built", data, droppedCategories, systemInstructions, traceMedia };
  }

  /** The files of a trace's input and output, for a caller that holds the rest of its content. */
  async readTraceMedia(
    params: Readonly<{ projectId: string; traceId: string; protections: ReadProtections }>,
  ): Promise<JudgeTraceMedia> {
    return judgeTraceMediaOf(
      await this.traceLoading.loadTraceForEvaluation({ ...params, mappings: null }),
    );
  }

  private async scoreTrace(params: TraceEvaluationParams): Promise<ScoredTrace> {
    const built = await this.buildInputs(params);
    if (built.kind === "skipped") return built;
    const { trace, data, isThreadLevel, evaluationThreadId, settings, traceMedia } = built;
    const { projectId, evaluatorType, workflowId, evaluatorId, evaluatorVersion } = params;
    const { idempotencyKey, monitor } = params;

    // Compute parent causality depth from the trace's spans; nlpgo
    // increments and stamps the result on every span it emits.
    const parentCausalityDepth = maxCausalityDepthOfSpans(trace.spans);

    const result = await this.runEvaluation({
      projectId,
      evaluatorType,
      data,
      settings,
      trace,
      traceMedia,
      workflowId,
      evaluatorId,
      evaluatorVersion,
      parentCausalityDepth,
      idempotencyKey,
      monitor: monitor === undefined ? undefined : { ...monitor, isThreadLevel },
      onlineEvaluation: params.onlineEvaluation,
      variables: params.variables,
    });

    return { kind: "scored", result, evaluationThreadId, inputs: data.data };
  }

  private async buildInputs(params: TraceEvaluationParams) {
    const {
      projectId,
      traceId,
      evaluatorType,
      settings,
      mappings,
      level,
      protections = INTERNAL_PROTECTIONS,
    } = params;

    const trace = await this.traceLoading.loadTraceForEvaluation({
      projectId,
      traceId,
      mappings,
      protections,
    });

    if (trace.error && !trace.input && !trace.output) {
      return { kind: "skipped" as const, details: "Cannot evaluate trace with errors" };
    }

    const isThreadLevel = level ? level === "thread" : hasThreadMappings(mappings);

    const evaluationThreadId =
      isThreadLevel && trace.metadata?.thread_id ? trace.metadata.thread_id : undefined;

    // A thread-based evaluation needs a thread_id to group the conversation. A trace without
    // one can never be thread-evaluated, so skip it here — before building thread data (which
    // would throw) and before calling the evaluator. The online pipeline drops this skip
    // silently, so a thread monitor over non-thread traces stays cheap instead of erroring.
    if (isThreadLevel && !trace.metadata?.thread_id) {
      const details = "Trace has no thread_id for thread-based evaluation";
      return { kind: "skipped" as const, details };
    }

    const normalizedSettings = settings && typeof settings === "object" ? settings : undefined;

    const read = await this.readerAccess.readInputs({
      trace,
      projectId,
      protections,
      build: (reading) =>
        this.evaluationData.buildDataForEvaluation({
          ...reading,
          evaluatorType,
          mappings,
          variables: params.variables,
          upstream: params.upstream,
          isThreadLevel,
          projectId,
          renderBudgetTokens: evaluationRenderBudget({ settings: normalizedSettings }),
        }),
    });
    if (read.kind === "hidden") {
      return { kind: "skipped" as const, details: HIDDEN_CONTENT_SKIP_DETAILS };
    }

    return {
      kind: "built" as const,
      trace,
      data: read.data,
      systemInstructions: read.systemInstructions,
      isThreadLevel,
      evaluationThreadId,
      settings: normalizedSettings,
      // Only an LLM judge reads files, and a conversation's transcript is not one trace's text.
      traceMedia:
        isThreadLevel || !isLlmJudgeEvaluator(evaluatorType) ? {} : judgeTraceMediaOf(trace),
    };
  }

  /** One evaluator over data the caller holds, no trace behind it; a draft names its monitor. */
  executeForData(
    params: Omit<RunEvaluationParams, "trace" | "parentCausalityDepth" | "variables">,
  ): Promise<SingleEvaluationResult> {
    return this.runEvaluation(params);
  }

  // ---------------------------------------------------------------------------
  // Evaluation execution (built-in vs custom/workflow)
  // ---------------------------------------------------------------------------

  private answerInstantEval({
    params,
    dispatch,
    droppedCategories,
  }: {
    params: RunEvaluationParams;
    dispatch: Extract<ReturnType<typeof instantEvalJudgeOf>, { kind: "instant_eval" }>;
    droppedCategories: string[];
  }): Promise<SingleEvaluationResult> {
    return this.instantEvals.answer({
      ...params,
      judge: dispatch.judge,
      ...(dispatch.decisionModel === undefined ? {} : { decisionModel: dispatch.decisionModel }),
      ...(dispatch.isRoutable ? { isRoutable: true } : {}),
      droppedCategories,
    });
  }

  /**
   * A RAGAS check and a retired evaluator's id each run the judge they mean (ADR-286); any other
   * evaluator runs as it is.
   */
  private async runEvaluation(params: RunEvaluationParams): Promise<SingleEvaluationResult> {
    const [modelJudge] = this.retired.modelJudgesOf(params);
    if (modelJudge) return this.runModelJudge({ params, judge: modelJudge });
    return this.runRetired(params);
  }

  private runModelJudge({
    params,
    judge,
  }: {
    params: RunEvaluationParams;
    judge: RagasJudge;
  }): Promise<SingleEvaluationResult> {
    const { projectId, evaluatorType, monitor, signal, onlineEvaluation } = params;
    if (!this.deps.llmJudge) throw new Error("This process runs no LLM judge");
    return this.deps.llmJudge.judgeAs({
      projectId,
      evaluatorType,
      judge,
      data: params.data.data,
      monitor,
      signal,
      onlineEvaluation,
      droppedCategories: params.droppedCategories ?? params.trace?.privacy?.droppedCategories ?? [],
    });
  }

  private async runRetired(params: RunEvaluationParams): Promise<SingleEvaluationResult> {
    const [judge] = await this.retired.retiredJudgesOf({
      projectId: params.projectId,
      evaluatorType: params.evaluatorType,
      settings: params.settings,
    });
    if (!judge) return this.runEvaluator(params);
    const { evaluatorType, settings, engine } = judge;
    const monitor = params.monitor && { ...params.monitor, engine };
    const reading = this.retired.readingOf({ judge, data: params.data.data });
    if (reading.kind === "unasked") return reading.result;
    // Its question names all it reads, so the agent's own instructions are not sent beside it.
    const context = { systemInstructions: "", variables: undefined };
    const data = { ...params.data, data: reading.data };
    const asked = { ...params, ...context, evaluatorType, settings, monitor, data };
    const result = await this.runEvaluator(asked);
    return this.retired.resultOf({ judge, result });
  }

  private async runEvaluator(params: RunEvaluationParams): Promise<SingleEvaluationResult> {
    const { projectId, evaluatorType, data, settings, trace, idempotencyKey, signal } = params;

    if (data.type === "custom") {
      return this.customEvaluations.run({ ...params, data: data.data });
    }

    const builtInType = evaluatorType as EvaluatorTypes;
    const evaluator = AVAILABLE_EVALUATORS[builtInType];
    if (!evaluator) {
      throw new EvaluatorNotFoundError(evaluatorType);
    }

    const droppedCategories = params.droppedCategories ?? trace?.privacy?.droppedCategories ?? [];
    const here = await this.deps.llmJudge?.judgeHere({ ...params, droppedCategories });
    if (here?.kind === "judged") return here.result;

    // Before any provider lookup, so a project with no model provider can judge too.
    const dispatch = instantEvalJudgeOf({ evaluatorType: builtInType, settings });
    if (dispatch.kind === "instant_eval") {
      return this.answerInstantEval({ params, dispatch, droppedCategories });
    }

    const check = { data: data.data, settings, droppedCategories };
    if (isNativeEvaluatorType(builtInType)) {
      return this.nativeRun.run({ ...check, builtInType });
    }

    const { onlineEvaluation, isGuardrail, guardrailDirection } = params;
    const run = { ...check, projectId, idempotencyKey, signal, onlineEvaluation };
    const guardrail = isGuardrail === true || guardrailDirection !== undefined;
    if (builtInType === PII_DETECTION_EVALUATOR) return this.piiModel.run({ ...run, guardrail });
    if (isExactCheckType(builtInType)) {
      const isQueued = params.monitor?.queued;
      const exactCheck = { ...run, evaluatorType: builtInType, evaluator, isQueued };
      return this.exactChecks.run({ ...exactCheck, isGuardrail: guardrail, guardrailDirection });
    }
    return this.langevalsRun.run({ ...run, evaluatorType: builtInType, evaluator });
  }
}
