import {
  completeExperimentRunInputSchema,
  experimentDspyStepLookupSchema,
  experimentDspyStepSchema,
  experimentDspyStepsLookupSchema,
  ExperimentDspyStepNotFoundError,
  ExperimentNotFoundError,
  experimentLookupSchema,
  experimentPageInputSchema,
  experimentSlugLookupSchema,
  experimentRunListInputSchema,
  experimentRunLookupSchema,
  experimentRunPageInputSchema,
  experimentRunSlugPageInputSchema,
  experimentRunSummaryListInputSchema,
  findOrCreateWorkflowExperimentInputSchema,
  recordEvaluatorResultInputSchema,
  recordTargetResultInputSchema,
  saveExperimentInputSchema,
  startExperimentRunInputSchema,
  type Experiment,
  type DSPyRunsSummary,
  type ExperimentDspyStep,
  type ExperimentDspyStepLookup,
  type ExperimentDspyStepSummary,
  type ExperimentDspyStepsLookup,
  type ExperimentLookup,
  type ExperimentListKind,
  type ExperimentPage,
  type ExperimentPageInput,
  type ExperimentSlugLookup,
  type ExperimentType,
  type ExperimentRun,
  type ExperimentRunAggregate,
  type ExperimentRunListInput,
  type ExperimentRunLookup,
  type ExperimentRunPageInput,
  type ExperimentRunSlugPageInput,
  type ExperimentRunListingSummary,
  type ExperimentRunSummaryListInput,
  type ExperimentRunWithItems,
  type CompleteExperimentRunInput,
  type FindOrCreateWorkflowExperimentInput,
  type SaveExperimentInput,
  type RecordEvaluatorResultInput,
  type RecordTargetResultInput,
  type StartExperimentRunInput,
  type CommitWorkbenchVersionInput,
  type CreateEvaluationsV3Input,
  type GetWorkbenchStateInput,
  type ListWorkbenchVersionsInput,
  type RestoreWorkbenchVersionInput,
  type RecordWorkbenchRunResultsInput,
  type SaveWorkbenchStateInput,
  type WorkbenchSaveResult,
  type WorkbenchStateView,
  type WorkbenchVersionsPage,
  type ExperimentUsageCount,
} from "@langwatch/experiment-contract";
import { nowInstant, type Instant } from "@langwatch/time";
import type { TraceApi } from "@langwatch/trace-contract";

import {
  type ExperimentExecution,
  UnavailableExperimentExecution,
} from "../features/run/services/experiment-run-command-dispatcher.service.ts";
import { ExperimentRunTraceCostService } from "../features/run/services/experiment-run-trace-cost.service.ts";
import {
  ExperimentWorkbenchReferencesService,
  type ExperimentWorkbenchReferenceServices,
} from "../features/workbench/services/experiment-workbench-references.service.ts";
import {
  ExperimentWorkbenchService,
  NoopExperimentWorkbenchUpdates,
  type ExperimentWorkbenchUpdates,
} from "../features/workbench/services/experiment-workbench.service.ts";
import type { ExperimentDspyRetentionRepository } from "../repositories/experiment-dspy-retention.repository.ts";
import type { ExperimentDspyRepository } from "../repositories/experiment-dspy.repository.ts";
import type { ExperimentRunRepository } from "../repositories/experiment-run.repository.ts";
import {
  ArchivedExperimentWriteError,
  type EvaluationsListPageQuery,
  type ExperimentRepository,
} from "../repositories/experiment.repository.ts";
import { isPostgresUniqueConflict } from "../rules/postgres-unique-conflict.rules.ts";
import { ExperimentSlugService } from "./experiment-slug.service.ts";

type ExperimentServiceOptions = {
  repository: ExperimentRepository;
  runRepository: ExperimentRunRepository;
  dspyRepository: ExperimentDspyRepository;
  /** The tenant's DSPy retention, which a written step is stamped with. */
  dspyRetention: ExperimentDspyRetentionRepository;
  /** Refuses by name where the runtime composes no Eventing pipeline. */
  execution?: ExperimentExecution;
  slugify: (value: string) => string;
  newId: () => string;
  now?: () => Instant;
  references: ExperimentWorkbenchReferenceServices;
  /** Drops workbench update notices where no live update transport is composed. */
  updates?: ExperimentWorkbenchUpdates;
  /** Prices a run's unpriced target rows from their traces' settled cost. */
  traces: Pick<TraceApi, "findTraceCosts">;
};

/**
 * The experiment feature's persistence-and-orchestration service: the full
 * surface `ExperimentModule` forwards from, plus peer compositions calling it
 * directly. Folded out of contract per ADR-133 (the flagged "contract-service" shape).
 */
export class ExperimentService {
  static create(options: ExperimentServiceOptions): ExperimentService {
    return new ExperimentService(options);
  }

  private readonly execution: ExperimentExecution;
  private readonly updates: ExperimentWorkbenchUpdates;
  private readonly slugs: ExperimentSlugService;
  private readonly workbenchReferences: ExperimentWorkbenchReferencesService;
  private readonly runTraceCosts: ExperimentRunTraceCostService;
  readonly workbench: ExperimentWorkbenchService;

  private constructor(private readonly options: ExperimentServiceOptions) {
    this.execution = options.execution ?? UnavailableExperimentExecution.create();
    this.updates = options.updates ?? NoopExperimentWorkbenchUpdates.create();
    this.runTraceCosts = ExperimentRunTraceCostService.create({ traces: options.traces });
    this.slugs = ExperimentSlugService.create({
      repository: options.repository,
      newId: options.newId,
    });
    this.workbenchReferences = ExperimentWorkbenchReferencesService.create({
      references: options.references,
    });
    this.workbench = ExperimentWorkbenchService.create({
      repository: options.repository,
      newId: options.newId,
      updates: this.updates,
      slugs: this.slugs,
      references: this.workbenchReferences,
      draftNames: { findNextDraftName: (input) => this.findNextDraftName(input) },
    });
  }

  countUsage(input: {
    projectIds: readonly string[];
    since?: number;
  }): Promise<ExperimentUsageCount> {
    return this.options.repository.countUsage(input);
  }

  async getById(input: ExperimentLookup): Promise<Experiment> {
    const lookup = experimentLookupSchema.parse(input);
    const experiment = await this.options.repository.findById(lookup);
    if (!experiment) {
      throw new ExperimentNotFoundError(lookup.id);
    }

    return experiment;
  }

  async getBySlug(input: ExperimentSlugLookup): Promise<Experiment> {
    const lookup = experimentSlugLookupSchema.parse(input);
    const experiment = await this.options.repository.findBySlug(lookup);
    if (!experiment) {
      throw new ExperimentNotFoundError(lookup.slug);
    }

    return experiment;
  }

  getBySlugOrId(input: { projectId: string; slugOrId: string }): Promise<Experiment> {
    return this.options.repository.findBySlugOrId(input);
  }

  async findById(input: ExperimentLookup): Promise<Experiment | null> {
    return this.options.repository.findById(experimentLookupSchema.parse(input));
  }

  async findBySlug(input: ExperimentSlugLookup): Promise<Experiment | null> {
    return this.options.repository.findBySlug(experimentSlugLookupSchema.parse(input));
  }

  async findBySlugAndType(
    input: ExperimentSlugLookup & { type: ExperimentType },
  ): Promise<Experiment | null> {
    const lookup = experimentSlugLookupSchema.parse(input);

    return this.options.repository.findBySlug({
      ...lookup,
      type: input.type,
    });
  }

  async list(input: { projectId: string }): Promise<Experiment[]> {
    return this.options.repository.findAll(input);
  }

  async getPage(input: ExperimentPageInput): Promise<ExperimentPage> {
    const query = experimentPageInputSchema.parse(input);
    const skip = (query.page - 1) * query.pageSize;
    const [experiments, totalHits] = await Promise.all([
      this.options.repository.findPage({
        projectId: query.projectId,
        skip,
        take: query.pageSize,
      }),
      this.options.repository.count({ projectId: query.projectId }),
    ]);

    return { experiments, totalHits };
  }

  /** One page of the evaluations list, narrowed in storage before the page is cut. */
  listEvaluationsPage(input: EvaluationsListPageQuery): Promise<ExperimentPage> {
    return this.options.repository.findEvaluationsListPage(input);
  }

  /**
   * The list's project/search/kind filter set as ids, before status filtering or paging. The
   * status path reads run summaries for these ids only, so the run-history scan follows the
   * page's own name/kind filters instead of the whole project.
   */
  listEvaluationsCandidateIds(input: {
    projectId: string;
    search?: string | undefined;
    kinds?: readonly ExperimentListKind[] | undefined;
  }): Promise<string[]> {
    return this.options.repository.findEvaluationsListCandidateIds(input);
  }

  async findLatest(input: { projectId: string }): Promise<Experiment | null> {
    return this.options.repository.findLatest(input);
  }

  async findIdBySlug(input: ExperimentSlugLookup): Promise<{ id: string; slug: string } | null> {
    return this.options.repository.findIdBySlug(experimentSlugLookupSchema.parse(input));
  }

  async isActive(input: ExperimentLookup): Promise<boolean> {
    return (await this.findById(input)) !== null;
  }

  async save(input: SaveExperimentInput): Promise<Experiment> {
    const command = saveExperimentInputSchema.parse(input);
    const state = await this.options.repository.findRowState(command);
    if (state?.archived) {
      throw new ExperimentNotFoundError(command.id);
    }

    const slug =
      command.slugMode === "preserve-existing" && state
        ? state.slug
        : await this.slugs.generateUnique({
            baseSlug: command.requestedSlug,
            projectId: command.projectId,
            excludeExperimentId: state ? command.id : undefined,
          });

    try {
      return await this.options.repository.saveActive({ ...command, slug });
    } catch (error) {
      if (error instanceof ArchivedExperimentWriteError) {
        throw new ExperimentNotFoundError(command.id, { reasons: [error] });
      }

      if (!isPostgresUniqueConflict(error)) {
        throw error;
      }

      const retrySlug = await this.slugs.generateUnique({
        baseSlug: command.requestedSlug,
        projectId: command.projectId,
        excludeExperimentId: command.id,
      });

      return this.options.repository.saveActive({
        ...command,
        slug: retrySlug,
      });
    }
  }

  async findOrCreateForWorkflow(
    input: FindOrCreateWorkflowExperimentInput,
  ): Promise<{ id: string; slug: string }> {
    const command = findOrCreateWorkflowExperimentInputSchema.parse(input);
    const existing = await this.options.repository.findForWorkflow({
      projectId: command.projectId,
      workflowId: command.workflowId,
    });
    if (existing) {
      const refreshed = await this.options.repository.updateWorkbenchState({
        projectId: command.projectId,
        id: existing.id,
        workbenchState: command.workbenchState,
      });
      // An open workbench would otherwise sit on the old state until its next focus probe.
      await this.updates.publish({
        projectId: command.projectId,
        experimentId: existing.id,
        slug: existing.slug,
        version: refreshed.version,
        actorLabel: "api",
      });

      return { id: existing.id, slug: existing.slug };
    }

    const experiment = await this.save({
      id: `experiment_${command.workflowId}`,
      projectId: command.projectId,
      name: command.name,
      type: "EVALUATIONS_V3",
      requestedSlug: this.options.slugify(command.name) || "workflow-evaluation",
      slugMode: "deduplicate",
      workflowId: command.workflowId,
      workbenchState: command.workbenchState,
    });

    return { id: experiment.id, slug: experiment.slug };
  }

  async findNextDraftName(input: { projectId: string }): Promise<string> {
    const [drafts, existingSlugs] = await Promise.all([
      this.options.repository.findDraftNames(input),
      this.options.repository.findAllSlugs(input),
    ]);
    const slugs = new Set(existingSlugs);
    let index = drafts.length + 1;
    const maximum = index + 1_000;
    while (index < maximum) {
      const name = `Draft Evaluation (${index})`;
      if (!slugs.has(this.options.slugify(name))) {
        return name;
      }

      index += 1;
    }

    return `Draft Evaluation (${this.options.newId()})`;
  }

  // Arrow instance property, not a prototype method: a test asserts on
  // `experiments.archive` (a fixture built from this class's public shape)
  // without calling it, which is unsafe against a method-shorthand member.
  // ExperimentService is never subclassed and nothing enumerates its
  // instances, so the conversion is safe.
  archive = async (input: ExperimentLookup): Promise<{ success: true }> => {
    const command = experimentLookupSchema.parse(input);
    const state = await this.options.repository.findRowState(command);
    if (!state) {
      throw new ExperimentNotFoundError(command.id);
    }

    await this.options.repository.archiveActive({
      ...command,
      archivedSlug: `${state.slug}-archived-${this.options.newId()}`,
      archivedAt: this.options.now?.() ?? nowInstant(),
    });

    return { success: true };
  };

  async startExperimentRun(input: StartExperimentRunInput): Promise<void> {
    await this.execution.startExperimentRun(startExperimentRunInputSchema.parse(input));
  }

  async recordTargetResult(input: RecordTargetResultInput): Promise<void> {
    await this.execution.recordTargetResult(recordTargetResultInputSchema.parse(input));
  }

  async recordEvaluatorResult(input: RecordEvaluatorResultInput): Promise<void> {
    await this.execution.recordEvaluatorResult(recordEvaluatorResultInputSchema.parse(input));
  }

  async completeExperimentRun(input: CompleteExperimentRunInput): Promise<void> {
    await this.execution.completeExperimentRun(completeExperimentRunInputSchema.parse(input));
  }

  async upsertDspyStep(input: ExperimentDspyStep): Promise<void> {
    await this.options.dspyRepository.upsert({
      step: experimentDspyStepSchema.parse(input),
      retention: this.options.dspyRetention,
    });
  }

  async listDspySteps(input: ExperimentDspyStepsLookup): Promise<ExperimentDspyStepSummary[]> {
    return this.options.dspyRepository.findAll(experimentDspyStepsLookupSchema.parse(input));
  }

  async listDspyRuns(input: ExperimentDspyStepsLookup): Promise<DSPyRunsSummary[]> {
    const steps = await this.listDspySteps(input);
    const versionIds = steps.flatMap((step) =>
      step.workflowVersionId ? [step.workflowVersionId] : [],
    );
    const versions = await this.options.runRepository.findWorkflowVersions(
      input.tenantId,
      versionIds,
    );
    const stepsByRun = new Map<string, ExperimentDspyStepSummary[]>();
    for (const step of steps) {
      const runSteps = stepsByRun.get(step.runId) ?? [];
      runSteps.push(step);
      stepsByRun.set(step.runId, runSteps);
    }

    return Array.from(stepsByRun, ([runId, runSteps]) => {
      const versionId = runSteps.find((step) => step.workflowVersionId)?.workflowVersionId;

      return {
        runId,
        workflow_version: versionId ? versions[versionId] : void 0,
        steps: runSteps
          .map((step) => ({
            run_id: step.runId,
            index: step.stepIndex,
            score: step.score,
            label: step.label,
            optimizer: { name: step.optimizerName },
            llm_calls_summary: {
              total: step.llmCallsTotal,
              total_tokens: step.llmCallsTotalTokens,
              total_cost: step.llmCallsTotalCost,
            },
            timestamps: { created_at: step.createdAt },
          }))
          .toSorted((a, b) => a.timestamps.created_at - b.timestamps.created_at),
        created_at: Math.min(...runSteps.map((step) => step.createdAt)),
      };
    }).toSorted((a, b) => b.created_at - a.created_at);
  }

  async getDspyStep(input: ExperimentDspyStepLookup): Promise<ExperimentDspyStep> {
    const lookup = experimentDspyStepLookupSchema.parse(input);
    const value = await this.options.dspyRepository.findStep(lookup);
    if (!value) {
      throw new ExperimentDspyStepNotFoundError(
        `${lookup.tenantId}/${lookup.experimentId}/${lookup.runId}/${lookup.stepIndex}`,
      );
    }

    return value;
  }

  getWorkbenchState(input: GetWorkbenchStateInput): Promise<WorkbenchStateView> {
    return this.workbench.getWorkbenchState(input);
  }

  // Arrow instance properties, not prototype methods: same reason as
  // `archive` above.
  saveWorkbenchState = (input: SaveWorkbenchStateInput): Promise<WorkbenchSaveResult> => {
    return this.workbench.saveWorkbenchState(input);
  };

  createEvaluationsV3 = (input: CreateEvaluationsV3Input): Promise<WorkbenchSaveResult> => {
    return this.workbench.createEvaluationsV3(input);
  };

  commitWorkbenchVersion = (input: CommitWorkbenchVersionInput): Promise<WorkbenchSaveResult> => {
    return this.workbench.commitWorkbenchVersion(input);
  };

  listWorkbenchVersions(input: ListWorkbenchVersionsInput): Promise<WorkbenchVersionsPage> {
    return this.workbench.listWorkbenchVersions(input);
  }

  restoreWorkbenchVersion = (input: RestoreWorkbenchVersionInput): Promise<WorkbenchSaveResult> => {
    return this.workbench.restoreWorkbenchVersion(input);
  };

  recordWorkbenchRunResults(input: RecordWorkbenchRunResultsInput): Promise<WorkbenchSaveResult> {
    return this.workbench.recordWorkbenchRunResults(input);
  }

  listRuns(input: ExperimentRunListInput): Promise<Record<string, ExperimentRun[]>> {
    return this.options.runRepository.findAll(experimentRunListInputSchema.parse(input));
  }

  listRunSummaries(
    input: ExperimentRunSummaryListInput,
  ): Promise<Record<string, ExperimentRunListingSummary>> {
    return this.options.runRepository.findSummaries(
      experimentRunSummaryListInputSchema.parse(input),
    );
  }

  getRunAggregates = (
    input: ExperimentRunListInput,
  ): Promise<Record<string, ExperimentRunAggregate>> => {
    return this.options.runRepository.findAggregates(experimentRunListInputSchema.parse(input));
  };

  getRunsPage(
    input: ExperimentRunPageInput,
  ): Promise<{ runs: ExperimentRun[]; totalHits: number }> {
    return this.options.runRepository.listPage(experimentRunPageInputSchema.parse(input));
  }

  async findRun(input: ExperimentRunLookup): Promise<ExperimentRunWithItems | null> {
    const run = await this.options.runRepository.findRun(experimentRunLookupSchema.parse(input));
    return run ? this.runTraceCosts.priceRows(run) : null;
  }

  async getRunsPageBySlug(input: ExperimentRunSlugPageInput): Promise<{
    experiment: { id: string; slug: string };
    runs: ExperimentRun[];
    totalHits: number;
  }> {
    const query = experimentRunSlugPageInputSchema.parse(input);
    const experiment = await this.findIdBySlug({
      projectId: query.projectId,
      slug: query.experimentSlug,
    });
    if (!experiment) {
      throw new ExperimentNotFoundError(query.experimentSlug);
    }

    const page = await this.getRunsPage({
      projectId: query.projectId,
      experimentId: experiment.id,
      page: query.page,
      pageSize: query.pageSize,
    });

    return { experiment, ...page };
  }
}
