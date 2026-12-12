import { type Authorization, internalActor } from "@langwatch/authorization";
import type { AuthzApi } from "@langwatch/authz-contract";
import type { DataPrivacyApi } from "@langwatch/data-privacy-contract";
import { mappingsReadEvaluationsSource, mappingStateSchema } from "@langwatch/dataset-contract";
import type { MappingState } from "@langwatch/dataset-contract";
import {
  type EvaluationExecutionResult,
  type EvaluationRunOutcome,
  type ExecuteEvaluationCommand,
  EvaluatorNotFoundError,
  type GuardrailCheckDirection,
  type RunTraceEvaluationInput,
  TraceNotEvaluatableError,
} from "@langwatch/evaluation-contract";
import {
  AVAILABLE_EVALUATORS,
  type EvaluatorApi,
  type EvaluatorEngine,
  type EvaluatorTypes,
  PII_DETECTION_EVALUATOR,
  type SingleEvaluationResult,
  isNativeEvaluatorType,
} from "@langwatch/evaluator-contract";
import type { InstantEvalJudgeApi } from "@langwatch/instant-eval-judge-contract";
import type { ModelProviderApi } from "@langwatch/model-provider-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import type { Protections, Trace, TraceApi } from "@langwatch/trace-contract";

import type { EvaluationRunRepository } from "../../../repositories/evaluation.repository.ts";
import { maxCausalityDepthOfSpans } from "../../../rules/evaluation-causality.rules.ts";
import { executionResultOf } from "../../../rules/evaluation-execution-result.rules.ts";
import { evaluationRenderBudget } from "../../../rules/evaluation-render-budget.rules.ts";
import { hasThreadMappings } from "../../../rules/evaluation-thread-mapping-service.rules.ts";
import { traceEvaluationOf } from "../../../rules/evaluation-trace-evaluations.rules.ts";
import { type EvaluatorInstallEnvironment } from "../../../rules/evaluator-availability-service.rules.ts";
import { instantEvalJudgeOf } from "../../../rules/instant-eval-judge-dispatch.rules.ts";
import { EvaluationDataService } from "../../../services/evaluation-data.service.ts";
import type { EvaluatorModelEnvService } from "../../evaluators/services/evaluator-model-env.service.ts";
import type { LangevalsEvaluatorService } from "../../evaluators/services/langevals-evaluator.service.ts";
import type { WorkflowEvaluationService } from "../../evaluators/services/workflow-evaluation.service.ts";
import { EvaluationCustomEvaluationService } from "./evaluation-custom-evaluation.service.ts";
import type { EvaluationExecutionMetricsService } from "./evaluation-execution-metrics.service.ts";
import {
  EvaluationJudgingService,
  type EvaluationJudgeRouting,
} from "./evaluation-judging.service.ts";
import type { EvaluationLlmJudgeService } from "./evaluation-llm-judge.service.ts";
import type {
  EvaluationMonitorJudgmentsService,
  EvaluationMonitorReference,
  EvaluationMonitorRun,
} from "./evaluation-monitor-judgments.service.ts";
import { EvaluationPiiModelService } from "./evaluation-pii-model.service.ts";
import type { EvaluationSpanDigestService } from "./evaluation-span-digest.service.ts";

// Evaluations need full access to trace data — no user-facing redaction.
/** The three redactions a trace read honours. */
type ReadProtections = Pick<
  Protections,
  "canSeeCosts" | "canSeeCapturedInput" | "canSeeCapturedOutput"
>;

const INTERNAL_PROTECTIONS: ReadProtections = {
  canSeeCosts: true,
  canSeeCapturedInput: true,
  canSeeCapturedOutput: true,
};

/** The internal actor the earlier-evaluations read mints its proof as. */
const EVALUATION_READ_CODE_PATH = "evaluation.execution-read";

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
  judges: Pick<InstantEvalJudgeApi, "judge">;
  /** Checks a PII evaluator's text on the PII redaction model where routed (ADR-213). */
  privacy: Pick<DataPrivacyApi, "evaluatePiiOnModel">;
  /** The project's Instant Evals column: LangWatch's classifier or its own model (ADR-182). */
  decisionModels: Pick<ModelProviderApi, "resolveDecisionModel">;
  /** Whether an organization's Instant Evals judges go through the judge router (ADR-190). */
  judgeRouting: EvaluationJudgeRouting;
  /** A monitor's kept Instant Evals verdicts, behind `release_instant_eval_results` (ADR-189). */
  monitorJudgments: Pick<EvaluationMonitorJudgmentsService, "recall" | "keep">;
  /** The project's organization, looked up at most once per judge call for every flag read. */
  projects: Pick<ProjectApi, "findOrganizationId">;
  /**
   * The install environment the optional evaluators read their opt-out
   * switches from. Stated by the process rather than read here, because a
   * package does not read `process.env`.
   */
  installEnvironment: EvaluatorInstallEnvironment;
  /** Absent on a process that composes no metrics registry. */
  telemetry?: Pick<EvaluationExecutionMetricsService, "record">;
  /** Runs an LLM judge engine in TypeScript where the project has it on (ADR-238). */
  llmJudge?: Pick<EvaluationLlmJudgeService, "isOn" | "judge">;
}

// ---------------------------------------------------------------------------
// Internal types
// ---------------------------------------------------------------------------

/** A queued command, and the monitor it runs for when a monitor queued it (ADR-189 section 5). */
export type EvaluationExecutionCommand = ExecuteEvaluationCommand & {
  monitor?: EvaluationMonitorReference | undefined;
  /** The engine of the evaluator version the monitor resolved (ADR-234). */
  engine?: EvaluatorEngine | null | undefined;
};

/**
 * What the evaluator dispatch is handed, in the engine's own terms.
 */
export type DataForEvaluation =
  | { type: "default"; data: Record<string, unknown> }
  | { type: "custom"; data: Record<string, unknown> };

type TraceEvaluationParams = {
  projectId: string;
  traceId: string;
  evaluatorType: string;
  settings: Record<string, unknown> | string | number | boolean | null;
  mappings: MappingState | null;
  level?: "trace" | "thread";
  workflowId?: string | null;
  /** The evaluator version a code evaluator runs; absent, its latest. */
  evaluatorVersion?: number | null;
  idempotencyKey?: string;
  /** The reader's redactions; a monitor or queued run reads with full access. */
  protections?: ReadProtections;
  monitor?: EvaluationMonitorReference | undefined;
  engine?: EvaluatorEngine | null | undefined;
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
  workflowId?: string | null;
  evaluatorVersion?: number | null;
  parentCausalityDepth?: number;
  idempotencyKey?: string;
  signal?: AbortSignal | undefined;
  guardrailDirection?: GuardrailCheckDirection | undefined;
  monitor?: EvaluationMonitorRun | undefined;
  engine?: EvaluatorEngine | null | undefined;
};

export class EvaluationExecutionService {
  static create(deps: EvaluationExecutionDeps): EvaluationExecutionService {
    return new EvaluationExecutionService(deps);
  }

  private readonly evaluationData: EvaluationDataService;
  private readonly instantEvals: EvaluationJudgingService;
  private readonly customEvaluations: EvaluationCustomEvaluationService;
  private readonly piiModel: EvaluationPiiModelService;

  private constructor(private readonly deps: EvaluationExecutionDeps) {
    this.evaluationData = EvaluationDataService.create(deps);
    this.instantEvals = EvaluationJudgingService.create(deps);
    this.customEvaluations = EvaluationCustomEvaluationService.create(deps);
    this.piiModel = EvaluationPiiModelService.create(deps);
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
    });
    if (scored.kind === "skipped") return { status: "skipped", details: scored.details };

    return {
      ...scored.result,
      evaluation_thread_id: scored.evaluationThreadId,
      inputs: scored.inputs,
    };
  }

  private async scoreTrace(params: TraceEvaluationParams): Promise<ScoredTrace> {
    const {
      projectId,
      traceId,
      evaluatorType,
      settings,
      mappings,
      level,
      workflowId,
      evaluatorVersion,
      idempotencyKey,
      protections = INTERNAL_PROTECTIONS,
      monitor,
      engine,
    } = params;

    const trace = await this.loadTraceForEvaluation({ projectId, traceId, mappings, protections });

    if (trace.error && !trace.input && !trace.output) {
      return { kind: "skipped", details: "Cannot evaluate trace with errors" };
    }

    // 3. Determine evaluation level
    const isThreadLevel = level ? level === "thread" : hasThreadMappings(mappings);

    const evaluationThreadId =
      isThreadLevel && trace.metadata?.thread_id ? trace.metadata.thread_id : undefined;

    // A thread-based evaluation needs a thread_id to group the conversation. A trace without
    // one can never be thread-evaluated, so skip it here — before building thread data (which
    // would throw) and before calling the evaluator. The online pipeline drops this skip
    // silently, so a thread monitor over non-thread traces stays cheap instead of erroring.
    if (isThreadLevel && !trace.metadata?.thread_id) {
      return { kind: "skipped", details: "Trace has no thread_id for thread-based evaluation" };
    }

    const normalizedSettings = settings && typeof settings === "object" ? settings : undefined;

    // 4. Build evaluation data
    const data = await this.evaluationData.buildDataForEvaluation({
      evaluatorType,
      trace,
      mappings,
      isThreadLevel,
      projectId,
      protections,
      renderBudgetTokens: evaluationRenderBudget({ settings: normalizedSettings }),
    });

    // 5. Execute evaluation

    // Compute parent causality depth from the trace's spans; nlpgo
    // increments and stamps the result on every span it emits.
    const parentCausalityDepth = maxCausalityDepthOfSpans(trace.spans);

    const result = await this.runEvaluation({
      projectId,
      evaluatorType,
      data,
      settings: normalizedSettings,
      trace,
      workflowId,
      evaluatorVersion,
      parentCausalityDepth,
      idempotencyKey,
      monitor: monitor === undefined ? undefined : { ...monitor, isThreadLevel },
      engine,
    });

    return { kind: "scored", result, evaluationThreadId, inputs: data.data };
  }

  /**
   * The trace the evaluator sees. Evaluators must see the FULL IO values (not the 64 KB
   * preview), so this opts into blob resolution (#4888), and it attaches the trace's
   * evaluations where a field mapping reads them — `getTracesWithSpans` leaves them empty.
   */
  private async loadTraceForEvaluation({
    projectId,
    traceId,
    mappings,
    protections,
  }: {
    projectId: string;
    traceId: string;
    mappings: MappingState | null;
    protections: ReadProtections;
  }): Promise<Trace> {
    const traces = await this.deps.traces.readTracesWithSpans({
      projectId,
      traceIds: [traceId],
      protections,
    });
    const trace = traces[0];
    if (!trace) {
      throw new TraceNotEvaluatableError(traceId);
    }

    if (mappingsReadEvaluationsSource(mappings)) {
      const evaluations = await this.deps.runs.findTraceEvaluations({
        authorization: await this.ownProof({ projectId }),
        traceIds: [traceId],
      });
      trace.evaluations = evaluations.map((evaluation) => traceEvaluationOf({ evaluation }));
    }

    return trace;
  }

  /** The platform reads the one project as itself: a monitor or queued run holds a tenant only. */
  private ownProof({ projectId }: { projectId: string }): Promise<Authorization> {
    return this.deps.authz.authorizeInternal({
      actor: internalActor(EVALUATION_READ_CODE_PATH),
      projectId,
      permission: "traces:view",
      purpose: { kind: "operator", entry: "EvaluationExecutionService.loadTraceForEvaluation" },
    });
  }

  /**
   * One evaluator over data the caller already holds, with no trace behind it.
   */
  executeForData(params: {
    projectId: string;
    evaluatorType: string;
    data: DataForEvaluation;
    settings?: Record<string, unknown>;
    workflowId?: string | null;
    evaluatorVersion?: number | null;
    idempotencyKey?: string;
    signal?: AbortSignal | undefined;
    guardrailDirection?: GuardrailCheckDirection | undefined;
  }): Promise<SingleEvaluationResult> {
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

  private async runEvaluation(params: RunEvaluationParams): Promise<SingleEvaluationResult> {
    const {
      projectId,
      evaluatorType,
      data,
      settings,
      trace,
      workflowId,
      evaluatorVersion,
      parentCausalityDepth,
      idempotencyKey,
      signal,
    } = params;

    if (data.type === "custom") {
      return this.customEvaluations.run({
        projectId,
        evaluatorType,
        data: data.data,
        trace,
        workflowId,
        evaluatorVersion,
        parentCausalityDepth,
        signal,
      });
    }

    const builtInType = evaluatorType as EvaluatorTypes;
    const evaluator = AVAILABLE_EVALUATORS[builtInType];
    if (!evaluator) {
      throw new EvaluatorNotFoundError(evaluatorType);
    }

    const droppedCategories = trace?.privacy?.droppedCategories ?? [];
    const judged = await this.judgeInTypeScript({ params, droppedCategories });
    if (judged) return judged;

    // Before any provider lookup, so a project with no model provider can judge too.
    const dispatch = instantEvalJudgeOf({ evaluatorType: builtInType, settings });
    if (dispatch.kind === "instant_eval") {
      return this.answerInstantEval({ params, dispatch, droppedCategories });
    }

    // Native evaluators skip the analysis service; both kinds run through the shared
    // augmenter so redaction or drop at ingestion never hides a leak from the result.
    if (isNativeEvaluatorType(builtInType)) {
      const native = { builtInType, data: data.data, settings };
      return this.runNativeEvaluation({ ...native, droppedCategories });
    }

    if (builtInType === PII_DETECTION_EVALUATOR) {
      const check = { projectId, data: data.data, settings, idempotencyKey, signal };
      return this.piiModel.run({ ...check, droppedCategories });
    }

    const evaluatorEnv = await this.deps.modelEnvResolver.resolveForEvaluator({
      evaluatorType: builtInType,
      evaluator,
      projectId,
      settings,
    });

    const result = await this.deps.langevalsClient.evaluate({
      evaluatorType: builtInType,
      data: data.data,
      settings: settings ?? {},
      env: evaluatorEnv.env,
      headers: evaluatorEnv.headers,
      idempotencyKey,
      projectId,
      signal,
    });

    return this.deps.evaluators.augmentResult({
      evaluatorType: builtInType,
      mappedData: data.data,
      settings,
      droppedCategories,
      result,
    });
  }

  /** An LLM judge engine answered here, or null where it runs on langevals (ADR-238). */
  private async judgeInTypeScript({
    params,
    droppedCategories,
  }: {
    params: RunEvaluationParams;
    droppedCategories: string[];
  }): Promise<SingleEvaluationResult | null> {
    const { engine, projectId } = params;
    const judge = this.deps.llmJudge;
    if (!judge || engine?.kind !== "llm_judge" || params.data.type !== "default") return null;
    if (!(await judge.isOn({ projectId }))) return null;
    return judge.judge({
      projectId,
      evaluatorType: params.evaluatorType,
      engine,
      settings: params.settings,
      data: params.data.data,
      droppedCategories,
      signal: params.signal,
    });
  }

  /**
   * Native evaluators skip the analysis service; both they and the remote ones run through the
   * shared augmenter, so redaction or drop at ingestion never hides a leak from the result.
   */
  private async runNativeEvaluation({
    builtInType,
    data,
    settings,
    droppedCategories,
  }: {
    builtInType: EvaluatorTypes;
    data: Record<string, unknown>;
    settings: Record<string, unknown> | undefined;
    droppedCategories: string[];
  }): Promise<SingleEvaluationResult> {
    const nativeStart = performance.now();
    const nativeResult = await this.deps.evaluators.executeNative({
      evaluatorType: builtInType,
      data,
    });
    this.deps.telemetry?.record({
      evaluatorType: builtInType,
      status: nativeResult.status,
      durationMs: performance.now() - nativeStart,
    });

    return this.deps.evaluators.augmentResult({
      evaluatorType: builtInType,
      mappedData: data,
      settings,
      droppedCategories,
      result: nativeResult,
    });
  }
}
