import type { EvaluatorPromptTagCounts } from "@langwatch/evaluator-contract";
import type { ModelSaveWarning } from "@langwatch/model-provider-contract";
import { moduleApi } from "@langwatch/module";

import type { MonitorQueryDefaults } from "./monitor-default-query.ts";
import type { MonitorMoveInput, MonitorMoveReport } from "./monitor-move.ts";
import type {
  MonitorBatchSchedule,
  MonitorPlace,
  MonitorDescribeQueryInput,
  MonitorLevelInput,
  MonitorQueryDescription,
  MonitorQueryRewrite,
  MonitorRewriteQueryInput,
  MonitorStoredQuerySetting,
} from "./monitor-query.ts";
import type {
  MonitorAppliedTemplates,
  MonitorApplyTemplatesInput,
  MonitorTemplateSpanNames,
  MonitorTemplatesPreview,
} from "./monitor-template.ts";
import type { MonitorPiiCheckTerms } from "./monitor-trpc.schemas.ts";
import type {
  EnabledGuardrailMonitor,
  Monitor,
  MonitorCopyInput,
  MonitorCreateInput,
  MonitorEnabledGuardrailInput,
  MonitorExperimentUpsertInput,
  MonitorIdInput,
  MonitorNameAvailabilityInput,
  MonitorPatchInput,
  MonitorRunningEvaluator,
  MonitorSpendingAsker,
  MonitorSpendingPreview,
  MonitorReplicationInput,
  MonitorSummary,
  MonitorToggleInput,
  MonitorUpdateInput,
  MonitorWithEvaluator,
  MonitorsOfEvaluatorInput,
} from "./monitor.ts";

/** How many monitors of one project name one model in their own settings. */
export type MonitorModelCount = Readonly<{
  model: string;
  projectId: string;
  monitors: number;
}>;

/** Models, and the evaluators a caller knows run one of them. */
export type MonitorModelRunQuery = Readonly<{
  models: readonly string[];
  evaluatorIds: readonly string[];
}>;

export type MonitorPromptConditionsQuery = Readonly<{
  afterMonitorId?: string;
  limit?: number;
}>;

/** One monitor that runs a judge on its own settings, and the `{% %}` tags they hold. */
export type MonitorPromptConditions = Readonly<{
  projectId: string;
  monitorId: string;
  enabled: boolean;
  tags: EvaluatorPromptTagCounts;
}>;

/** An enabled monitor that runs one of the asked models, or one of the asked evaluators. */
export type MonitorModelRun = Readonly<{
  monitorId: string;
  name: string;
  /** Whether it judges the rows of a query, which gives it a page of its own. */
  hasQuery: boolean;
  projectId: string;
  evaluatorId: string | null;
  /** The deploy label it runs its evaluator at; null runs the latest. */
  evaluatorLabel: string | null;
  /** False for an online evaluation, true for a guardrail a call asks for. */
  isGuardrail: boolean;
  /** Whether it runs its own settings, and not its saved evaluator's. */
  isOnOwnSettings: boolean;
  /** The asked models its own settings run; empty when its saved evaluator's settings apply. */
  ownModels: readonly string[];
}>;

/**
 * What the install-wide usage report counts here (ADR-156, section 10): how
 * many monitors were made, since `since` where one is given, and when the
 * first was. Times are epoch milliseconds.
 */
export interface MonitorUsageCount {
  readonly monitors: number;
  readonly firstMonitorAt?: number;
}

/** An enabled, per-message evaluation that runs after another, and its place in its chain. */
export interface MonitorDependent {
  readonly monitor: MonitorWithEvaluator;
  /** 1 runs after nothing; null when the evaluations it runs after loop (ADR-254). */
  readonly chainPlace: number | null;
}

/** The parameters a save writes, and the monitor they go to. */
export type MonitorModelCheck = Readonly<{
  projectId: string;
  /** The monitor an update changes; absent on a create. */
  id?: string;
  parameters: unknown;
}>;

export interface MonitorApi {
  /** Every monitor configured on the project, with its evaluator. */
  list(input: { projectId: string }): Promise<MonitorWithEvaluator[]>;
  /** One monitor. Throws `MonitorNotFoundError` when the project has none. */
  getById(input: MonitorIdInput): Promise<MonitorWithEvaluator>;
  /**
   * Every monitor as a reader of the project sees it: the query fields only where the project has
   * release_online_evaluations_editor, and always the stored level (ADR-235 decision 5).
   */
  listForReaders(input: { projectId: string }): Promise<MonitorWithEvaluator[]>;
  /** {@link getById} as a reader sees it, the same way. */
  getForReaders(input: MonitorIdInput): Promise<MonitorWithEvaluator>;
  /** Stored query settings this release cannot read, which {@link list} shows as unset. */
  findUnreadableQuerySettings(input: MonitorIdInput): Promise<MonitorStoredQuerySetting[]>;
  /**
   * A draft query changed as asked in plain words, on the project's own model. A query the check
   * refuses is answered as its issues, never as a query.
   * @throws AiCallFailedError, ModelNotConfiguredError when the project's model cannot answer.
   */
  rewriteQuery(input: MonitorRewriteQueryInput): Promise<MonitorQueryRewrite>;
  /** A draft query's match plan, or the issues that keep it from being saved (ADR-235). */
  describeQuery(input: MonitorDescribeQueryInput): Promise<MonitorQueryDescription>;
  /** The query and end rule a new online evaluation starts with, and whether it can carry them. */
  getQueryDefaults(input: {
    projectId: string;
    level: MonitorLevelInput;
    /** Also answers what this evaluator reads; throws `EvaluatorNotFoundError` when none has it. */
    evaluatorId?: string | undefined;
  }): Promise<MonitorQueryDefaults>;
  /**
   * Turns evaluator templates on, an evaluator and an online evaluation each, after checking
   * every one can be made (ADR-265).
   * @throws MonitorTemplatesNotEnabledError without release_online_evaluations_editor.
   * @throws MonitorTemplateNeedsSpanError when a template naming a span is sent without one.
   */
  applyTemplates(input: MonitorApplyTemplatesInput): Promise<MonitorAppliedTemplates>;
  /** What {@link applyTemplates} would turn on, after the same checks and the same refusals. */
  previewTemplates(input: MonitorApplyTemplatesInput): Promise<MonitorTemplatesPreview>;
  /** The tool span names the project sent in the last 7 days, most sent first. */
  findTemplateSpanNames(input: { projectId: string }): Promise<MonitorTemplateSpanNames>;
  /** Whether the price of the project's PII checks is accepted, and whether they are paused. */
  getPiiCheckTerms(input: {
    projectId: string;
    /** Reads both amounts as null without `cost:view`. */
    viewer: Readonly<{ id: string }>;
  }): Promise<MonitorPiiCheckTerms>;
  /** Refused with `pii_checks_price_admin_only` for anyone but an organization admin. */
  acceptPiiChecksPrice(input: { projectId: string; userId: string }): Promise<void>;
  /** One monitor, or `undefined` when the project has none. */
  findById(input: MonitorIdInput): Promise<MonitorWithEvaluator | undefined>;
  /** The project's monitor carrying this slug, or none. */
  findBySlug(input: { projectId: string; slug: string }): Promise<MonitorWithEvaluator[]>;
  /** The project's monitors that run one evaluator, by id and name. */
  findByEvaluator(input: MonitorsOfEvaluatorInput): Promise<{ id: string; name: string }[]>;
  /** The guardrails that run one evaluator, on or off, each with the version it runs. */
  findGuardrailsByEvaluator(input: MonitorsOfEvaluatorInput): Promise<MonitorWithEvaluator[]>;
  isNameAvailable(input: MonitorNameAvailabilityInput): Promise<{ available: boolean }>;
  /**
   * Checks the models a save through a public door names for the first time.
   * @throws ModelShutDownError when a model's provider already shut it down.
   */
  checkModelsForSave(input: MonitorModelCheck): Promise<ModelSaveWarning[]>;
  /** Refuses, before anything is written, a check type or settings no run can use. */
  create(input: MonitorCreateInput): Promise<Monitor>;
  /** What {@link create} would switch on, after the same checks and the same refusals. */
  previewCreate(
    input: MonitorCreateInput,
    by: MonitorSpendingAsker,
  ): Promise<MonitorSpendingPreview>;
  update(input: MonitorUpdateInput): Promise<Monitor>;
  /**
   * Applies a partial change, keeping every field the caller did not mention. A query sent with
   * a `revision` resumes a monitor that paused itself, as saving its settings does.
   * @throws MonitorChangedError when `revision` is sent and the monitor was written since.
   */
  patch(input: MonitorPatchInput): Promise<Monitor>;
  /** What a patch would switch on or let cost more, refused as {@link patch} refuses it. */
  previewPatch(input: MonitorPatchInput, by: MonitorSpendingAsker): Promise<MonitorSpendingPreview>;
  /** What {@link toggle} would switch on when it enables. */
  previewEnable(input: MonitorIdInput, by: MonitorSpendingAsker): Promise<MonitorSpendingPreview>;
  /** The monitors that are on and run this evaluator, for whoever asks before it changes. */
  findRunningByEvaluator(input: MonitorsOfEvaluatorInput): Promise<MonitorRunningEvaluator[]>;
  upsertForExperiment(input: MonitorExperimentUpsertInput): Promise<Monitor>;
  toggle(input: MonitorToggleInput): Promise<{ success: true }>;
  delete(input: MonitorIdInput): Promise<{ success: true }>;
  getEnabledOnMessageMonitors(projectId: string): Promise<MonitorSummary[]>;
  /**
   * Every enabled, per-message batch evaluation with a query and a readable schedule, across
   * projects, oldest id first, for the batch clock (ADR-261).
   */
  listBatchSchedules(input: { afterId?: string; limit: number }): Promise<MonitorBatchSchedule[]>;
  /** Every enabled evaluation of arriving traces, across projects, by id, for the daily checks. */
  listOnMessageMonitors(input: { afterId?: string; limit: number }): Promise<MonitorPlace[]>;
  /** The enabled per-message evaluations whose query reads this one's result (ADR-254). */
  findDependents(input: MonitorIdInput): Promise<MonitorDependent[]>;
  listEnabledGuardrailMonitors(
    input: MonitorEnabledGuardrailInput,
  ): Promise<EnabledGuardrailMonitor[]>;
  getAllByIds(input: { monitorIds: string[]; projectId: string }): Promise<Monitor[]>;
  deleteForExperiment(input: { projectId: string; experimentId: string }): Promise<void>;
  /** Copies the configuration into another project, evaluator and all. */
  copy(input: MonitorCopyInput): Promise<Monitor>;
  /** The copy itself, once the evaluator (if any) already exists in the target. */
  replicate(input: MonitorReplicationInput): Promise<Monitor>;
  /** The platform address for a monitor resource. */
  platformUrl(input: { projectSlug: string; path: string }): string;
  /** The usage report's figures (ADR-156, section 10). */
  countUsage(input: { projectIds: readonly string[]; since?: number }): Promise<MonitorUsageCount>;
  /**
   * The upgrade's move of an organization's online evaluations onto queries and engines; system
   * only, no route. A dry run writes nothing and reports what it would do.
   */
  moveToQueries(input: MonitorMoveInput): Promise<MonitorMoveReport>;
  /** Monitors with no saved evaluator whose own settings name a model, in every project. */
  countByOwnModel(input: { models: readonly string[] }): Promise<MonitorModelCount[]>;
  /** Enabled monitors on the models or the evaluators, in every project, oldest first (staff). */
  findEnabledOnModels(input: MonitorModelRunQuery): Promise<MonitorModelRun[]>;
  /** Monitors whose own judge prompt holds `{% %}` tags, in every project, by id (staff). */
  findPromptConditions(input: MonitorPromptConditionsQuery): Promise<MonitorPromptConditions[]>;
}

export const MonitorApi = moduleApi<MonitorApi>()("monitor");
