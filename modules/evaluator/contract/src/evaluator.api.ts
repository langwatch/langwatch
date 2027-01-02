/**
 * Everything a door may ask about a project's evaluators. Two doors
 * reach it — `evaluators.*` tRPC and `/api/evaluators` REST — so a rule
 * here binds both; callers arrive as `actorId`, never a session.
 */
import type { ModelSaveWarning } from "@langwatch/model-provider-contract";
import { moduleApi } from "@langwatch/module";
import type { Trace } from "@langwatch/trace-contract";

import type { CodeEvaluatorExecutionInput } from "./code-evaluator.ts";
import type { EvaluatorPaidSettings } from "./evaluator-engine-alias.ts";
import type {
  EvaluatorEngineMoveInput,
  EvaluatorEngineMoveReport,
} from "./evaluator-engine-move.ts";
import type {
  DecisionAsks,
  JudgeExample,
  JudgeExamplesChange,
  JudgeExamplesHeld,
} from "./evaluator-engine.ts";
import type { EvaluatorIdOrSlugInput, ResolvedEvaluatorExecution } from "./evaluator-execution.ts";
import type { EvaluatorProposal, EvaluatorProposalInput } from "./evaluator-proposal.ts";
import type { EvaluatorTemplate, EvaluatorTemplateRef } from "./evaluator-template.ts";
import type {
  AssignEvaluatorLabelInput,
  EvaluatorCaller,
  EvaluatorLabel,
  EvaluatorVersionRestore,
  EvaluatorVersions,
  EvaluatorVersionSelector,
  RemoveEvaluatorLabelInput,
  RestoreEvaluatorVersionInput,
} from "./evaluator-version.ts";
import type {
  EvaluatorCascadeArchive,
  EvaluatorCopy,
  EvaluatorCreationAllowance,
  EvaluatorHistoryEntry,
  EvaluatorPushToCopiesResult,
  EvaluatorRelatedEntities,
  EvaluatorSyncFromSourceResult,
  EvaluatorWorkflowFields,
} from "./evaluator.schemas.ts";
import type { Evaluator, EvaluatorConfig, EvaluatorWithFields } from "./evaluator.ts";
import type { SingleEvaluationResult } from "./evaluators.catalogue.ts";
import type { EvaluatorPromptTagCounts } from "./prompt-variables.ts";

/** Which workflow version a workflow evaluator's run uses. */
export type EvaluatorWorkflowRun =
  | { kind: "pinned"; workflowVersionId: string }
  | { kind: "published" };

/** One evaluator inside one project. */
export type EvaluatorScope = Readonly<{ id: string; projectId: string }>;

/** One evaluator addressed under the field name the lineage procedures publish. */
export type EvaluatorLineageScope = Readonly<{ evaluatorId: string; projectId: string }>;

export type EvaluatorCreateInput = {
  id: string;
  projectId: string;
  name: string;
  slug?: string;
  type: "evaluator" | "code" | "workflow";
  config: EvaluatorConfig;
  workflowId?: string;
  copiedFromEvaluatorId?: string;
  resolved?: { defaultModel?: string | null; embeddingsModel?: string | null };
  /** Authors version 1 and is recorded as the creator. */
  caller?: EvaluatorCaller;
  /** The judge answers that fail a run (ADR-238); kept on the judge engine. */
  failOn?: readonly string[] | null;
  /** A decision model judge's extra questions and reason codes (ADR-240). */
  decisionAsks?: DecisionAsks | null;
  /** The examples the judge starts with (ADR-283); a copy takes none. */
  examples?: JudgeExamplesChange;
  /** The shipped template this evaluator is made from (ADR-265); refused when none carries it. */
  template?: EvaluatorTemplateRef;
};
export type EvaluatorUpdateInput = {
  id: string;
  projectId: string;
  data: Partial<Pick<Evaluator, "name" | "type" | "workflowId">> & {
    config?: EvaluatorConfig;
  };
  /** Kept on the version this update appends. */
  commitMessage?: string;
  /** Authors the appended version and is recorded as the last updater. */
  caller?: EvaluatorCaller;
  /** The judge answers that fail a run (ADR-238); absent keeps them, null clears them. */
  failOn?: readonly string[] | null;
  /** A decision model judge's questions and reason codes (ADR-240); absent keeps, null clears. */
  decisionAsks?: DecisionAsks | null;
  /** The examples added and removed (ADR-283); the others are kept while the judge can answer. */
  examples?: JudgeExamplesChange;
};

/** What a change of an evaluator does to the online evaluations that are on, before it runs. */
export type EvaluatorSpendingPreview = Readonly<{
  name: string;
  /** What each run pays for, before and after. */
  settings: Readonly<{ from: EvaluatorPaidSettings; to: EvaluatorPaidSettings }>;
  /** What the judge would be asked on top of what it answers now: question ids, and a reason. */
  added: Readonly<{ questions: readonly string[]; reason: boolean }>;
  /** Whether a workflow evaluator would run another version of its workflow. */
  isAnotherWorkflowVersion: boolean;
  /** The online evaluations that are on and would run the change; none asks nothing. */
  running: readonly Readonly<{ id: string; name: string }>[];
  /** The evaluator as the change leaves it: a click is kept under it, and no card shows it. */
  runsOn: unknown;
}>;

/** What an exact check needs beyond its data, to be answered here or in the sandbox (ADR-287). */
export type ExactCheckRun = Readonly<{
  projectId: string;
  settings: Record<string, unknown> | undefined;
  /** How long the code may run before the sandbox stops it. */
  timeoutMs: number;
  /** A guardrail holds a request open, so it never waits for the project's own function. */
  isGuardrail?: boolean;
  /** The caller cannot wait for a sandbox to start, so only an answer without one helps. */
  isDirectOnly?: boolean;
  signal?: AbortSignal | undefined;
  /** Nobody waits for the check, so it starts after the runs somebody waits for. */
  isBackground?: boolean | undefined;
}>;

export type NativeEvaluatorExecutionInput = {
  evaluatorType: string;
  data: Record<string, unknown>;
  /** Given for an exact check, and only for one. */
  exactCheck?: ExactCheckRun;
};

export type EvaluatorResultAugmentationInput = {
  evaluatorType: string;
  mappedData: Record<string, unknown>;
  settings: Record<string, unknown> | undefined;
  droppedCategories: string[];
  result: SingleEvaluationResult;
};

/** How many evaluators of one project are saved on one model. */
export type EvaluatorModelCount = Readonly<{
  model: string;
  projectId: string;
  evaluators: number;
}>;

/**
 * One evaluator saved on one model: at its latest version, or at the version a deploy label points
 * to. `runsModelAtLabel` says whether a caller that pins a label, or none, runs the model.
 */
export type EvaluatorModelUse = Readonly<{
  model: string;
  projectId: string;
  evaluatorId: string;
  isLatest: boolean;
  /** Labels whose version is on the model. */
  labels: readonly string[];
  /** The evaluator's other labels, whose versions are not. */
  otherLabels: readonly string[];
}>;

/** A saved evaluator with a version that names no model, so it runs on the project's default. */
export type EvaluatorOnDefaultModel = Omit<EvaluatorModelUse, "model" | "projectId">;

export type EvaluatorPromptConditionsQuery = Readonly<{
  afterEvaluatorId?: string;
  limit?: number;
}>;

/** One saved judge whose prompt or messages hold `{% %}` tags. */
export type EvaluatorPromptConditions = Readonly<{
  projectId: string;
  evaluatorId: string;
  isArchived: boolean;
  /** Tags in the latest version. */
  latest: EvaluatorPromptTagCounts;
  /** Older versions that hold each form. */
  olderVersions: EvaluatorPromptTagCounts;
}>;

/** A workflow version about to be published, asked about before it is. */
export type EvaluatorWorkflowPublish = Readonly<{
  projectId: string;
  workflowId: string;
  workflowVersionId: string;
}>;

/** The config a save writes, against the one it replaces. */
export type EvaluatorModelCheck = Readonly<{
  projectId: string;
  type: Evaluator["type"];
  config: EvaluatorConfig;
  /** The config an update replaces; absent on a create. */
  savedConfig?: Evaluator["config"];
}>;

export interface EvaluatorApi {
  /** Runs a code evaluator's program in the process's own code sandbox. */
  executeCode(input: CodeEvaluatorExecutionInput): Promise<SingleEvaluationResult>;
  /**
   * Runs a native evaluator. An exact check the code engine cannot run here answers an error of
   * type `EXACT_CHECK_ENGINE_UNAVAILABLE`. Callers check the result's status, since a program that
   * raises answers an error, and handle a throw, since an engine that gives no answer throws.
   */
  executeNative(input: NativeEvaluatorExecutionInput): Promise<SingleEvaluationResult>;
  /** Reshapes a native evaluator's raw result onto mapped data and dropped categories. */
  augmentResult(input: EvaluatorResultAugmentationInput): SingleEvaluationResult;
  /** Resolves an evaluator by id or slug into what running it needs. */
  resolveForExecution(input: EvaluatorIdOrSlugInput): Promise<ResolvedEvaluatorExecution>;

  /** Unarchived evaluators saved on any of the models, across every project (staff reads). */
  countByModel(input: { models: readonly string[] }): Promise<EvaluatorModelCount[]>;
  /**
   * Evaluators saved on any of the models, across every project (staff reads). Archived ones are
   * included, because an online evaluation or a guardrail still on one runs it.
   */
  findModelUses(input: { models: readonly string[] }): Promise<EvaluatorModelUse[]>;
  /** Workflow versions unarchived evaluators are pinned to, across every project (staff reads). */
  findPinnedWorkflowVersionIds(): Promise<string[]>;
  /**
   * Judges whose prompt or messages hold `{% %}` tags, in every project (staff reads), in the
   * store's id order: every one, or the first `limit` after `afterEvaluatorId`.
   */
  findPromptConditions(input: EvaluatorPromptConditionsQuery): Promise<EvaluatorPromptConditions[]>;
  /**
   * The project's unarchived evaluators whose latest or labelled version judges with the project's
   * default model.
   */
  findOnDefaultModel(input: { projectId: string }): Promise<EvaluatorOnDefaultModel[]>;
  /** Every evaluator in the project. */
  getAll(input: { projectId: string }): Promise<Evaluator[]>;
  /** Every evaluator in the project, with its computed input and output fields. */
  getAllWithFields(input: { projectId: string }): Promise<EvaluatorWithFields[]>;
  /**
   * One evaluator, at the latest version unless a label or a version is asked for; `id` also
   * takes the `id:label` address. Throws `EvaluatorNotFoundError` when the project has none.
   */
  getById(input: EvaluatorScope & EvaluatorVersionSelector): Promise<Evaluator>;
  /** One evaluator, or `undefined` when the project has none. */
  findById(input: EvaluatorScope): Promise<Evaluator | undefined>;
  /** One evaluator with its computed fields, or `undefined`. */
  findByIdWithFields(input: EvaluatorScope): Promise<EvaluatorWithFields | undefined>;
  /** One evaluator by its project-unique slug, or `undefined`. */
  findBySlug(input: { slug: string; projectId: string }): Promise<Evaluator | undefined>;
  /** Evaluator by project-unique slug; throws `EvaluatorNotFoundError` if none match. */
  getBySlug(input: { slug: string; projectId: string }): Promise<Evaluator>;
  /** One evaluator the way the public API addresses it: by id, failing that by slug. */
  findByIdOrSlugWithFields(
    input: {
      idOrSlug: string;
      projectId: string;
    } & EvaluatorVersionSelector,
  ): Promise<EvaluatorWithFields | undefined>;
  /** The evaluator already assigned to this workflow, if there is one. */
  listByWorkflow(input: { workflowId: string; projectId: string }): Promise<Evaluator[]>;
  /** The entry-node fields a workflow evaluator maps trace data onto. */
  getWorkflowFields(input: EvaluatorScope): Promise<EvaluatorWorkflowFields>;
  /** The workflow a cascade archive would take with the evaluator. */
  getRelatedEntities(input: EvaluatorScope): Promise<EvaluatorRelatedEntities>;
  /** The replicas of this evaluator the caller may read. */
  getCopies(input: EvaluatorLineageScope & { actorId: string }): Promise<EvaluatorCopy[]>;
  /** A copy and the evaluator it was copied from. */
  getCopySource(input: EvaluatorLineageScope): Promise<{ copy: Evaluator; source: Evaluator }>;
  /** Recent audit-log history for one evaluator. */
  getHistory(input: EvaluatorLineageScope): Promise<EvaluatorHistoryEntry[]>;

  /**
   * Creates an evaluator, refusing a code evaluator that carries no program. The plan's
   * evaluator cap applies to every caller but `system`.
   */
  create(input: EvaluatorCreateInput): Promise<Evaluator>;
  /** What the plan says about creating one more evaluator, before `create` refuses it. */
  getCreationAllowance(input: { projectId: string }): Promise<EvaluatorCreationAllowance>;
  /** Every shipped evaluator template in gallery order (ADR-265); none with the editor flag off. */
  listTemplates(input: { projectId: string }): Promise<EvaluatorTemplate[]>;
  /** One shipped template. @throws EvaluatorTemplateNotFoundError when none carries the id. */
  getTemplate(input: { templateId: string }): Promise<EvaluatorTemplate>;
  /** An evaluation Langy proposes from a plain description, for the editor to open unsaved. */
  proposeTemplate(input: EvaluatorProposalInput): Promise<EvaluatorProposal>;
  /**
   * Creates any kind of evaluator for the public API; a built-in one runs on the
   * project's resolved default and embeddings models.
   */
  createWithResolvedDefaults(input: {
    projectId: string;
    name: string;
    type?: "evaluator" | "code" | "workflow";
    config: EvaluatorConfig;
    workflowId?: string;
    id?: string;
    failOn?: readonly string[];
    decisionAsks?: DecisionAsks;
    caller?: EvaluatorCaller;
  }): Promise<Evaluator>;
  /**
   * Checks the models a save through a public door names for the first time.
   * @throws ModelShutDownError when a model's provider already shut it down.
   */
  checkModelsForSave(input: EvaluatorModelCheck): Promise<ModelSaveWarning[]>;
  /** Creates an evaluator against models already resolved by the caller. */
  createWithDefaults(input: EvaluatorCreateInput): Promise<Evaluator>;
  /** Updates an evaluator, refusing a code evaluator that carries no program. */
  update(input: EvaluatorUpdateInput): Promise<Evaluator>;
  /** Refuses what `update` would refuse, but for the PII price, and writes nothing. */
  checkUpdate(input: EvaluatorUpdateInput): Promise<void>;
  /** What {@link update} would let the online evaluations that are on cost, refused as it is. */
  previewUpdate(input: EvaluatorUpdateInput): Promise<EvaluatorSpendingPreview>;
  /**
   * Pins a workflow evaluator to the version its workflow publishes now (`workflowVersionId`
   * names it), as a new evaluator version; a later publish leaves it there (ADR-269). Refused
   * when the workflow publishes none, or another version than the one named.
   */
  useWorkflowVersion(
    input: EvaluatorScope & { workflowVersionId?: string; caller?: EvaluatorCaller },
  ): Promise<Evaluator>;
  /** Unpins a workflow evaluator: it follows each version its workflow publishes (ADR-269). */
  followLatestWorkflowVersion(
    input: EvaluatorScope & { caller?: EvaluatorCaller },
  ): Promise<Evaluator>;
  /**
   * Asked by workflow before it publishes a version, which every evaluator with no pin then runs.
   * @throws EvaluatorGuardrailsStoppedError when a gateway guardrail on one could not run it.
   */
  assertWorkflowPublishable(input: EvaluatorWorkflowPublish): Promise<void>;
  /**
   * Asked by workflow before it withdraws its published version: then no run of it is answered, so
   * an evaluator on it stops too, pinned or not.
   * @throws EvaluatorGuardrailsStoppedError when a gateway guardrail checks calls with one.
   */
  assertWorkflowUnpublishable(
    input: Omit<EvaluatorWorkflowPublish, "workflowVersionId">,
  ): Promise<void>;
  /**
   * The workflow version a run of `workflowId` as an evaluator uses: the one `evaluatorId` (else
   * the evaluator found by its workflow) recorded at `version` (the latest when absent), read only
   * when that version ran `workflowId`. `published` when none is recorded.
   */
  resolveWorkflowVersion(input: {
    projectId: string;
    workflowId: string;
    evaluatorId?: string;
    version?: number | null;
  }): Promise<EvaluatorWorkflowRun>;
  /**
   * Keeps a corrected result on the judge as an example it reads before judging, as a new version
   * (ADR-283); the same correction replaces its own. Refused for no judge, or past the limit.
   */
  addJudgeExample(
    input: EvaluatorLineageScope & { example: JudgeExample; caller: EvaluatorCaller },
  ): Promise<JudgeExamplesHeld>;
  /**
   * Brings every judge of the project holding the correction's example in line with it, each as
   * one new version: the answer and note it has now, or no example where it has none or the judge
   * cannot give it. A judge that holds none is left as it is.
   */
  followJudgeExample(input: {
    projectId: string;
    annotationId: string;
    correction: Pick<JudgeExample, "expected" | "note"> | null;
    caller: EvaluatorCaller;
  }): Promise<void>;
  /** Takes the example made from this correction off the judge, as a new version. */
  removeJudgeExample(
    input: EvaluatorLineageScope & { annotationId: string; caller: EvaluatorCaller },
  ): Promise<JudgeExamplesHeld>;
  /** Soft-deletes an evaluator; a labelled one needs `evaluators:deploy` of `caller`. */
  archive(input: EvaluatorScope & { caller?: EvaluatorCaller }): Promise<Evaluator>;
  /** Archives the evaluator and its workflow, and records `lw.evaluator.deleted`. */
  cascadeArchive(
    input: EvaluatorScope & { caller?: EvaluatorCaller },
  ): Promise<EvaluatorCascadeArchive>;
  /** Every version of the evaluator, newest first, with the labels on each. */
  listVersions(input: EvaluatorLineageScope): Promise<EvaluatorVersions>;
  /**
   * The retired type the upgrade moved this evaluator's judge from (ADR-286), at `version` or the
   * latest; a copy answers for its source. None when it was never moved. With `question`, none
   * either unless the upgrade wrote that very question.
   */
  findRetiredTypes(
    input: EvaluatorLineageScope & {
      version?: number | null | undefined;
      question?: string | undefined;
    },
  ): Promise<string[]>;
  /** Saves a whole older version as the latest one, unless the evaluator already is that one. */
  restoreVersion(
    input: RestoreEvaluatorVersionInput & { caller?: EvaluatorCaller },
  ): Promise<EvaluatorVersionRestore>;
  /** What {@link restoreVersion} would let the online evaluations that are on cost. */
  previewRestore(input: RestoreEvaluatorVersionInput): Promise<EvaluatorSpendingPreview>;
  /** Points a deploy label at one of the evaluator's versions. */
  assignLabel(
    input: AssignEvaluatorLabelInput & { caller?: EvaluatorCaller },
  ): Promise<EvaluatorLabel>;
  /** What {@link assignLabel} would move the online evaluations that run this label to. */
  previewLabel(input: AssignEvaluatorLabelInput): Promise<EvaluatorSpendingPreview>;
  removeLabel(input: RemoveEvaluatorLabelInput): Promise<void>;
  /**
   * The evaluator at a label, or the latest when no label is given or it points nowhere (a
   * monitor's pin). `version` names the version it reads; null when the evaluator has none.
   */
  atLabelOrLatest(input: { evaluator: Evaluator; label: string | null }): Promise<Evaluator>;
  /** The evaluator as given, at the version it holds, with the variables that version reads. */
  describeFields(input: { evaluator: Evaluator }): Promise<EvaluatorWithFields>;
  /** Replicates the evaluator, and the workflow backing it, into another project. */
  copy(input: {
    evaluatorId: string;
    projectId: string;
    sourceProjectId: string;
    newEvaluatorId: string;
    actorId: string;
    /**
     * Copying a library evaluator counts against the plan's evaluator cap; an
     * online evaluation's copy brings its evaluator along uncapped, so it passes false.
     */
    shouldCheckEvaluatorCap?: boolean;
  }): Promise<Evaluator>;
  /** Pushes the source evaluator's config onto the replicas the caller may write. */
  pushToCopies(
    input: EvaluatorLineageScope & { copyIds?: string[]; actorId: string },
  ): Promise<EvaluatorPushToCopiesResult>;
  /** Pulls a copy back into line with the evaluator it came from. */
  syncFromSource(
    input: EvaluatorLineageScope & { actorId: string },
  ): Promise<EvaluatorSyncFromSourceResult>;
  /**
   * The platform's own address for one evaluator resource, from the
   * project's slug and an already-resolved path. The REST declaration is
   * static with no request-scoped builder, so the app composes the link.
   */
  platformUrl(input: { projectSlug: string; path: string }): string;
  /**
   * The ids of the traces a check would run on: its required fields present and every
   * precondition passing. `preconditions` is parsed here, as the caller cannot name its schema.
   */
  findTraceIdsPassingPreconditions(input: {
    evaluatorType: string;
    preconditions: unknown;
    traces: readonly Trace[];
  }): Promise<string[]>;
  /**
   * Moves the project's langevals-run evaluators onto LangWatch engines, one system version
   * each, the latest version's labels following it; level-triggered, so a re-run moves nothing.
   * System-only: no route exposes it. Dry run writes nothing.
   */
  moveToEngines(input: EvaluatorEngineMoveInput): Promise<EvaluatorEngineMoveReport>;
}

export const EvaluatorApi = moduleApi<EvaluatorApi>()("evaluator");
