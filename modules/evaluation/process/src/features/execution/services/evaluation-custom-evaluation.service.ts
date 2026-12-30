import type {
  CodeEvaluatorConfig,
  EvaluatorApi,
  SingleEvaluationResult,
} from "@langwatch/evaluator-contract";
import { getCodeEvaluatorId, isCodeEvaluatorCheckType } from "@langwatch/evaluator-contract";
import type { OnlineEvaluationSpendReference } from "@langwatch/gateway-contract";
import { EvaluatorConfigError } from "@langwatch/model-provider-contract";
import type { Trace } from "@langwatch/trace-contract";

import { extractParentTraceForNlpgo } from "../../../rules/evaluation-causality.rules.ts";
import { throwIfCodeEngineBusy } from "../../../rules/evaluation-code-engine-busy.rules.ts";
import type { WorkflowEvaluationService } from "../../evaluators/services/workflow-evaluation.service.ts";
import type { EvaluationEditorFlagService } from "./evaluation-editor-flag.service.ts";
import type { EvaluationMonitorReference } from "./evaluation-monitor-judgments.service.ts";

/** How long an online evaluation's code may run before the sandbox stops it (ADR-242). */
export const CODE_ENGINE_TIMEOUT_MS = 30_000;

type EvaluationCustomEvaluationDeps = Readonly<{
  evaluators: Pick<EvaluatorApi, "executeCode" | "resolveWorkflowVersion">;
  workflowExecutor: Pick<WorkflowEvaluationService, "run">;
  /** Reads release_online_evaluations_editor, which turns on the code engine's checks. */
  editorFlag?: Pick<EvaluationEditorFlagService, "isOn"> | undefined;
}>;

type CustomEvaluationParams = {
  projectId: string;
  evaluatorType: string;
  data: Record<string, unknown>;
  trace?: Trace;
  workflowId?: string | null;
  /** The evaluator a workflow run belongs to; its version names the workflow version. */
  evaluatorId?: string | null;
  /** The evaluator version a code or workflow evaluator runs; absent, its latest. */
  evaluatorVersion?: number | null;
  /** A draft's code, run in place of a saved version's. */
  unsavedCode?: CodeEvaluatorConfig | undefined;
  parentCausalityDepth?: number;
  signal?: AbortSignal | undefined;
  /** How long the caller waits for the answer; absent, as long as the engine call can take. */
  answerWithinMs?: number | undefined;
  /** The monitor an online run is for; its inline code engine runs with the engine's checks. */
  monitor?: EvaluationMonitorReference | undefined;
  /** The online evaluation the run's spend rows name (ADR-275). */
  onlineEvaluation?: OnlineEvaluationSpendReference | undefined;
};

/** A custom evaluator: a code evaluator answers in-process; anything else is a workflow run. */
export class EvaluationCustomEvaluationService {
  static create(deps: EvaluationCustomEvaluationDeps): EvaluationCustomEvaluationService {
    return new EvaluationCustomEvaluationService(deps);
  }

  private constructor(private readonly deps: EvaluationCustomEvaluationDeps) {}

  async run(params: CustomEvaluationParams): Promise<SingleEvaluationResult> {
    const {
      projectId,
      evaluatorType,
      data,
      trace,
      parentCausalityDepth,
      evaluatorVersion,
      unsavedCode,
      signal,
      answerWithinMs,
      monitor,
    } = params;
    if (isCodeEvaluatorCheckType(evaluatorType)) {
      const engineRun = await this.engineRunOf({ projectId, monitor });
      const result = await this.deps.evaluators.executeCode({
        ...(engineRun ? { engineRun } : {}),
        projectId,
        evaluatorId: getCodeEvaluatorId(evaluatorType),
        ...(typeof evaluatorVersion === "number" ? { version: evaluatorVersion } : {}),
        ...(unsavedCode === undefined ? {} : { unsaved: unsavedCode }),
        data,
        traceId: trace?.trace_id,
        parentCausalityDepth,
        parentTrace: extractParentTraceForNlpgo(trace),
        ...(signal === undefined ? {} : { signal }),
        ...(answerWithinMs === undefined ? {} : { answerWithinMs }),
        ...(monitor?.queued ? { waitForPendingGrant: false } : {}),
      });
      // A busy sandbox is a wait, not a verdict, where the queue tries the run again.
      if (monitor?.queued) throwIfCodeEngineBusy({ result, evaluatorType });
      return result;
    }

    return this.runWorkflow(params);
  }

  /**
   * The code engine's checks for an online run whose version stores the inline code engine,
   * while the project has the editor flag on. A version saved before engines were stored, a
   * guardrail, the evaluate API, workflow code or the flag off: none, as lenient as before.
   */
  private async engineRunOf({
    projectId,
    monitor,
  }: {
    projectId: string;
    monitor: EvaluationMonitorReference | undefined;
  }): Promise<{ timeoutMs: number } | undefined> {
    const engine = monitor?.engine;
    if (!monitor || monitor.isGuardrail || engine?.kind !== "code") return undefined;
    if (monitor.isEngineDerived || engine.source !== "inline" || !this.deps.editorFlag)
      return undefined;
    if (!(await this.deps.editorFlag.isOn(projectId))) return undefined;
    return { timeoutMs: CODE_ENGINE_TIMEOUT_MS };
  }

  private async runWorkflow({
    projectId,
    evaluatorType,
    data,
    trace,
    workflowId,
    evaluatorId,
    evaluatorVersion,
    parentCausalityDepth,
    signal,
    answerWithinMs,
    monitor,
    onlineEvaluation,
  }: CustomEvaluationParams): Promise<SingleEvaluationResult> {
    const resolvedWorkflowId = workflowId ?? evaluatorType.split("/")[1];

    if (!resolvedWorkflowId) {
      throw new EvaluatorConfigError("Workflow ID is required");
    }

    const requestBody: Record<string, unknown> = {
      trace_id: trace?.trace_id,
      do_not_trace: true,
      ...data,
    };

    // W3C trace context: link the eval workflow's spans to the parent
    // trace's root span so Studio's waterfall renders them as a child
    // sub-tree (not a separate orphan trace, which is the 2026-05-14
    // bug rchaves caught in prod).
    const parentTrace = extractParentTraceForNlpgo(trace);
    // The workflow version the evaluator recorded, so a later publish does not change the run.
    const pinned = await this.deps.evaluators.resolveWorkflowVersion({
      projectId,
      workflowId: resolvedWorkflowId,
      ...(evaluatorId ? { evaluatorId } : {}),
      ...(typeof evaluatorVersion === "number" ? { version: evaluatorVersion } : {}),
    });

    const response = await this.deps.workflowExecutor.run({
      workflowId: resolvedWorkflowId,
      ...(pinned.kind === "pinned" ? { versionId: pinned.workflowVersionId } : {}),
      projectId,
      inputs: requestBody as Record<string, string>,
      causalityDepth: parentCausalityDepth,
      ...(parentTrace === undefined ? {} : { parentTrace }),
      ...(signal === undefined ? {} : { signal }),
      ...(answerWithinMs === undefined ? {} : { answerWithinMs }),
      // A queued run's own retry waits out a pending run key, never a wait inside the run too.
      ...(monitor?.queued ? { waitForPendingGrant: false } : {}),
      ...(onlineEvaluation ? { onlineEvaluation } : {}),
    });

    if (monitor?.queued) throwIfCodeEngineBusy({ result: response.result, evaluatorType });
    if (response.status !== "success") {
      return { ...response.result, status: "error" } as SingleEvaluationResult;
    }

    return { ...response.result, status: "processed" };
  }
}
