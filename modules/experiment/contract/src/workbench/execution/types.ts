import type { SingleEvaluationResult } from "@langwatch/evaluator-contract";
import type { SerializedHandledError } from "@langwatch/handled-error";
import type { Named } from "@langwatch/module";
import { resolveRequestBound } from "@langwatch/plans";
import type { StudioWorkflow } from "@langwatch/workflow-contract";
import { z } from "zod";

import {
  type DatasetReference,
  type EvaluatorConfig,
  type EvaluatorFieldMapping,
  evaluatorConfigSchema,
  type TargetConfig,
  targetConfigSchema,
  MAX_CONCURRENCY,
  MAX_RUN_REPEAT,
} from "../../experiment-workbench.ts";

/**
 * The outer validation shell is the registry's enterprise ceiling; the
 * execution data load refuses rows above the caller's tier value through the
 * entitlement peer, so the bound holds at every entry.
 */
const EXPERIMENT_INLINE_ROWS_MAX = resolveRequestBound("experimentInlineRowsMax", "ENTERPRISE");

// ============================================================================
// Execution Request Types
// ============================================================================

/**
 * Scope of execution - what subset of the evaluation to run.
 */
export type ExecutionScope =
  | { type: "full" }
  | { type: "rows"; rowIndices: number[] }
  | { type: "target"; targetId: string }
  | {
      type: "target-rows";
      targetIds: string[];
      /** Omitted means every row of the dataset. */
      rowIndices?: number[];
    }
  | { type: "cell"; targetId: string; rowIndex: number }
  | {
      type: "evaluator";
      targetId: string;
      rowIndex: number;
      evaluatorId: string;
      /** Pre-computed target output to use instead of re-running target */
      targetOutput?: unknown;
      /** Existing trace ID to reuse for evaluator execution */
      traceId?: string;
    }
  | {
      type: "evaluator-all-rows";
      targetId: string;
      evaluatorId: string;
      /** Pre-computed target outputs by row index (only rows with outputs) */
      precomputedTargetOutputs: Record<number, unknown>;
      /** Existing trace IDs by row index for reuse */
      traceIds: Record<number, string | undefined>;
    };

// Cell a run carries from the board snapshot. Cells outside execution scope
// are copied at run start; cells inside fill in as they execute. Cost and
// duration are kept for results page header metrics.
export type CarriedOverCell = {
  rowIndex: number;
  targetId: string;
  output?: unknown;
  cost?: number;
  duration?: number;
  traceId?: string;
  /** The engine's raw string for a cell that failed. */
  error?: string;
  domainError?: SerializedHandledError;
  /** Verdicts on this cell, by evaluator id. */
  evaluatorResults: { evaluatorId: string; result: unknown }[];
};

const carriedOverCellSchemaDefinition = z.object({
  rowIndex: z.number(),
  targetId: z.string(),
  output: z.unknown().optional(),
  cost: z.number().optional(),
  duration: z.number().optional(),
  traceId: z.string().optional(),
  error: z.string().optional(),
  domainError: z
    .custom<SerializedHandledError>((value) => typeof value === "object" && value !== null)
    .optional(),
  evaluatorResults: z.array(z.object({ evaluatorId: z.string(), result: z.unknown() })),
});
export interface CarriedOverCellSchema extends Named<typeof carriedOverCellSchemaDefinition> {}
export const carriedOverCellSchema: CarriedOverCellSchema = carriedOverCellSchemaDefinition;

/** What subset of the evaluation a run executes; the request's and a run plan's `scope`. */
const executionScopeSchemaDefinition = z.discriminatedUnion("type", [
  z.object({ type: z.literal("full") }),
  z.object({ type: z.literal("rows"), rowIndices: z.array(z.number()) }),
  z.object({ type: z.literal("target"), targetId: z.string() }),
  // Neither filter may be empty. Omitting `rowIndices` is how a caller
  // asks for every row, so an empty list can only mean no rows, and an
  // empty `targetIds` says the same about the columns. Either one reaches
  // the engine as a run that reports success over zero cells.
  z.object({
    type: z.literal("target-rows"),
    targetIds: z.array(z.string()).min(1),
    rowIndices: z.array(z.number()).min(1).optional(),
  }),
  z.object({
    type: z.literal("cell"),
    targetId: z.string(),
    rowIndex: z.number(),
  }),
  z.object({
    type: z.literal("evaluator"),
    targetId: z.string(),
    rowIndex: z.number(),
    evaluatorId: z.string(),
    targetOutput: z.unknown().optional(),
    traceId: z.string().optional(),
  }),
  z.object({
    type: z.literal("evaluator-all-rows"),
    targetId: z.string(),
    evaluatorId: z.string(),
    precomputedTargetOutputs: z.record(z.coerce.number(), z.unknown()),
    traceIds: z.record(z.coerce.number(), z.string().optional()),
  }),
]);
export interface ExecutionScopeSchema extends Named<typeof executionScopeSchemaDefinition> {}
export const executionScopeSchema: ExecutionScopeSchema = executionScopeSchemaDefinition;

/**
 * Input to start an evaluation execution.
 * The frontend sends the full state to avoid autosave timing issues.
 */
export type ExecutionRequest = {
  projectId: string;
  experimentId?: string;
  experimentSlug?: string;
  name: string;
  dataset: DatasetReference;
  targets: TargetConfig[];
  evaluators: EvaluatorConfig[];
  scope: ExecutionScope;
  /** Concurrency limit for parallel execution (default 10) */
  concurrency?: number;
  /**
   * Pre-existing target outputs the client already has for targets NOT being
   * re-run this dispatch, keyed by `${rowIndex}:${targetId}`. Used by Phase 2
   * pairwise to read prior variantA/variantB outputs without re-executing.
   */
  seedTargetOutputs?: Record<string, { output: unknown; cost?: number; duration?: number }>;
  /**
   * Board cells the run carries rather than produces, so the run holds the
   * whole board and not only the column that was clicked. Sent by the page,
   * because the page's board can be ahead of the last autosave.
   */
  carriedOverCells?: CarriedOverCell[];
  /** Inline row data to evaluate instead of a saved or attached dataset. */
  data?: Record<string, unknown>[];
  /** Saved platform dataset id to load and evaluate. Mutually exclusive with data. */
  dataset_id?: string;
  /** Constant inputs applied to every row, overriding entry fields. */
  parameters?: Record<string, string | number | boolean>;
};

const executionRequestSchemaDefinition = z
  .object({
    projectId: z.string(),
    experimentId: z.string().optional(),
    experimentSlug: z.string().optional(),
    name: z.string(),
    dataset: z.object({
      id: z.string(),
      name: z.string(),
      type: z.enum(["inline", "saved"]),
      inline: z
        .object({
          columns: z.array(z.object({ id: z.string(), name: z.string(), type: z.string() })),
          records: z.record(z.string(), z.array(z.string())),
        })
        .optional(),
      datasetId: z.string().optional(),
      datasetVersion: z.number().int().positive().nullish(),
      columns: z.array(z.object({ id: z.string(), name: z.string(), type: z.string() })),
      savedRecords: z.array(z.object({ id: z.string() }).passthrough()).optional(),
    }),
    // Use shared schemas to avoid duplication and ensure consistency
    targets: z.array(targetConfigSchema),
    evaluators: z.array(evaluatorConfigSchema),
    scope: executionScopeSchema,
    concurrency: z.number().min(1).max(MAX_CONCURRENCY).optional(),
    /** Inline row data to evaluate instead of a saved or attached dataset (row-first). */
    data: z.array(z.record(z.string(), z.unknown())).max(EXPERIMENT_INLINE_ROWS_MAX).optional(),
    /** Saved platform dataset id to load and evaluate. Mutually exclusive with data. */
    dataset_id: z.string().optional(),
    /** Constant inputs applied to every row, overriding entry fields. */
    parameters: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional(),
    // Row subsetting on /execute is expressed through `scope` ({ type: "rows" });
    // a separate row_indices here would be redundant and is intentionally absent.
    // The CI run path (/:slug/run) carries its own row_indices in runInputsBodySchema.
    seedTargetOutputs: z
      .record(
        z.string(),
        z.object({
          output: z.unknown(),
          cost: z.number().optional(),
          duration: z.number().optional(),
        }),
      )
      .optional(),
    carriedOverCells: z.array(carriedOverCellSchema).optional(),
  })
  .refine((req) => !(req.data && req.dataset_id), {
    message: "Pass either inline data or a dataset_id, not both",
    path: ["data"],
  });
export interface ExecutionRequestSchema extends Named<typeof executionRequestSchemaDefinition> {}
export const executionRequestSchema: ExecutionRequestSchema = executionRequestSchemaDefinition;

/** `/api/experiments/abort`'s body: the two fields it has always required. */
const abortExperimentRunRequestSchemaDefinition = z.object({
  projectId: z.string().min(1),
  runId: z.string().min(1),
});
export interface AbortExperimentRunRequestSchema extends Named<
  typeof abortExperimentRunRequestSchemaDefinition
> {}
export const abortExperimentRunRequestSchema: AbortExperimentRunRequestSchema =
  abortExperimentRunRequestSchemaDefinition;

/** `/api/experiments/execute/follow`'s body: the run whose stream the page lost. */
const followExperimentRunRequestSchemaDefinition = z.object({
  projectId: z.string().min(1),
  runId: z.string().min(1),
});
export interface FollowExperimentRunRequestSchema extends Named<
  typeof followExperimentRunRequestSchemaDefinition
> {}
export const followExperimentRunRequestSchema: FollowExperimentRunRequestSchema =
  followExperimentRunRequestSchemaDefinition;

const abortExperimentRunResponseSchemaDefinition = z.object({
  success: z.literal(true),
  runId: z.string(),
  message: z.literal("Abort requested"),
});
export interface AbortExperimentRunResponseSchema extends Named<
  typeof abortExperimentRunResponseSchemaDefinition
> {}
export const abortExperimentRunResponseSchema: AbortExperimentRunResponseSchema =
  abortExperimentRunResponseSchemaDefinition;

/**
 * Optional run inputs accepted as a JSON body by the experiment run API: inline
 * data, a dataset id, override parameters, a row-index subset, and a per-run
 * concurrency. `data` and `dataset_id` are mutually exclusive.
 */
const runInputsBodySchemaDefinition = z
  .object({
    data: z.array(z.record(z.string(), z.unknown())).max(EXPERIMENT_INLINE_ROWS_MAX).optional(),
    dataset_id: z.string().min(1, "dataset_id must not be empty").optional(),
    /** The version of the saved dataset to run; overrides the version the experiment pins. */
    dataset_version: z.number().int().positive().optional(),
    parameters: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional(),
    row_indices: z.array(z.number().int().nonnegative()).optional(),
    /** Cells in flight at once for this run only; never saved to the experiment. */
    concurrency: z.number().int().min(1).max(MAX_CONCURRENCY).optional(),
    /** How many times every dataset row runs against every target in this run. */
    repeat: z.number().int().min(1).max(MAX_RUN_REPEAT).optional(),
  })
  .refine((b) => !(b.data && b.dataset_id), {
    message: "Pass either inline data or a dataset_id, not both",
    path: ["data"],
  })
  .refine((b) => !(b.data && b.dataset_version !== undefined), {
    message: "A dataset_version names a saved dataset's version; it cannot go with inline data",
    path: ["dataset_version"],
  });
export interface RunInputsBodySchema extends Named<typeof runInputsBodySchemaDefinition> {}
export const runInputsBodySchema: RunInputsBodySchema = runInputsBodySchemaDefinition;
export type RunInputsBody = z.infer<typeof runInputsBodySchema>;

// True when a run evaluates the experiment's own saved dataset, at any version.
// Only such runs may write cells back; rows sent in request or different
// dataset make outputs disagree with workbench rows.
export const runsSavedDataset = (runInputs?: RunInputsBody): boolean => {
  if (!runInputs) return true;
  if (runInputs.data !== undefined) return false;
  if (runInputs.dataset_id !== undefined) return false;
  return Object.keys(runInputs.parameters ?? {}).length === 0;
};

// ============================================================================
// SSE Event Types
// ============================================================================

/**
 * Summary returned when execution completes.
 */
export type ExecutionSummary = {
  runId: string;
  totalCells: number;
  completedCells: number;
  failedCells: number;
  duration: number;
  /** Number of CH dispatches that failed (non-zero means CH data may be incomplete) */
  chDispatchFailures?: number;
  timestamps: {
    startedAt: number;
    finishedAt?: number;
    stoppedAt?: number;
  };
};

export type EvaluationV3EvaluatorResult = SingleEvaluationResult & {
  domainError?: SerializedHandledError;
  /** Why it failed, when the place that failed said so; its text is then never matched. */
  reason?: string;
};

// Marker when an error frame has no code (ADR-045). Unhandled failures have
// nothing safe to say; the words live in the client registry instead.
export const UNNAMED_FAILURE = "lw.unnamed_failure";

/**
 * All SSE events emitted during evaluation execution.
 */
export type EvaluationV3Event =
  | { type: "execution_started"; runId: string; total: number }
  | { type: "cell_started"; rowIndex: number; targetId: string }
  | {
      type: "target_result";
      rowIndex: number;
      targetId: string;
      output: unknown;
      cost?: number;
      duration?: number;
      traceId?: string;
      /**
       * Raw engineer-facing message — a legacy fallback the client renders
       * only when there is no `domainError`. Since the node-error code now
       * travels, this is for older engines and un-coded failures.
       */
      error?: string;
      /**
       * The coded failure, mirroring the evaluator side's `domainError`. Built
       * from the engine's `NodeError.Type`; the client renders customer copy
       * from the presentation registry rather than the raw `error` string.
       */
      domainError?: SerializedHandledError;
    }
  | {
      type: "evaluator_result";
      rowIndex: number;
      targetId: string;
      evaluatorId: string;
      // Display name for evaluators that carry one without a DB record (workflow
      // evaluator nodes). DB-backed evaluators resolve their name at storage time.
      evaluatorName?: string;
      result: EvaluationV3EvaluatorResult;
      duration?: number;
      /**
       * The request payload sent to the evaluator (e.g. a Comparison
       * evaluator's ordered `candidates`). Persisted so downstream
       * aggregation can recover which variants were compared on this row.
       */
      inputs?: Record<string, unknown>;
    }
  | { type: "progress"; completed: number; total: number }
  | {
      type: "error";
      // Wire message: the code for a handled failure (#5984), or
      // UNNAMED_FAILURE marker for unhandled. Never the thrown error's message;
      // customer copy comes from the client presentation registry keyed by code.
      message: string;
      /**
       * The coded failure, when we knew what went wrong. The client presents
       * from this via the registry, exactly as it does for `target_result`.
       */
      domainError?: SerializedHandledError;
      /**
       * The trace to hand support, present whether the failure was handled or
       * not — an unhandled one tells the client nothing else, so this id is
       * what ties "it broke" to the log line (same reasoning as `data.traceId`).
       */
      traceId?: string;
      rowIndex?: number;
      targetId?: string;
      evaluatorId?: string;
    }
  | { type: "stopped"; reason: "user" | "error" }
  | { type: "done"; summary: ExecutionSummary };

// ============================================================================
// Workflow Builder Types
// ============================================================================

/**
 * An evaluator as one cell runs it: a value mapping may carry a per-row value
 * the run resolved itself (comparison candidates, costs), not only typed text.
 */
export type CellEvaluatorConfig = Omit<EvaluatorConfig, "mappings"> & {
  mappings: Record<string, Record<string, Record<string, EvaluatorFieldMapping>>>;
};

/**
 * A "cell" is the unit of execution: one row + one target.
 * All evaluators for that target are included in the same workflow.
 */
export type ExecutionCell = {
  rowIndex: number;
  targetId: string;
  targetConfig: TargetConfig;
  evaluatorConfigs: CellEvaluatorConfig[];
  datasetEntry: Record<string, unknown>;
  /** If true, skip target execution and use precomputedTargetOutput instead */
  skipTarget?: boolean;
  /** Pre-computed target output when re-running only evaluator(s) */
  precomputedTargetOutput?: unknown;
  /** Existing trace ID to reuse (for evaluator reruns) */
  traceId?: string;
  /**
   * Candidates for synthetic comparison cells only: baked after Phase 1 target
   * execution in config variant order. Two candidates (pairwise) is not special.
   */
  comparison?: {
    candidates: {
      id: string;
      output: unknown;
      cost?: number;
      duration?: number;
    }[];
  };
};

/**
 * Input for building a mini-workflow for a single cell.
 */
export type WorkflowBuilderInput = {
  projectId: string;
  cell: ExecutionCell;
  datasetColumns: { id: string; name: string; type: string }[];
};

/**
 * Output from the workflow builder.
 */
export type WorkflowBuilderOutput = {
  workflow: StudioWorkflow;
  /** Node ID for the target so we can map results back */
  targetNodeId: string;
  /** Map of evaluator IDs to their node IDs */
  evaluatorNodeIds: Record<string, string>;
};

// ============================================================================
// Execution State Types (internal orchestrator state)
// ============================================================================

export type CellExecutionStatus = "pending" | "running" | "success" | "error";

export type CellExecutionState = {
  rowIndex: number;
  targetId: string;
  status: CellExecutionStatus;
  targetOutput?: unknown;
  targetError?: string;
  targetCost?: number;
  targetDuration?: number;
  targetTraceId?: string;
  evaluatorResults: Record<string, SingleEvaluationResult>;
  startedAt?: number;
  finishedAt?: number;
};

export type ExecutionState = {
  runId: string;
  projectId: string;
  experimentId?: string;
  status: "running" | "stopped" | "completed" | "error";
  cells: Map<string, CellExecutionState>; // key: `${rowIndex}-${targetId}`
  progress: {
    total: number;
    completed: number;
    failed: number;
  };
  timestamps: {
    startedAt: number;
    finishedAt?: number;
    stoppedAt?: number;
  };
  error?: string;
};

// ============================================================================
// Helper Functions
// ============================================================================

/**
 * Generate a unique key for a cell (row + target combination).
 */
export const getCellKey = (rowIndex: number, targetId: string): string => `${rowIndex}-${targetId}`;

/**
 * Parse a cell key back to its components.
 */
export const parseCellKey = (key: string): { rowIndex: number; targetId: string } => {
  const dashIndex = key.indexOf("-");
  return {
    rowIndex: parseInt(key.substring(0, dashIndex), 10),
    targetId: key.substring(dashIndex + 1),
  };
};

/**
 * Create an initial cell execution state.
 */
export const createInitialCellState = (rowIndex: number, targetId: string): CellExecutionState => ({
  rowIndex,
  targetId,
  status: "pending",
  evaluatorResults: {},
});
