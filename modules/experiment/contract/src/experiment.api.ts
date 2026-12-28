import type {
  BatchEvaluationRecord,
  BatchEvaluationSummary,
  Dataset,
} from "@langwatch/dataset-contract";
import type {
  StoredErrorLeftoversPage,
  StoredErrorLeftoversQuery,
} from "@langwatch/evaluation-contract/stored-error-leftovers";
import type { ModelCostRate } from "@langwatch/model-provider-contract";
import { moduleApi } from "@langwatch/module";
import type {
  StudioWorkflow,
  WorkflowEvaluationRequest,
  WorkflowEvaluationStarted,
  WorkflowWithVersion,
} from "@langwatch/workflow-contract";

import type {
  DatasetEvaluationInput,
  DatasetEvaluationOutcome,
} from "./experiment-dataset-evaluation.ts";
import type {
  ExperimentDspyStep,
  ExperimentDspyStepLookup,
  ExperimentDspyStepSummary,
  ExperimentDspyStepsLookup,
} from "./experiment-dspy.ts";
import type { DSPyRunsSummary, LogBatchEvaluationInput } from "./experiment-legacy.ts";
import type {
  CompleteExperimentRunInput,
  ExperimentRun,
  ExperimentRunAggregate,
  ExperimentRunListInput,
  ExperimentRunLookup,
  ExperimentRunPageInput,
  ExperimentRunSlugPageInput,
  ExperimentRunWithItems,
  RecordEvaluatorResultInput,
  RecordTargetResultInput,
  StartExperimentRunInput,
  ListResultFeedbackInput,
  RemoveResultFeedbackInput,
  ResultFeedbackEntry,
  ResultFeedbackList,
  SetResultFeedbackInput,
} from "./experiment-run.ts";
import type { SavedRunAnswer, SavedRunRequest } from "./experiment-workbench-rest.ts";
import type {
  CommitWorkbenchVersionInput,
  CreateEvaluationsV3Input,
  GetWorkbenchStateInput,
  ListWorkbenchVersionsInput,
  RecordWorkbenchRunResultsInput,
  RestoreWorkbenchVersionInput,
  SaveWorkbenchStateInput,
  WorkbenchSaveResult,
  WorkbenchStateView,
  WorkbenchVersionsPage,
} from "./experiment-workbench-version.ts";
import type { TargetConfig } from "./experiment-workbench.ts";
import type {
  ExperimentCopied,
  ExperimentEvaluationsListPage,
  ExperimentPublishedMonitor,
  ExperimentUpdateFrame,
} from "./experiment.responses.ts";
import type { ExperimentRunLookupInput } from "./experiment.rest.ts";
import type {
  ExperimentCopyInput,
  ExperimentEvaluationsListInput,
  ExperimentIdOrSlugInput,
  ExperimentWizardSaveInput,
} from "./experiment.trpc.ts";
import type {
  Experiment,
  ExperimentLookup,
  ExperimentPage,
  ExperimentPageInput,
  ExperimentSlugLookup,
  ExperimentType,
  FindOrCreateWorkflowExperimentInput,
  SaveExperimentInput,
} from "./experiment.ts";
import type { SavedWorkbenchRead } from "./workbench/actions/saved-workbench-read.ts";

/**
 * The credential a workbench write arrived on, as the attribution rule reads
 * it: its class, the member it acts as, and whether it is an agent's session
 * key. Named structurally so the rule stays free of the door it came through.
 */
export type WorkbenchCredential =
  | Readonly<{ kind: "apiKey"; userId: string | null; isLangySessionKey?: boolean }>
  | Readonly<{ kind: "cliAccessToken"; userId: string }>
  | Readonly<{ kind: "legacyProjectKey" }>;

/**
 * Who a workbench write is attributed to, in the one vocabulary both doors
 * speak: a signed-in person at the browser, or the credential itself.
 */
export type ExperimentCaller =
  | Readonly<{ kind: "user"; id: string }>
  | Readonly<{ kind: "credential"; credential: WorkbenchCredential | null | undefined }>;

/** One experiment with the run history the list and read surfaces show beside it. */
export type ExperimentWithRuns = Readonly<{
  experiment: Experiment;
  runsCount: number;
  lastRunAt: number | null;
}>;

/** One workflow version, as the wizard's save and its copy write one. */
export type ExperimentWorkflowVersionInput = Readonly<{
  projectId: string;
  workflowId: string;
  dsl: StudioWorkflow;
  autoSaved: boolean;
  commitMessage: string;
  setAsLatestVersion?: boolean;
}>;

/** A workflow copied into another project, with the graph that landed there. */
export type ExperimentWorkflowCopyInput = Readonly<{
  workflow: Readonly<{
    id: string;
    name: string;
    icon: string | null;
    description: string | null;
    isEvaluator?: boolean;
    isComponent?: boolean;
    latestVersion: Readonly<{ dsl: unknown }> | null;
  }>;
  targetProjectId: string;
  sourceProjectId: string;
  copyDatasets?: boolean;
  copiedFromWorkflowId?: string;
}>;

/**
 * What the install-wide usage report counts here (ADR-156, section 10): how
 * many experiments were made, since `since` where one is given, and when the
 * first was. Times are epoch milliseconds.
 */
export interface ExperimentUsageCount {
  readonly experiments: number;
  readonly firstExperimentAt?: number;
}

/** One active experiment by id and type: no name, slug or workbench state. */
export interface ExperimentKind {
  readonly id: string;
  readonly type: ExperimentType;
}

/** How many runs an experiment holds. A DSPy optimisation keeps steps, so it has no runs. */
export interface ExperimentRunTotals {
  readonly experimentId: string;
  readonly runs: number;
  /** Runs with no finish or stop, the interrupted ones included. */
  readonly unfinishedRuns: number;
  /** An unfinished run was written within the last five minutes. */
  readonly running: boolean;
  readonly lastRunAt: number;
  /** The last run created by the moment asked about; 0 when there was none. */
  readonly lastRunAtAsOf: number;
}

/** The totals of the experiments named, or none when a read limit or the deadline stopped them. */
export type ExperimentRunTotalsRead =
  | { readonly capped: false; readonly totals: readonly ExperimentRunTotals[] }
  | { readonly capped: true };

/** How big one run is: counts, bytes and epoch-millisecond times, never content. */
export interface ExperimentRunSize {
  readonly runId: string;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly finishedAt: number | null;
  readonly stoppedAt: number | null;
  readonly rows: number;
  readonly targets: number;
  readonly evaluators: number;
  /** Distinct metadata keys the run's targets carry, without the platform's own. */
  readonly metadataKeys: number;
  /** The run's stored target definitions. */
  readonly targetsBytes: number;
  /** Stored results: one per row, target and evaluator. */
  readonly items: number;
  readonly itemsBytes: number;
  /** The longest single value stored: a dataset entry, an output, an error or a verdict's text. */
  readonly biggestCellBytes: number;
}

/** An experiment's newest runs, newest first, as far as the call's deadline let them be read. */
export interface ExperimentRunSizes {
  readonly experimentId: string;
  readonly runs: readonly ExperimentRunSize[];
  /** A read limit or the deadline stopped the read, so newer runs than these may be unmeasured. */
  readonly capped: boolean;
}

// Callable API of the composed Experiment application. Four workbench writes
// stay App-only because they reshape input to take the caller as a separate
// argument (ADR-133).
export interface ExperimentApi {
  getById(input: ExperimentLookup): Promise<Experiment>;
  getBySlug(input: ExperimentSlugLookup): Promise<Experiment>;
  getBySlugOrId(input: { projectId: string; slugOrId: string }): Promise<Experiment>;
  findById(input: ExperimentLookup): Promise<Experiment | null>;
  findBySlug(input: ExperimentSlugLookup): Promise<Experiment | null>;
  findBySlugAndType(
    input: ExperimentSlugLookup & { type: ExperimentType },
  ): Promise<Experiment | null>;
  /** One row per experiment and dataset: how many batch evaluations ran, cost, mean score. */
  summariseBatchEvaluations(input: { projectId: string }): Promise<BatchEvaluationSummary[]>;
  /** Every batch-evaluation record of the experiment the slug names. */
  listBatchEvaluations(input: {
    projectId: string;
    experimentSlug: string;
  }): Promise<BatchEvaluationRecord[]>;
  list(input: { projectId: string }): Promise<Experiment[]>;
  getPage(input: ExperimentPageInput): Promise<ExperimentPage>;
  findLatest(input: { projectId: string }): Promise<Experiment | null>;
  findIdBySlug(input: ExperimentSlugLookup): Promise<{ id: string; slug: string } | null>;
  isActive(input: ExperimentLookup): Promise<boolean>;
  save(input: SaveExperimentInput): Promise<Experiment>;
  findOrCreateForWorkflow(
    input: FindOrCreateWorkflowExperimentInput,
  ): Promise<{ id: string; slug: string }>;
  findNextDraftName(input: { projectId: string }): Promise<string>;
  /** Refuses what it can before answering; the worker runs the evaluation itself. */
  triggerWorkflowEvaluation(input: WorkflowEvaluationRequest): Promise<WorkflowEvaluationStarted>;
  /**
   * The experiment an SDK's own identifier names, created if it is free. The
   * one rule the create-or-take door and the batch result log both resolve a
   * slug through, so repeated runs under one slug group together.
   */
  findOrCreateForRun(input: ExperimentRunLookupInput): Promise<Experiment>;
  archive(input: ExperimentLookup): Promise<{ success: true }>;
  listRuns(input: ExperimentRunListInput): Promise<Record<string, ExperimentRun[]>>;
  getRunAggregates(input: ExperimentRunListInput): Promise<Record<string, ExperimentRunAggregate>>;
  getRunsPage(input: ExperimentRunPageInput): Promise<{ runs: ExperimentRun[]; totalHits: number }>;
  /** A polling read: absent rows and disabled ClickHouse both read as null. */
  findRun(input: ExperimentRunLookup): Promise<ExperimentRunWithItems | null>;
  getRunsPageBySlug(input: ExperimentRunSlugPageInput): Promise<{
    experiment: { id: string; slug: string };
    runs: ExperimentRun[];
    totalHits: number;
  }>;
  /** Gives or changes the caller's thumb and comment on one stored output. */
  setResultFeedback(
    input: SetResultFeedbackInput,
    by: Readonly<{ id: string }>,
  ): Promise<ResultFeedbackEntry>;
  /** Removes the caller's own verdict; anyone else's reads as not found. */
  removeResultFeedback(
    input: RemoveResultFeedbackInput,
    by: Readonly<{ id: string }>,
  ): Promise<void>;
  /**
   * The verdicts on a run's outputs that match what the run stored, and traced ones the run has
   * not stored yet (`isStoredInRun: false`).
   */
  listResultFeedback(input: ListResultFeedbackInput): Promise<ResultFeedbackList>;
  startExperimentRun(input: StartExperimentRunInput): Promise<void>;
  recordTargetResult(input: RecordTargetResultInput): Promise<void>;
  recordEvaluatorResult(input: RecordEvaluatorResultInput): Promise<void>;
  completeExperimentRun(input: CompleteExperimentRunInput): Promise<void>;
  /** Refuses an SDK batch body larger than the project's organization accepts in one request. */
  assertBatchLogWithinLimit(input: { projectId: string; payloadBytes: number }): Promise<void>;
  /** Records one SDK batch evaluation: its run, its rows and its verdicts. */
  logBatchEvaluation(input: LogBatchEvaluationInput): Promise<void>;
  /** Runs one evaluator over an entry of a saved dataset and records it against an experiment. */
  evaluateDataset(input: DatasetEvaluationInput): Promise<DatasetEvaluationOutcome>;
  upsertDspyStep(input: ExperimentDspyStep): Promise<void>;
  listDspySteps(input: ExperimentDspyStepsLookup): Promise<ExperimentDspyStepSummary[]>;
  listDspyRuns(input: ExperimentDspyStepsLookup): Promise<DSPyRunsSummary[]>;
  getDspyStep(input: ExperimentDspyStepLookup): Promise<ExperimentDspyStep>;
  getWorkbenchState(input: GetWorkbenchStateInput): Promise<WorkbenchStateView>;
  listWorkbenchVersions(input: ListWorkbenchVersionsInput): Promise<WorkbenchVersionsPage>;
  recordWorkbenchRunResults(input: RecordWorkbenchRunResultsInput): Promise<WorkbenchSaveResult>;
  /** What each column of a saved workbench is called, keyed by target id; never throws. */
  resolveWorkbenchTargetNames(input: {
    projectId: string;
    targets: TargetConfig[];
  }): Promise<Record<string, string>>;
  /** Starts a run over the saved workbench, as the CLI's `experiment run` does. */
  startSavedRun(input: SavedRunRequest): Promise<SavedRunAnswer>;
  /** The saved workbench as an agent reads it when no page is open. */
  projectSavedWorkbench(input: {
    projectId: string;
    slug: string;
    includeResults?: boolean;
    /** Only for a caller that may read datasets: their row counts and first rows. */
    includeDatasetRows?: boolean;
  }): Promise<SavedWorkbenchRead>;

  // ── Workbench writes, attributed to the caller who asked for them ──
  // Each takes the caller as a separate argument rather than an `actor` field,
  // so no door decides how a credential becomes an attribution.

  saveWorkbenchState(
    input: Omit<SaveWorkbenchStateInput, "actor">,
    by: ExperimentCaller,
  ): Promise<WorkbenchSaveResult>;
  createEvaluationsV3(
    input: Omit<CreateEvaluationsV3Input, "actor" | "state"> &
      Readonly<{ state?: CreateEvaluationsV3Input["state"] }>,
    by: ExperimentCaller,
  ): Promise<WorkbenchSaveResult>;
  commitWorkbenchVersion(
    input: Omit<CommitWorkbenchVersionInput, "actor">,
    by: ExperimentCaller,
  ): Promise<WorkbenchSaveResult>;
  restoreWorkbenchVersion(
    input: Omit<RestoreWorkbenchVersionInput, "actor">,
    by: ExperimentCaller,
  ): Promise<WorkbenchSaveResult>;

  // ── What a listing shows beside each experiment ───────────────────

  withRunAggregates(
    input: Readonly<{ projectId: string; experiments: readonly Experiment[] }>,
  ): Promise<ExperimentWithRuns[]>;

  // ── The legacy wizard and the evaluations list ─────────────────────

  /** One experiment by its id when given, else by its slug; neither is a 400. */
  getByIdOrSlug(input: ExperimentIdOrSlugInput): Promise<Experiment>;
  /** Saves the wizard's setup, writing a version of its graph into the experiment's workflow. */
  saveWithWorkflow(
    input: ExperimentWizardSaveInput,
    by: Readonly<{ id: string }>,
  ): Promise<Experiment>;
  /** Publishes a wizard experiment's evaluator as a monitor, refusing one not ready to be. */
  saveAsMonitor(
    input: Readonly<{ projectId: string; experimentId: string }>,
  ): Promise<ExperimentPublishedMonitor>;
  /** One page of the evaluations list, legacy online evaluations excluded, newest run first. */
  listForEvaluations(input: ExperimentEvaluationsListInput): Promise<ExperimentEvaluationsListPage>;
  /** Copies an experiment from a source project the caller may also manage evaluations in. */
  copyToProject(
    input: ExperimentCopyInput,
    by: Readonly<{ id: string }>,
  ): Promise<ExperimentCopied>;

  /** Projects whose stored error texts still hold a key, with counts and why each row is kept. */
  listStoredErrorLeftovers(input: StoredErrorLeftoversQuery): Promise<StoredErrorLeftoversPage>;

  // ── The other verticals an experiment reaches through this api ─────

  /** The workflow behind an experiment, or null when it is gone. */
  findWorkflow(
    input: Readonly<{ id: string; projectId: string; includeVersion?: boolean }>,
  ): Promise<WorkflowWithVersion | null>;
  /** Creates the workflow a new wizard experiment writes into, its first graph as version one. */
  createWorkflow(
    input: Readonly<{
      projectId: string;
      dsl: StudioWorkflow;
      commitMessage: string;
      autoSaved: boolean;
    }>,
    by: Readonly<{ id: string }>,
  ): Promise<Readonly<{ id: string }>>;
  saveWorkflowVersion(
    input: ExperimentWorkflowVersionInput,
    by: Readonly<{ id: string }>,
  ): Promise<void>;
  copyWorkflowWithDatasets(
    input: ExperimentWorkflowCopyInput,
  ): Promise<Readonly<{ workflowId: string; dsl: StudioWorkflow }>>;
  /** Creates or replaces the monitor an experiment is published as. */
  publishAsMonitor(
    input: Readonly<{
      projectId: string;
      experimentId: string;
      monitor: Readonly<{
        name: string;
        checkType: string;
        slug: string;
        preconditions: unknown;
        parameters: Record<string, unknown>;
        /** The wizard's stored mappings, canonicalised by the monitor side. */
        mappings: unknown;
        sample: number;
        enabled: boolean;
        executionMode: string;
      }>;
    }>,
  ): Promise<ExperimentPublishedMonitor>;
  getDatasets(input: Readonly<{ projectId: string; datasetIds: string[] }>): Promise<Dataset[]>;
  renameDataset(
    input: Readonly<{ datasetId: string; projectId: string; name: string }>,
  ): Promise<Dataset>;
  copyDataset(
    input: Readonly<{
      sourceDatasetId: string;
      sourceProjectId: string;
      targetProjectId: string;
    }>,
  ): Promise<Dataset>;

  // ── What the doors ask about the caller and the deployment ─────────

  /** The slug this deployment derives from a name, shared with every resource. */
  slugFor(value: string): string;
  /**
   * Whether the caller may manage evaluations in a project the declared check
   * never covered. `copy` reads a SECOND project - the source - so it is
   * probed before anything is read from it.
   */
  mayManageEvaluations(input: Readonly<{ actorId: string; projectId: string }>): Promise<boolean>;
  /**
   * The project's own model cost rules, in the shape the pricing cascade
   * reads. The optimizer log prices every call it stores against them.
   */
  listModelCosts(input: Readonly<{ projectId: string }>): Promise<readonly ModelCostRate[]>;
  /** The display names behind the author ids on a version history. */
  resolveAuthorNames(
    authorIds: readonly string[],
  ): Promise<readonly Readonly<{ id: string; name: string | null }>[]>;

  // ── The project's live-update channel ──────────────────────────────

  /**
   * The freshness signals a workbench save lands on, for as long as the
   * caller listens. A stream, not the fan-out itself: pairing subscribe with
   * release is the application's — a door holding the emitter could leak one.
   */
  watchUpdates(
    input: Readonly<{ projectId: string; signal?: AbortSignal | undefined }>,
  ): AsyncIterable<ExperimentUpdateFrame>;
  /** The usage report's figures (ADR-156, section 10). */
  countUsage(input: {
    projectIds: readonly string[];
    since?: number;
  }): Promise<ExperimentUsageCount>;
  /** The project's active experiments by id and type; those with the slug, when one is named. */
  findKinds(input: { projectId: string; slug?: string }): Promise<ExperimentKind[]>;
  /** Run counts of the experiments named, at most 500 of them; one without runs is absent. */
  readRunTotals(input: {
    projectId: string;
    experimentIds: readonly string[];
    asOfMs: number;
    deadlineAtMs: number;
  }): Promise<ExperimentRunTotalsRead>;
  /**
   * The newest runs of the experiments named, one row each, in the order named. The runs read are
   * shared out over the experiments, and no read starts past the deadline.
   */
  findRunSizes(input: {
    projectId: string;
    experimentIds: readonly string[];
    deadlineAtMs: number;
  }): Promise<ExperimentRunSizes[]>;
}

export const ExperimentApi = moduleApi<ExperimentApi>()("experiment");
