import type { DatasetColumnType } from "@langwatch/dataset-contract";
import type { EvaluatorTypes } from "@langwatch/evaluator-contract";
import type { SerializedHandledError } from "@langwatch/handled-error";
import type { Named } from "@langwatch/module";
import {
  fieldSchema,
  HTTP_METHODS,
  localPromptConfigSchema,
  type Field,
  type LocalPromptConfig,
} from "@langwatch/workflow-contract";
import { z } from "zod";

export type CellPosition = { row: number; columnId: string };
export type RowHeightMode = "compact" | "fit";
export type AutosaveState = "idle" | "saving" | "saved" | "error";

// ============================================================================
// Zod Schemas (source of truth - types are inferred from these)
// ============================================================================

/**
 * Zod schema for field mapping validation.
 * Discriminated union: source mapping OR value mapping.
 */
const sourceFieldMappingSchema = z.object({
  type: z.literal("source"),
  source: z.enum(["dataset", "target"]),
  sourceId: z.string(),
  sourceField: z.string(),
});

const fieldMappingSchemaDefinition = z.discriminatedUnion("type", [
  sourceFieldMappingSchema,
  z.object({
    type: z.literal("value"),
    value: z.string(),
  }),
]);
export interface FieldMappingSchema extends Named<typeof fieldMappingSchemaDefinition> {}
export const fieldMappingSchema: FieldMappingSchema = fieldMappingSchemaDefinition;
export type FieldMapping = z.infer<typeof fieldMappingSchema>;

/**
 * An evaluator input's mapping as a run carries it: an author's typed text, or
 * a per-row value the run resolved itself (comparison candidates, costs).
 */
const evaluatorFieldMappingSchemaDefinition = z.discriminatedUnion("type", [
  sourceFieldMappingSchema,
  z.object({
    type: z.literal("value"),
    value: z.unknown(),
  }),
]);
export interface EvaluatorFieldMappingSchema extends Named<
  typeof evaluatorFieldMappingSchemaDefinition
> {}
export const evaluatorFieldMappingSchema: EvaluatorFieldMappingSchema =
  evaluatorFieldMappingSchemaDefinition;
export type EvaluatorFieldMapping = z.infer<typeof evaluatorFieldMappingSchema>;

/**
 * Zod schema for dataset column validation.
 * Runtime validation is permissive (string), TypeScript type is strict.
 */
const datasetColumnSchemaDefinition = z.object({
  id: z.string(),
  name: z.string(),
  type: z.string(), // Allow any string at runtime since DatasetColumnType has many values
});
export interface DatasetColumnSchema extends Named<typeof datasetColumnSchemaDefinition> {}
export const datasetColumnSchema: DatasetColumnSchema = datasetColumnSchemaDefinition;
// TypeScript type uses the strict DatasetColumnType
export type DatasetColumn = {
  id: string;
  name: string;
  type: DatasetColumnType;
};

/**
 * Zod schema for inline dataset validation.
 */
const inlineDatasetSchemaDefinition = z.object({
  columns: z.array(datasetColumnSchema),
  records: z.record(z.string(), z.array(z.string())),
});
export interface InlineDatasetSchema extends Named<typeof inlineDatasetSchemaDefinition> {}
export const inlineDatasetSchema: InlineDatasetSchema = inlineDatasetSchemaDefinition;
export type InlineDataset = {
  columns: DatasetColumn[];
  records: Record<string, string[]>;
};

/**
 * Zod schema for saved record validation.
 */
const savedRecordSchemaDefinition = z
  .object({
    id: z.string(),
  })
  .passthrough();
export interface SavedRecordSchema extends Named<typeof savedRecordSchemaDefinition> {}
export const savedRecordSchema: SavedRecordSchema = savedRecordSchemaDefinition;
export type SavedRecord = { id: string } & Record<string, unknown>;

/**
 * Zod schema for dataset reference validation.
 */
const datasetReferenceSchemaDefinition = z.object({
  id: z.string(),
  name: z.string(),
  type: z.enum(["inline", "saved"]),
  inline: inlineDatasetSchema.optional(),
  datasetId: z.string().optional(),
  /** The saved dataset's version a run reads; absent or null runs the latest content. */
  datasetVersion: z.number().int().positive().nullish(),
  columns: z.array(datasetColumnSchema),
  savedRecords: z.array(savedRecordSchema).optional(),
  savedRecordsCut: z
    .object({
      loadedRows: z.number().int().nonnegative(),
      totalRows: z.number().int().nonnegative(),
    })
    .optional(),
});
export interface DatasetReferenceSchema extends Named<typeof datasetReferenceSchemaDefinition> {}
export const datasetReferenceSchema: DatasetReferenceSchema = datasetReferenceSchemaDefinition;

/** Set when the page loaded fewer rows of a saved dataset than it holds. */
export type SavedRecordsCut = { loadedRows: number; totalRows: number };

export type DatasetReference = {
  id: string;
  name: string;
  type: "inline" | "saved";
  inline?: InlineDataset;
  datasetId?: string;
  /** The saved dataset's version a run reads; absent or null runs the latest content. */
  datasetVersion?: number | null;
  columns: DatasetColumn[];
  savedRecords?: SavedRecord[];
  savedRecordsCut?: SavedRecordsCut;
};

export { localPromptConfigSchema };
export type { LocalPromptConfig };

/**
 * Zod schema for local evaluator config validation.
 * Stores unsaved evaluator changes (name, settings) locally until the user clicks "Save".
 * Mirrors the localPromptConfig pattern for prompts.
 */
const localEvaluatorConfigSchemaDefinition = z.object({
  name: z.string(),
  settings: z.record(z.string(), z.unknown()).optional(),
});
export interface LocalEvaluatorConfigSchema extends Named<
  typeof localEvaluatorConfigSchemaDefinition
> {}
export const localEvaluatorConfigSchema: LocalEvaluatorConfigSchema =
  localEvaluatorConfigSchemaDefinition;
export type LocalEvaluatorConfig = z.infer<typeof localEvaluatorConfigSchema>;

// Settings are fetched at execution time from DB, not from workbench state.
// Mappings are per-dataset and per-target to allow different column names.
const pairwiseEvaluatorConfigSchemaDefinition = z.object({
  variantA: z.string(),
  variantB: z.string(),
  /**
   * Optional output-field path for variant A: when the variant emits a
   * structured object, the judge shouldn't see the full blob. Empty/omitted
   * means "use the whole output" — orchestrator paths predating this field.
   */
  variantAOutputPath: z.array(z.string()).optional(),
  variantBOutputPath: z.array(z.string()).optional(),
  hasGoldenAnswer: z.boolean().default(true),
  goldenField: z.string(),
  includeMetrics: z.array(z.enum(["cost", "duration"])).default([]),
});
export interface PairwiseEvaluatorConfigSchema extends Named<
  typeof pairwiseEvaluatorConfigSchemaDefinition
> {}
export const pairwiseEvaluatorConfigSchema: PairwiseEvaluatorConfigSchema =
  pairwiseEvaluatorConfigSchemaDefinition;
export type PairwiseEvaluatorConfig = z.infer<typeof pairwiseEvaluatorConfigSchema>;

// Single source of truth for whether goldenField is needed, checked by UI,
// validation, and server cell-generation — they must never drift.
export function isGoldenFieldSatisfied(config: {
  goldenField?: string;
  hasGoldenAnswer?: boolean;
}): boolean {
  return !!config.goldenField || config.hasGoldenAnswer === false;
}

// Single shape for column-vs-column comparison. The wire name is
// `select_best_compare` so no call site hard-codes it; legacy pairwise rows
// are still runnable but never created by the workbench.
export const COMPARISON_EVALUATOR_TYPE = "langevals/select_best_compare";

/** @deprecated Legacy two-slot judge. Read for back-compat; never written. */
export const LEGACY_PAIRWISE_EVALUATOR_TYPE = "langevals/pairwise_compare";

/**
 * The only evaluator types allowed to carry a standalone comparison column.
 * Saved legacy rows use the two-slot judge and are repaired to the current
 * judge on read, so both values remain valid while that history exists.
 */
export const isComparisonEvaluatorType = (evaluatorType: string | undefined): boolean =>
  evaluatorType === COMPARISON_EVALUATOR_TYPE || evaluatorType === LEGACY_PAIRWISE_EVALUATOR_TYPE;

export const COMPARISON_COLUMN_REFUSAL =
  `Only the Comparison judge (${COMPARISON_EVALUATOR_TYPE}) can be a standalone comparison column. ` +
  `Omit "comparison" and this evaluator attaches to every target column as a score.`;

const comparisonEvaluatorConfigSchemaDefinition = z.object({
  variants: z.array(z.string()).default([]),
  variantOutputPaths: z.record(z.string(), z.array(z.string())).optional(),
  hasGoldenAnswer: z.boolean().default(false),
  goldenField: z.string().optional(),
  inputField: z.string().optional(),
  includeMetrics: z.array(z.enum(["cost", "duration"])).default([]),
  randomizeOrder: z.boolean().default(true),
});
export interface ComparisonEvaluatorConfigSchema extends Named<
  typeof comparisonEvaluatorConfigSchemaDefinition
> {}
export const comparisonEvaluatorConfigSchema: ComparisonEvaluatorConfigSchema =
  comparisonEvaluatorConfigSchemaDefinition;
export type ComparisonEvaluatorConfig = z.infer<typeof comparisonEvaluatorConfigSchema>;

// Renders as a dedicated verdict column, not a chip on each target, so it
// must be filtered when building the per-target chip list to avoid duplication.
export const isComparisonEvaluator = (e: { pairwise?: unknown; comparison?: unknown }): boolean =>
  !!e.comparison || !!e.pairwise;

const evaluatorConfigSchemaDefinition = z.object({
  id: z.string(),
  evaluatorType: z.string(),
  /** @deprecated Settings are fetched from DB at execution time, not from workbench state */
  settings: z.record(z.string(), z.unknown()).optional(),
  inputs: z.array(fieldSchema),
  // Per-dataset, per-target mappings: datasetId -> targetId -> inputFieldName -> FieldMapping
  mappings: z.record(z.string(), z.record(z.string(), z.record(z.string(), fieldMappingSchema))),
  /** Reference to the database evaluator - settings are fetched from here */
  dbEvaluatorId: z.string().optional(),
  /** Local unsaved evaluator settings that override DB values during execution */
  localEvaluatorConfig: localEvaluatorConfigSchema.optional(),
  /**
   * @deprecated Read-only legacy shape. Saved experiments from before the
   * pairwise/N-way merge carry this; `toComparisonConfig` folds it into
   * `comparison` on load. Never written.
   */
  pairwise: pairwiseEvaluatorConfigSchema.optional(),
  /** Set only for comparison evaluators — the one column-vs-column judge. */
  comparison: comparisonEvaluatorConfigSchema.optional(),
});
export interface EvaluatorConfigSchema extends Named<typeof evaluatorConfigSchemaDefinition> {}
export const evaluatorConfigSchema: EvaluatorConfigSchema = evaluatorConfigSchemaDefinition;
export type EvaluatorConfig = Omit<
  z.infer<typeof evaluatorConfigSchema>,
  "evaluatorType" | "inputs"
> & {
  evaluatorType: EvaluatorTypes | `custom/${string}`;
  inputs: Field[];
};

/**
 * Agent types for targets (matches database agent types): which DSL node
 * the row becomes, or, for a connected agent, that the row is one turn
 * through the relay rather than a node at all.
 */
export const agentTypeEnum = z.enum(["code", "signature", "workflow", "http", "connected"]);
export type AgentTypeEnum = z.infer<typeof agentTypeEnum>;

/**
 * HTTP config schema for HTTP agent targets: what the row shows. The saved
 * agent owns its credentials, read by agent id when the row runs.
 */
const httpConfigSchemaDefinition = z.object({
  url: z.string(),
  method: z.enum(HTTP_METHODS).default("POST"),
  bodyTemplate: z.string().optional(),
  outputPath: z.string().optional(),
  timeoutMs: z.number().positive().optional(),
});
export interface HttpConfigSchema extends Named<typeof httpConfigSchemaDefinition> {}
export const httpConfigSchema: HttpConfigSchema = httpConfigSchemaDefinition;
export type HttpConfig = z.infer<typeof httpConfigSchema>;

// The target's base shape, exported so callers can .extend() it. Mappings
// are per-dataset; evaluators apply to ALL targets but map differently per
// target.
const targetConfigObjectSchemaDefinition = z.object({
  id: z.string(),
  type: z.enum(["prompt", "agent", "evaluator", "workflow"]),
  icon: z.string().optional(),
  promptId: z.string().optional(),
  promptVersionId: z.string().optional(),
  /**
   * The version number currently loaded for this target, for the version badge
   * and outdated-check. Undefined + no localPromptConfig: "follows latest".
   * Set + has localPromptConfig: "pinned" to this version.
   */
  promptVersionNumber: z.number().optional(),
  localPromptConfig: localPromptConfigSchema.optional(),
  dbAgentId: z.string().optional(),
  /** The agent deploy label the target runs, such as production; absent runs the latest. */
  agentLabel: z.string().min(1).max(64).optional(),
  /**
   * The specific agent type (code, signature, workflow, http).
   * Used by DSL adapter to determine which node type to generate.
   * Only set for agent targets (type === "agent").
   */
  agentType: agentTypeEnum.optional(),
  /**
   * HTTP configuration for HTTP agent targets.
   * Stored on the target so DSL adapter can generate HTTP nodes synchronously.
   * Only set when agentType === "http".
   */
  httpConfig: httpConfigSchema.optional(),
  /**
   * Database evaluator ID for evaluator targets.
   * Used to load evaluator settings from the database at execution time.
   * Only set when type === "evaluator".
   */
  targetEvaluatorId: z.string().optional(),
  /**
   * Local evaluator config for unsaved changes: name/settings modifications
   * until "Save". When present, the target header shows an orange dot.
   * Only set when type === "evaluator".
   */
  localEvaluatorConfig: localEvaluatorConfigSchema.optional(),
  /**
   * @deprecated Read-only legacy shape for column-style pairwise targets
   * (#5100). `toComparisonConfig` folds it into `comparison` on load.
   * Never written.
   */
  pairwise: pairwiseEvaluatorConfigSchema.optional(),
  /**
   * Comparison config for column-style comparison targets — set only when
   * type === "evaluator" and the evaluator is the comparison judge. Single
   * source of truth for which targets to compare; drives the Swords icon.
   */
  comparison: comparisonEvaluatorConfigSchema.optional(),
  /**
   * Studio workflow target: evaluated as a whole per dataset row — distinct
   * from an "agent" target with agentType "workflow" (a saved agent built as
   * a single code node). Only set when type === "workflow".
   */
  workflowId: z.string().optional(),
  workflowVersionId: z.string().optional(),
  inputs: z.array(fieldSchema).optional(),
  outputs: z.array(fieldSchema).optional(),
  // Per-dataset mappings: datasetId -> inputFieldName -> FieldMapping
  mappings: z.record(z.string(), z.record(z.string(), fieldMappingSchema)),
});
export interface TargetConfigObjectSchema extends Named<
  typeof targetConfigObjectSchemaDefinition
> {}
export const targetConfigObjectSchema: TargetConfigObjectSchema =
  targetConfigObjectSchemaDefinition;

/** The target as it is validated on the way into stored state. */
const targetConfigSchemaDefinition = targetConfigObjectSchema.superRefine((value, ctx) => {
  if (value.type === "workflow" && !value.workflowId) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["workflowId"],
      message: "workflowId is required when type is workflow",
    });
  }
});
export interface TargetConfigSchema extends Named<typeof targetConfigSchemaDefinition> {}
export const targetConfigSchema: TargetConfigSchema = targetConfigSchemaDefinition;
export type TargetType = "prompt" | "agent" | "evaluator" | "workflow";
export type TargetConfig = Omit<z.infer<typeof targetConfigSchema>, "inputs" | "outputs"> & {
  inputs: Field[];
  outputs: Field[];
};

// ============================================================================
// Execution Results Types
// ============================================================================

export type EvaluationResultStatus = "idle" | "running" | "success" | "error" | "stopped";

/**
 * Schema for per-row metadata for a target execution.
 * This is the source of truth - TypeScript type is derived from this.
 */
const targetRowMetadataSchemaDefinition = z.object({
  cost: z.number().optional(),
  duration: z.number().optional(),
  traceId: z.string().optional(),
  // Failure's stable code (ADR-045): cell derives customer-facing text from
  // this at render time so it stays re-derivable if rewritten.
  domainError: z
    .custom<SerializedHandledError>((value) => typeof value === "object" && value !== null)
    .optional(),
});
export interface TargetRowMetadataSchema extends Named<typeof targetRowMetadataSchemaDefinition> {}
export const targetRowMetadataSchema: TargetRowMetadataSchema = targetRowMetadataSchemaDefinition;

/**
 * Per-row metadata for a target execution (cost, duration, trace info).
 * Derived from targetRowMetadataSchema - keeps types in sync automatically.
 */
export type TargetRowMetadata = z.infer<typeof targetRowMetadataSchema>;

export type EvaluationResults = {
  runId?: string;
  versionId?: string;
  status: EvaluationResultStatus;
  progress?: number;
  total?: number;
  /**
   * Set of cells currently being executed (waiting for target output).
   * Key format: "rowIndex:targetId"
   * Used to show loading skeleton on target cells.
   */
  executingCells?: Set<string>;
  /**
   * Set of evaluators currently running (waiting for evaluator result).
   * Key format: "rowIndex:targetId:evaluatorId"
   * Used to show spinner on evaluator chips.
   */
  runningEvaluators?: Set<string>;
  // Per-row results - arrays can have holes (undefined) for rows not yet executed
  targetOutputs: Record<string, unknown[]>;
  // Per-row metadata - arrays can have holes (undefined/null) for rows not yet executed
  targetMetadata: Record<string, (TargetRowMetadata | null | undefined)[]>;
  // Evaluator results nested by target - arrays can have holes
  evaluatorResults: Record<string, Record<string, unknown[]>>;
  // Per-row errors - arrays can have holes (undefined) for rows without errors
  errors: Record<string, (string | null | undefined)[]>;
};

// ============================================================================
// UI State Types
// ============================================================================

export type OverlayType =
  | "target"
  | "evaluator"
  | "dataset-columns"
  | "dataset-switch"
  | "dataset-add";

export type AutosaveStatus = {
  evaluation: AutosaveState;
  dataset: AutosaveState;
  evaluationError?: string;
  datasetError?: string;
};

export type UIState = {
  openOverlay?: OverlayType;
  overlayTargetId?: string; // which target is being configured
  overlayEvaluatorId?: string; // which evaluator within the target (for evaluator overlay)
  selectedCell?: CellPosition;
  editingCell?: CellPosition;
  // Which target column is highlighted via clicking a variant name in a
  // pairwise / N-way verdict (glow effect on that column's header).
  highlightedVariantTargetId?: string;
  // Whether the highlighted column was the winner or a loser of the verdict
  // that was clicked. Drives the glow colour and the "Won" badge on the
  // target header. Undefined for a tie (or when nothing is highlighted).
  highlightedVariantOutcome?: "won" | "lost";
  selectedRows: Set<number>;
  expandedEvaluator?: {
    targetId: string;
    evaluatorId: string;
    row: number;
  };
  // Column widths for resizing (columnId -> width in pixels)
  columnWidths: Record<string, number>;
  // Row height mode: compact shows limited height with fade, expanded shows all
  rowHeightMode: RowHeightMode;
  // Cells that are individually expanded in compact mode (row-columnId keys)
  expandedCells: Set<string>;
  // Hidden columns by name (not persisted to dataset, just UI state)
  hiddenColumns: Set<string>;
  // Autosave status for evaluation state and dataset records
  autosaveStatus: AutosaveStatus;
  // Cells a run executes at once; unset (Auto) leaves the choice to the server default
  concurrency?: number | undefined;
  // Whether an evaluation has been run this session (enables History button)
  hasRunThisSession: boolean;
};

// ============================================================================
// Main State Type
// ============================================================================

/** A newer version the server holds, and the run that wrote it, when a run did. */
export type StaleWorkbench = {
  serverVersion: number;
  actorLabel?: string | undefined;
  runId?: string | undefined;
};

export type EvaluationsV3State = {
  // Metadata
  experimentId?: string;
  experimentSlug?: string;
  name: string;

  // Multiple datasets with active selection
  datasets: DatasetReference[];
  activeDatasetId: string;

  // Global evaluators (shared definitions, will be stored in DB in future)
  // Each evaluator contains per-target mappings inside it
  evaluators: EvaluatorConfig[];

  // Targets (multiple for comparison) - reference evaluators by ID
  // Target mappings are inside each target
  targets: TargetConfig[];

  // Execution results (populated after run)
  results: EvaluationResults;

  // Pending changes for saved datasets (datasetId -> recordId -> field changes)
  // These are local changes that need to be synced to the DB
  pendingSavedChanges: Record<string, Record<string, Record<string, unknown>>>;

  // UI state (not persisted)
  ui: UIState;

  /**
   * The stored workbench counter this board was last loaded from (`undefined`
   * before load/save). Read by version history to mark the on-screen entry,
   * and by autosave to write against the version it started from.
   */
  workbenchVersion?: number | undefined;

  /** The run that wrote `workbenchVersion`, when it is one this session started. */
  workbenchVersionRunId?: string | undefined;

  // Set when server holds a newer version with unsaved edits here, so
  // reloading is the user's call. Clearing it resumes autosave.
  staleWorkbench?: StaleWorkbench | undefined;

  /**
   * Run ids this session started, so a refusal naming one can be told apart
   * from a refusal about somebody else's run.
   */
  runsStartedHere?: string[] | undefined;

  /** What the last load brought, so a run still followed does not write over a newer run's. */
  loadedResults?: EvaluationResults | undefined;
};

// ============================================================================
// Store Actions Types
// ============================================================================

export type EvaluationsV3Actions = {
  // Metadata
  setName: (name: string) => void;
  setExperimentId: (id: string) => void;
  setExperimentSlug: (slug: string) => void;

  // Version and freshness — the three fields at the end of the state above.
  setWorkbenchVersion: (workbenchVersion: number | undefined, writtenByRunId?: string) => void;
  setStaleWorkbench: (staleWorkbench: StaleWorkbench | undefined) => void;
  /** Appends a run id, skipping one already recorded. */
  rememberRunStartedHere: (runId: string) => void;
  /** Takes a run id out again: the page lost the run's stream, so it may lack some cells. */
  forgetRunStartedHere: (args: { runId: string }) => void;
  /** The page heard the run to its end: a version that run wrote is this page's own again. */
  reclaimRunStartedHere: (args: { runId: string }) => void;

  // Dataset management actions
  addDataset: (dataset: DatasetReference) => void;
  removeDataset: (datasetId: string) => void;
  setActiveDataset: (datasetId: string) => void;
  updateDataset: (datasetId: string, updates: Partial<DatasetReference>) => void;
  exportInlineToSaved: (datasetId: string, savedDatasetId: string) => void;

  // Dataset cell/column actions (works for both inline and saved)
  setCellValue: (args: { datasetId: string; row: number; columnId: string; value: string }) => void;
  getCellValue: (datasetId: string, row: number, columnId: string) => string;
  getRowCount: (datasetId: string) => number;

  // Saved dataset actions
  updateSavedRecordValue: (args: {
    datasetId: string;
    rowIndex: number;
    columnId: string;
    value: string;
  }) => void;
  clearPendingChange: (dbDatasetId: string, recordId: string) => void;
  getSavedRecordInfo: (
    datasetId: string,
    rowIndex: number,
  ) => {
    dbDatasetId: string;
    recordId: string;
  } | null;

  // Inline dataset column actions
  addColumn: (datasetId: string, column: DatasetColumn) => void;
  removeColumn: (datasetId: string, columnId: string) => void;
  renameColumn: (datasetId: string, columnId: string, newName: string) => void;
  /**
   * Drop dataset mappings that read a column the dataset no longer has; with
   * `targetId`, only that target's own and the evaluators' mappings for it.
   */
  removeMappingsToMissingColumns: (args: { datasetId: string; targetId?: string }) => void;
  /**
   * Apply the columns drawer's edit. A column's `id` names the column it was
   * edited from, so values, queued saved edits and mappings follow a rename.
   */
  applyDatasetColumnsEdit: (args: {
    datasetId: string;
    edited: {
      datasetId: string;
      name: string;
      columnTypes: { name: string; type: string; id?: string }[];
    };
  }) => void;
  updateColumnType: (datasetId: string, columnId: string, type: DatasetColumnType) => void;

  // Target actions
  addTarget: (target: TargetConfig) => void;
  /**
   * Copy a target, keeping its wiring (its own mappings and every evaluator's
   * mappings for it); returns the copy's id. `name` only lands for evaluator
   * targets — others take their name from the entity they reference.
   */
  duplicateTarget: (args: { targetId: string; name?: string }) => string | undefined;
  // Apply a transform-backed action from the manifest against the live store.
  // THROWS on unknown, invalid, or refused actions (unlike silent UI actions).
  applyWorkbenchAction: (args: { kind: string; payload: unknown }) => unknown;
  updateTarget: (targetId: string, updates: Partial<TargetConfig>) => void;
  removeTarget: (targetId: string) => void;
  /** Write a target's unsaved prompt draft, and the variables that came with it */
  setTargetPrompt: (payload: {
    targetId: string;
    localPromptConfig: LocalPromptConfig;
    inputs?: Field[];
    outputs?: Field[];
  }) => void;
  /** Set a mapping for a target input field for a specific dataset */
  setTargetMapping: (args: {
    targetId: string;
    datasetId: string;
    inputField: string;
    mapping: FieldMapping;
  }) => void;
  /** Remove a mapping for a target input field for a specific dataset */
  removeTargetMapping: (targetId: string, datasetId: string, inputField: string) => void;
  /**
   * Comparison column-target: write the high-level comparison config and
   * deterministically derive the per-row field mappings on the same target.
   * Leaves non-comparison targets untouched.
   */
  updateTargetComparison: (targetId: string, comparison: ComparisonEvaluatorConfig) => void;

  // Global evaluator actions (evaluators apply to ALL targets automatically)
  addEvaluator: (evaluator: EvaluatorConfig) => void;
  updateEvaluator: (evaluatorId: string, updates: Partial<EvaluatorConfig>) => void;
  removeEvaluator: (evaluatorId: string) => void;

  /** Set a mapping for an evaluator input field for a specific dataset and target */
  setEvaluatorMapping: (args: {
    evaluatorId: string;
    datasetId: string;
    targetId: string;
    inputField: string;
    mapping: FieldMapping;
  }) => void;
  /** Remove a mapping for an evaluator input field for a specific dataset and target */
  removeEvaluatorMapping: (args: {
    evaluatorId: string;
    datasetId: string;
    targetId: string;
    inputField: string;
  }) => void;

  // Results actions
  setResults: (results: Partial<EvaluationResults>) => void;
  clearResults: () => void;

  // UI actions
  openOverlay: (type: OverlayType, targetId?: string, evaluatorId?: string) => void;
  closeOverlay: () => void;
  setSelectedCell: (cell: CellPosition | undefined) => void;
  setEditingCell: (cell: CellPosition | undefined) => void;
  setHighlightedVariantTargetId: (targetId: string | undefined, outcome?: "won" | "lost") => void;
  toggleRowSelection: (row: number) => void;
  selectAllRows: (rowCount: number) => void;
  clearRowSelection: () => void;
  deleteSelectedRows: (datasetId: string) => void;
  setExpandedEvaluator: (
    expanded: { targetId: string; evaluatorId: string; row: number } | undefined,
  ) => void;
  setColumnWidth: (columnId: string, width: number) => void;
  setColumnWidths: (widths: Record<string, number>) => void;
  setRowHeightMode: (mode: RowHeightMode) => void;
  /** Undefined clears the choice back to Auto, the server default. */
  setConcurrency: (concurrency: number | undefined) => void;
  toggleCellExpanded: (row: number, columnId: string) => void;
  toggleColumnVisibility: (columnName: string) => void;
  setHiddenColumns: (columnNames: Set<string>) => void;
  setAutosaveStatus: (type: "evaluation" | "dataset", state: AutosaveState, error?: string) => void;

  // Reset
  reset: () => void;

  // Load state from saved experiment
  loadState: (workbenchState: unknown) => void;

  // Update saved dataset records (used when loading from database)
  setSavedDatasetRecords: (
    datasetId: string,
    records: SavedRecord[],
    cut?: SavedRecordsCut,
  ) => void;
};

export type EvaluationsV3Store = EvaluationsV3State & EvaluationsV3Actions;

// ============================================================================
// Table Types (TanStack Table)
// ============================================================================

/**
 * Row data structure for the evaluations table.
 * Each row contains dataset values and target outputs.
 */
export type TableRowData = {
  rowIndex: number;
  dataset: Record<string, string>;
  // True when the dataset row has no user-entered values. The trailing
  // empty row for "click to add" must not show outputs or evaluator chips.
  isEmpty: boolean;
  targets: Record<
    string,
    {
      output: unknown;
      evaluators: Record<string, unknown>;
      error?: string | null;
      /** The failure's code — what the cell renders its copy from. */
      domainError?: SerializedHandledError;
      isLoading?: boolean;
    }
  >;
};

/**
 * Table meta: dynamic data for column headers/cells that must NOT trigger a
 * column definition change — TanStack Table remounts every header when
 * columns change, so all dynamic data must go through meta instead.
 */
export type TableMeta = {
  // Target data
  targets: TargetConfig[];
  targetsMap: Map<string, TargetConfig>;
  evaluatorsMap: Map<string, EvaluatorConfig>;
  openTargetEditor: (target: TargetConfig) => void;
  handleDuplicateTarget: (target: TargetConfig) => void;
  /** Absent while the Langy UI-action channel is flagged off. */
  handleOptimizeTarget?: ({ target, name }: { target: TargetConfig; name: string }) => void;
  handleSwitchTarget: (target: TargetConfig) => void;
  handleRemoveTarget: (targetId: string) => void;
  handleAddEvaluator: () => void;
  // Execution handlers
  handleRunTarget?: (targetId: string) => void;
  handleRunRow?: (rowIndex: number) => void;
  handleRunCell?: (rowIndex: number, targetId: string) => void;
  /** Re-run a single evaluator for a specific cell */
  handleRerunEvaluator?: (rowIndex: number, targetId: string, evaluatorId: string) => void;
  /** Run an evaluator on all rows that have target outputs */
  handleRunEvaluatorOnAllRows?: (targetId: string, evaluatorId: string) => void;
  /** Check if any row has a target output for a given target */
  hasAnyTargetOutputs?: (targetId: string) => boolean;
  handleStopExecution?: () => void;
  /** Whether any execution is currently running */
  isExecutionRunning?: boolean;
  /** Check if a specific target has cells being executed */
  isTargetExecuting?: (targetId: string) => boolean;
  /** Check if a specific cell is being executed */
  isCellExecuting?: (rowIndex: number, targetId: string) => boolean;
  /** Check if a specific evaluator is currently running */
  isEvaluatorRunning?: (rowIndex: number, targetId: string, evaluatorId: string) => boolean;
  // Selection data (for checkbox column)
  selectedRows: Set<number>;
  allSelected: boolean;
  someSelected: boolean;
  rowCount: number;
  toggleRowSelection: (rowIndex: number) => void;
  selectAllRows: (count: number) => void;
  clearRowSelection: () => void;
};

// ============================================================================
// Initial State
// ============================================================================

export const DEFAULT_TEST_DATA_ID = "test-data";

export const createInitialInlineDataset = (): InlineDataset => ({
  columns: [
    { id: "input", name: "input", type: "string" },
    { id: "expected_output", name: "expected_output", type: "string" },
  ],
  records: {
    input: [
      "How do I update my billing information?",
      "I'm having trouble logging into my account",
      "What are your business hours?",
    ],
    expected_output: [
      "You can update your billing information by going to Settings > Billing in your account dashboard. From there, click 'Edit Payment Method' to make changes. Let me know if you need any help!",
      "I'm sorry to hear you're having trouble logging in. Let's get this sorted out. Could you try resetting your password using the 'Forgot Password' link on the login page? If that doesn't work, let me know and I can help further.",
      "We're available Monday through Friday, 9 AM to 6 PM in your local timezone. You can also reach us anytime through this chat or by email at support@company.com.",
    ],
  },
});

export const createInitialDataset = (): DatasetReference => ({
  id: DEFAULT_TEST_DATA_ID,
  name: "Test Data",
  type: "inline",
  inline: createInitialInlineDataset(),
  columns: [
    { id: "input", name: "input", type: "string" },
    { id: "expected_output", name: "expected_output", type: "string" },
  ],
});

export const createInitialResults = (): EvaluationResults => ({
  status: "idle",
  targetOutputs: {},
  targetMetadata: {},
  evaluatorResults: {},
  errors: {},
});

// Default concurrency limit for parallel execution
export const DEFAULT_CONCURRENCY = 10;
/** The most cells a run may hold in flight at once. */
export const MAX_CONCURRENCY = 24;
/** The most times a run may repeat every dataset row. */
export const MAX_RUN_REPEAT = 5;

export const createInitialUIState = (): UIState => ({
  selectedRows: new Set(),
  columnWidths: {},
  rowHeightMode: "compact",
  expandedCells: new Set(),
  hiddenColumns: new Set(),
  autosaveStatus: {
    evaluation: "idle",
    dataset: "idle",
  },
  hasRunThisSession: false,
});

export const createInitialState = (): EvaluationsV3State => ({
  name: "New Evaluation",
  datasets: [createInitialDataset()],
  activeDatasetId: DEFAULT_TEST_DATA_ID,
  evaluators: [],
  targets: [],
  results: createInitialResults(),
  pendingSavedChanges: {},
  ui: createInitialUIState(),
});
