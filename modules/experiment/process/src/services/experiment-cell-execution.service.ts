/**
 * Runs one cell whose target is a studio component and grades it. It owns the evaluator dispatch
 * loop the other two executors reuse, where one evaluator failing does not stop the rest. Tokens
 * are priced at the project's canonical rate, since the engine reports counts and has no prices.
 */

import type { Agent as TypedAgent } from "@langwatch/agent-contract";
import type { ExecutionCell, EvaluationV3Event } from "@langwatch/experiment-contract";
import { createLogger } from "@langwatch/observability";
import type { VersionedPrompt } from "@langwatch/prompt-contract";
import { generateOtelTraceId } from "@langwatch/trace-contract";
import {
  type ExecutionState,
  isWorkflowRunnerStarting,
  type StudioServerEvent,
  type StudioWorkflow,
  type WorkflowApi,
  type WorkflowRunPrincipal,
} from "@langwatch/workflow-contract";

import {
  evaluatorErrorResult,
  evaluatorTargetNoInputsResult,
  noInputsResolvedResult,
} from "../eventing/experiment-cell-error-events.process.ts";
import { buildCellWorkflow } from "../eventing/experiment-cell-workflow.process.ts";
import {
  mapNlpEvent,
  mapThrownErrorEvent,
  type ResultMapperConfig,
} from "../eventing/experiment-result-mapping.process.ts";
import { ExperimentRunSandboxKeyService } from "../features/run/services/experiment-run-sandbox-key.service.ts";
import { targetReadsExternalAttachments } from "../rules/experiment-attachment-input.rules.ts";
import { cellFailureLogOf } from "../rules/experiment-cell-evaluator-error.rules.ts";
import type { ExperimentRunCollaborators } from "../rules/experiment-run-input.rules.ts";
import { ExperimentEvaluatorInputService } from "./experiment-evaluator-input.service.ts";
import type { LoadedEvaluators } from "./experiment-execution-data.service.ts";

const sandboxKey = ExperimentRunSandboxKeyService.create();

const logger = createLogger("langwatch:experiment:run-orchestrator");

/** The per-cell loaded data `executeCell` needs beyond the cell itself. */
type LoadedCellData = {
  prompt?: VersionedPrompt;
  agent?: TypedAgent;
  evaluators?: LoadedEvaluators;
  /** The run's agent cache credential, when it minted one. */
  sandboxApiKey?: string;
};

/** What every evaluator of a cell is dispatched against. */
type CellEvaluatorContext = {
  cell: ExecutionCell;
  projectId: string;
  workflow: StudioWorkflow;
  targetOutput: Record<string, unknown>;
  traceId: string;
  targetNodes: Set<string>;
  config: ResultMapperConfig;
  isAborted?: () => Promise<boolean>;
  /** The member who started the run; its calls back into LangWatch act as them. */
  principal?: WorkflowRunPrincipal | undefined;
  /** Nothing billable ran in this job yet: a starting runner sends the cell back to the queue. */
  retriesWhileStarting?: boolean;
};

export class ExperimentCellExecutionService {
  static create({
    ports,
    workflows,
  }: {
    ports: ExperimentRunCollaborators;
    workflows: WorkflowApi;
  }): ExperimentCellExecutionService {
    return new ExperimentCellExecutionService(ports, workflows);
  }

  private constructor(
    private readonly ports: ExperimentRunCollaborators,
    private readonly workflows: WorkflowApi,
  ) {}

  /** Prices an LLM node's token usage at the project's canonical model rate. */
  async findPriceMetrics({
    projectId,
    metrics,
  }: {
    projectId: string;
    metrics: ExecutionState["metrics"] | undefined;
  }): Promise<number | undefined> {
    if (!metrics?.model) return undefined;

    const inputTokens = metrics.prompt_tokens ?? 0;
    const outputTokens = metrics.completion_tokens ?? 0;
    const cacheReadTokens = metrics.cache_read_input_tokens ?? 0;
    const cacheCreationTokens = metrics.cache_creation_input_tokens ?? 0;
    if (inputTokens + outputTokens + cacheReadTokens + cacheCreationTokens === 0) return undefined;

    return this.ports.cost.findTokenPrice({
      projectId,
      model: metrics.model,
      inputTokens,
      outputTokens,
      cacheReadTokens,
      cacheCreationTokens,
    });
  }

  private async *runOneCellEvaluator({
    evaluatorId,
    evaluatorNodeId,
    cell,
    projectId,
    workflow,
    targetOutput,
    traceId,
    targetNodes,
    config,
    isAborted,
    principal,
  }: CellEvaluatorContext & {
    evaluatorId: string;
    evaluatorNodeId: string;
  }): AsyncGenerator<EvaluationV3Event> {
    const evaluatorInputSvc = ExperimentEvaluatorInputService.create({});
    const evaluatorInputs = evaluatorInputSvc.buildEvaluatorInputs({
      cell,
      evaluatorId,
      targetOutput,
    });

    // The dispatch decision. An evaluator whose every input resolved empty is
    // not run: it would score empty against empty and report that as a verdict.
    const evaluator = cell.evaluatorConfigs.find((e) => e.id === evaluatorId);
    if (
      evaluator &&
      evaluatorInputSvc.hasNoResolvedInputs({ cell, evaluator, inputs: evaluatorInputs })
    ) {
      logger.info(
        {
          rowIndex: cell.rowIndex,
          targetId: cell.targetId,
          evaluatorId,
          evaluatorType: evaluator.evaluatorType,
        },
        "Evaluator not dispatched: every input resolved empty",
      );
      yield noInputsResolvedResult({ cell, evaluator, evaluatorId });

      return;
    }

    const evaluatorEvent = {
      type: "execute_component" as const,
      payload: {
        trace_id: traceId,
        workflow: { ...workflow, state: { execution: { status: "idle" as const } } },
        node_id: evaluatorNodeId,
        inputs: evaluatorInputs,
        origin: "evaluation",
      },
    };

    const evaluatorEvents: StudioServerEvent[] = [];
    await this.ports.studio.postStudioEvent({
      projectId,
      event: await this.workflows.enrichStudioEvent({
        event: evaluatorEvent,
        projectId,
        principal,
      }),
      isAborted,
      onEvent: (serverEvent) => {
        evaluatorEvents.push(serverEvent);
      },
    });

    for (const event of evaluatorEvents) {
      const mappedEvent = mapNlpEvent({
        event,
        rowIndex: cell.rowIndex,
        targetNodes,
        config,
        evaluatorInputs,
      });
      if (mappedEvent) {
        yield mappedEvent;
      }
    }
  }

  /**
   * Dispatches a cell's grading evaluators against the target's output,
   * shared by both executors. One evaluator failing does not stop the
   * rest — each reports its own error cell.
   */
  async *runCellEvaluators({
    evaluatorNodeIds,
    ...context
  }: CellEvaluatorContext & {
    evaluatorNodeIds: Record<string, string>;
  }): AsyncGenerator<EvaluationV3Event> {
    const { cell, isAborted } = context;
    let nothingRan = context.retriesWhileStarting === true;

    for (const [evaluatorId, evaluatorNodeId] of Object.entries(evaluatorNodeIds)) {
      if (isAborted && (await isAborted())) {
        logger.debug(
          { cell: cell.rowIndex, evaluatorId },
          "Cell aborted before evaluator execution",
        );

        return;
      }

      try {
        yield* this.runOneCellEvaluator({ ...context, evaluatorId, evaluatorNodeId });
      } catch (evalError) {
        if (nothingRan && isWorkflowRunnerStarting(evalError)) throw evalError;
        logger.warn(cellFailureLogOf({ error: evalError, evaluatorId, cell }), "Evaluator failed");
        yield evaluatorErrorResult({ cell, evaluatorId, error: evalError });
      }
      nothingRan = false;
    }
  }

  /** The dispatch guard for an evaluator COLUMN with nothing mapped. */
  private *refuseUnmappedColumn({
    cell,
    loadedData,
  }: {
    cell: ExecutionCell;
    loadedData: LoadedCellData;
  }): Generator<EvaluationV3Event, boolean> {
    const cellEvaluatorInputs = ExperimentEvaluatorInputService.create({
      loadedEvaluators: loadedData.evaluators,
    });
    if (!cellEvaluatorInputs.evaluatorTargetHasNoResolvedInputs({ cell })) {
      return false;
    }

    const name = cellEvaluatorInputs.evaluatorTargetDisplayName({ target: cell.targetConfig });
    logger.info(
      { rowIndex: cell.rowIndex, targetId: cell.targetId, name },
      "Evaluator column not dispatched: every input resolved empty",
    );
    yield evaluatorTargetNoInputsResult({ cell, name });

    return true;
  }

  /** The precomputed-output branch: skip target execution and reshape the stored value. */
  private precomputedTargetOutput(cell: ExecutionCell): Record<string, unknown> {
    logger.debug(
      { rowIndex: cell.rowIndex, targetId: cell.targetId },
      "Skipping target execution, using pre-computed output",
    );
    if (typeof cell.precomputedTargetOutput === "object" && cell.precomputedTargetOutput !== null) {
      return cell.precomputedTargetOutput as Record<string, unknown>;
    }

    const outputField = cell.targetConfig.outputs?.[0]?.identifier ?? "output";

    return { [outputField]: cell.precomputedTargetOutput };
  }

  /** Dispatches the target node and yields its mapped events, pricing untariffed tokens. */
  private async prepareTargetEvent({
    projectId,
    workflow,
    targetNodeId,
    inputs,
    traceId,
    principal,
    sandboxApiKey,
  }: {
    projectId: string;
    workflow: StudioWorkflow;
    targetNodeId: string;
    inputs: Awaited<ReturnType<ExperimentRunCollaborators["attachments"]["buildDispatchInputs"]>>;
    traceId: string;
    principal?: WorkflowRunPrincipal | undefined;
    sandboxApiKey: LoadedCellData["sandboxApiKey"];
  }) {
    const rawEvent = {
      type: "execute_component" as const,
      payload: {
        trace_id: traceId,
        workflow: { ...workflow, state: { execution: { status: "idle" as const } } },
        node_id: targetNodeId,
        inputs,
        origin: "evaluation",
      },
    };

    // Prepare runtime credentials and datasets, then set the run's own
    // sandbox credential on the workflow so its code nodes authenticate.
    return sandboxKey.withSandboxApiKey(
      await this.workflows.prepareStudioEvent({ event: rawEvent, projectId, principal }),
      sandboxApiKey,
    );
  }

  private async *dispatchTarget({
    cell,
    projectId,
    datasetColumns,
    workflow,
    targetNodeId,
    loadedData,
    targetNodes,
    cellConfig,
    traceId,
    isAborted,
    principal,
  }: {
    cell: ExecutionCell;
    projectId: string;
    datasetColumns: { id: string; name: string; type: string }[];
    workflow: StudioWorkflow;
    targetNodeId: string;
    loadedData: LoadedCellData;
    targetNodes: Set<string>;
    cellConfig: ResultMapperConfig;
    traceId: string;
    isAborted?: () => Promise<boolean>;
    principal?: WorkflowRunPrincipal | undefined;
  }): AsyncGenerator<
    EvaluationV3Event,
    { targetOutput?: Record<string, unknown>; targetFailed: boolean }
  > {
    const inputs = await this.ports.attachments.buildDispatchInputs({
      cell,
      projectId,
      datasetColumns,
      shouldFetchExternal: targetReadsExternalAttachments(cell),
    });
    const enrichedEvent = await this.prepareTargetEvent({
      projectId,
      workflow,
      targetNodeId,
      inputs,
      traceId,
      principal,
      sandboxApiKey: loadedData.sandboxApiKey,
    });

    let targetOutput: Record<string, unknown> | undefined;
    let targetFailed = false;
    const targetEvents: StudioServerEvent[] = [];

    await this.ports.studio.postStudioEvent({
      projectId,
      event: enrichedEvent,
      isAborted,
      onEvent: (serverEvent) => {
        targetEvents.push(serverEvent);
        if (
          serverEvent.type === "component_state_change" &&
          serverEvent.payload.component_id === targetNodeId &&
          serverEvent.payload.execution_state?.status === "success"
        ) {
          targetOutput = serverEvent.payload.execution_state.outputs;
        } else if (
          serverEvent.type === "component_state_change" &&
          serverEvent.payload.component_id === targetNodeId &&
          serverEvent.payload.execution_state?.status === "error"
        ) {
          targetFailed = true;
        }
      },
    });

    for (const event of targetEvents) {
      const mappedEvent = mapNlpEvent({
        event,
        rowIndex: cell.rowIndex,
        targetNodes,
        config: cellConfig,
      });
      if (!mappedEvent) {
        continue;
      }

      // The engine reports token usage but no cost (it has no price table),
      // so price the target's tokens here at the canonical model rate. This
      // keeps the cell's cost consistent with its trace's cost.
      if (
        mappedEvent.type === "target_result" &&
        mappedEvent.cost == null &&
        event.type === "component_state_change"
      ) {
        const cost = await this.findPriceMetrics({
          projectId,
          metrics: event.payload.execution_state?.metrics,
        });
        if (cost != null) {
          mappedEvent.cost = cost;
        }
      }

      yield mappedEvent;
    }

    return { targetOutput, targetFailed };
  }

  /** Executes a single cell and yields events. */
  async *executeCell({
    cell,
    projectId,
    datasetColumns,
    loadedData,
    resultMapperConfig,
    isAborted,
    principal,
  }: {
    cell: ExecutionCell;
    projectId: string;
    datasetColumns: { id: string; name: string; type: string }[];
    loadedData: LoadedCellData;
    resultMapperConfig?: ResultMapperConfig;
    isAborted?: () => Promise<boolean>;
    principal?: WorkflowRunPrincipal | undefined;
  }): AsyncGenerator<EvaluationV3Event> {
    yield { type: "cell_started", rowIndex: cell.rowIndex, targetId: cell.targetId };

    try {
      const refused = yield* this.refuseUnmappedColumn({ cell, loadedData });
      if (refused) {
        return;
      }

      const { workflow, targetNodeId, evaluatorNodeIds } = buildCellWorkflow(
        { projectId, cell, datasetColumns },
        loadedData,
      );

      const targetNodes = new Set([cell.targetId]);
      const cellConfig: ResultMapperConfig = {
        ...resultMapperConfig,
        evaluatorTargetNodeIds:
          cell.targetConfig.type === "evaluator" ? new Set([cell.targetId]) : undefined,
      };
      const traceId = cell.traceId ?? generateOtelTraceId();

      let targetOutput: Record<string, unknown> | undefined;
      let targetFailed = false;
      const targetRanBefore = cell.skipTarget && cell.precomputedTargetOutput !== undefined;

      if (targetRanBefore) {
        targetOutput = this.precomputedTargetOutput(cell);
      } else {
        const result = yield* this.dispatchTarget({
          cell,
          projectId,
          datasetColumns,
          workflow,
          targetNodeId,
          loadedData,
          targetNodes,
          cellConfig,
          traceId,
          isAborted,
          principal,
        });
        targetOutput = result.targetOutput;
        targetFailed = result.targetFailed;
      }

      if (isAborted && (await isAborted())) {
        logger.debug(
          { cell: cell.rowIndex, targetId: cell.targetId },
          "Cell aborted after target execution",
        );

        return;
      }

      if (!targetFailed && targetOutput && Object.keys(evaluatorNodeIds).length > 0) {
        yield* this.runCellEvaluators({
          cell,
          projectId,
          workflow,
          evaluatorNodeIds,
          targetOutput,
          traceId,
          targetNodes,
          config: cellConfig,
          isAborted,
          principal,
          retriesWhileStarting: targetRanBefore,
        });
      }
    } catch (error) {
      // The target refused before it ran, or an evaluator of a cell whose target ran earlier.
      if (isWorkflowRunnerStarting(error)) throw error;
      logger.error(cellFailureLogOf({ error, cell }), "Cell execution failed");
      yield mapThrownErrorEvent({ error, rowIndex: cell.rowIndex, targetId: cell.targetId });
    }
  }
}
