/**
 * A workbench run as the `/api/experiments` doors drive it: a saved run started
 * or streamed by slug, a browser run streamed from the posted setup, and the
 * reads a CI job polls. Refusals main published as `{ error }` stay answers.
 */
import {
  ExperimentNotFoundError,
  ExperimentRunLoopUnavailableError,
  ExperimentRunNotFoundError as RunNotFoundError,
  generateHumanReadableId,
  runsSavedDataset,
  type ExperimentRunWithItems,
  type RunResultsRequest,
  type RunStatusAnswer,
  type RunsPageAnswer,
  type RunsPageRequest,
  type SavedRunAnswer,
  type SavedRunRequest,
  type WorkbenchRunAnswer,
  type executionRequestSchema,
} from "@langwatch/experiment-contract";
import { HandledError } from "@langwatch/handled-error";
import { createLogger } from "@langwatch/observability";
import { deriveRunActor } from "@langwatch/scenario-contract";
import { nowInstant } from "@langwatch/time";
import type { z } from "zod";

import type {
  ExperimentRunProgressState,
  ExperimentRunStartRecord,
} from "../../../repositories/experiment-run-fold.repository.ts";
import type { ExperimentRunRefusal } from "../../../rules/experiment-run-availability.rules.ts";
import { getRunUrl } from "../../../rules/experiment-run-url.rules.ts";
import { workbenchActorFrom } from "../../../rules/experiment-workbench-actor.rules.ts";
import { workbenchRunState } from "../../../rules/experiment-workbench-run-state.rules.ts";
import { ExperimentExecutionDataService } from "../../../services/experiment-execution-data.service.ts";
import type { ExperimentService } from "../../../services/experiment.service.ts";
import { ExperimentRunPlanService } from "../../run/services/experiment-run-plan.service.ts";
import { ExperimentSavedRunPreparationService } from "./experiment-saved-run-preparation.service.ts";
import type { ExperimentWorkbenchObserver } from "./experiment-workbench-observer.service.ts";
import {
  ExperimentWorkbenchPipelineRunService,
  type PipelineRunStart,
  type WorkbenchRunPipeline,
} from "./experiment-workbench-pipeline-run.service.ts";

const logger = createLogger("langwatch:experiments-v3");

export type WorkbenchExecutionRequest = z.infer<typeof executionRequestSchema>;

type WorkbenchRunDeps = {
  experiments: ExperimentService;
  observer: ExperimentWorkbenchObserver;
  /** Absent where a suite builds no run pipeline; a pipeline run is then refused by name. */
  runs?: WorkbenchRunPipeline;
};

export class ExperimentWorkbenchRunService {
  private readonly experiments: ExperimentService;
  private readonly observer: ExperimentWorkbenchObserver;
  private readonly runs: WorkbenchRunPipeline | undefined;

  private constructor(deps: WorkbenchRunDeps) {
    this.experiments = deps.experiments;
    this.observer = deps.observer;
    this.runs = deps.runs;
  }

  static create(deps: WorkbenchRunDeps): ExperimentWorkbenchRunService {
    return new ExperimentWorkbenchRunService(deps);
  }

  /** `POST /:slug/run`: a polled run by default, a streamed one when the caller accepts events. */
  async startSavedRun(input: SavedRunRequest): Promise<SavedRunAnswer> {
    const { projectId, slug } = input;
    const saved = await ExperimentSavedRunPreparationService.create({
      experiments: this.experiments,
    }).prepare({ input, runs: this.#pipeline() });

    logger.info(
      { projectId, slug, isSSE: input.acceptsEvents, rowCount: saved.data.datasetRows.length },
      "Starting CI/CD experiment execution",
    );

    // The refusal a process without Redis or a public address owes, as before the pipeline.
    const runs = this.#startable();
    const runId = generateHumanReadableId();
    const concurrency = await runs.concurrency.resolve({
      projectId,
      runId,
      requested: saved.runInputs.concurrency,
    });
    const savedRun = (options: { persistResults: boolean; runUrl?: string }): PipelineRunStart => {
      const plan = ExperimentRunPlanService.create().buildPlan({
        request: {
          state: saved.state,
          scope: saved.scope,
          ...(saved.seedTargetOutputs ? { seedTargetOutputs: saved.seedTargetOutputs } : {}),
        },
        data: saved.data,
        concurrency,
        ...(saved.repeat ? { repeat: saved.repeat } : {}),
        origin: "saved",
        actor: workbenchActorFrom({ credential: input.credential }),
        experimentSlug: slug,
        ...(saved.boardRowIndices ? { boardRowIndices: saved.boardRowIndices } : {}),
        ...options,
      });
      return {
        start: this.#runsOn().startOf({
          projectId,
          runId,
          experimentId: saved.experimentId,
          plan,
          state: saved.state,
          data: saved.data,
        }),
        // The person behind a key; a personal agent refuses a key that names nobody, as main did.
        actor: deriveRunActor({
          userId: input.credential.kind === "legacyProjectKey" ? null : input.credential.userId,
          surfaceHeader: null,
        }),
        data: saved.data,
        state: saved.state,
        carriedOverCells: saved.carriedOverCells,
        reportContext: { projectId, slug },
      };
    };

    const built = (options: { persistResults: boolean; runUrl?: string }) =>
      this.#builtOrReleased({ build: () => savedRun(options), projectId, runId });

    // A stream never wrote the board; a polled run of the saved dataset fills the cells it shows.
    if (input.acceptsEvents) {
      return {
        kind: "streaming",
        events: this.#runsOn().streamRun(await built({ persistResults: false })),
      };
    }
    const runUrl = this.#runUrl({ projectSlug: input.projectSlug, slug, runId });
    const persistResults = !saved.repeat && runsSavedDataset(saved.runInputs);
    const run = await built({ persistResults, runUrl });
    await this.#runsOn().startRun(run);

    return {
      kind: "started",
      runId,
      status: "running",
      total: run.start.total,
      ...(run.start.plan ? { concurrency: run.start.plan.concurrency } : {}),
      runUrl,
    };
  }

  /**
   * A run that cannot even be built gives its claim back; once built, `startRun` and `streamRun`
   * release it themselves if the start command is never sent.
   */
  async #builtOrReleased(input: {
    build: () => PipelineRunStart;
    projectId: string;
    runId: string;
  }): Promise<PipelineRunStart> {
    try {
      return input.build();
    } catch (error) {
      await this.#startable().concurrency.release({
        projectId: input.projectId,
        runId: input.runId,
      });
      throw error;
    }
  }

  /** `POST /execute`: the browser's run, planned here and executed by the worker's run pipeline. */
  async executeWorkbenchRun(
    input: WorkbenchExecutionRequest,
    by: Readonly<{ id: string }>,
  ): Promise<WorkbenchRunAnswer> {
    const { projectId } = input;

    logger.info({ projectId, scope: input.scope }, "Starting experiment execution");

    // The refusal a process without Redis or a public address owes, as before the pipeline.
    const runs = this.#startable();

    // The page runs the rows it shows; a pinned version is for runs from the API, CI or an SDK.
    const dataResult = await ExperimentExecutionDataService.create().loadExecutionData({
      projectId,
      dataset: { ...input.dataset, datasetVersion: null },
      targets: input.targets,
      evaluators: input.evaluators,
      services: runs.services,
      inputs: {
        data: input.data,
        datasetId: input.dataset_id,
        parameters: input.parameters,
        by: { kind: "user", id: by.id },
      },
    });
    const state = workbenchRunState(input);

    const experimentId = input.experimentId ?? "";
    const runId = generateHumanReadableId();
    const { concurrency: requested } = input;
    const concurrency = await runs.concurrency.resolve({ projectId, runId, requested });
    const run = await this.#builtOrReleased({
      projectId,
      runId,
      build: () => {
        const plan = ExperimentRunPlanService.create().buildPlan({
          request: {
            state,
            scope: input.scope,
            ...(input.seedTargetOutputs ? { seedTargetOutputs: input.seedTargetOutputs } : {}),
          },
          data: dataResult,
          concurrency,
          origin: "workbench",
          // The page saves these cells too; the server writes them so the board outlives the tab.
          persistResults:
            experimentId !== "" &&
            runsSavedDataset({
              ...(input.data !== undefined ? { data: input.data } : {}),
              ...(input.dataset_id !== undefined ? { dataset_id: input.dataset_id } : {}),
              ...(input.parameters !== undefined ? { parameters: input.parameters } : {}),
            }),
          actor: { userId: by.id, label: "user" },
          ...(input.experimentSlug !== undefined ? { experimentSlug: input.experimentSlug } : {}),
        });

        return {
          start: this.#runsOn().startOf({
            projectId,
            runId,
            experimentId,
            plan,
            state,
            data: dataResult,
          }),
          actor: { id: by.id, label: "user" },
          data: dataResult,
          state,
          carriedOverCells: input.carriedOverCells ?? [],
          reportContext: { projectId },
          ran: {
            userId: by.id,
            projectId,
            experimentId: input.experimentId,
            isFullRun: input.scope.type === "full",
          },
        };
      },
    });
    return { kind: "streaming", events: this.#runsOn().streamRun(run) };
  }

  /** `GET /runs`: one page of an experiment's runs, newest first. */
  async listRunsPage(input: RunsPageRequest): Promise<RunsPageAnswer> {
    const { experimentSlug } = input;
    if (!experimentSlug) {
      return { status: 400, body: { error: "experimentSlug query parameter is required" } };
    }

    const pageSize = pageSizeOf(input.pageSize);
    const page = input.page ?? 1;

    const { experiment, runs, totalHits } = await this.experiments
      .getRunsPageBySlug({ projectId: input.projectId, experimentSlug, page, pageSize })
      .catch((error: unknown) => {
        if (HandledError.isHandled(error) && error.code === "experiment_not_found") {
          throw new ExperimentNotFoundError(experimentSlug);
        }
        throw error;
      });

    const offset = (page - 1) * pageSize;

    return {
      status: 200,
      body: {
        experimentId: experiment.id,
        experimentSlug: experiment.slug,
        runs,
        pagination: { page, pageSize, totalHits, hasMore: offset + runs.length < totalHits },
      },
    };
  }

  /** `GET /runs/:runId`: progress while going, a summary or failure code once finished. */
  async pollRun(input: { projectId: string; runId: string }): Promise<RunStatusAnswer> {
    const { runId } = input;

    const runState = await this.#progressOf(runId);
    const run = runState ?? (await this.#startOf(runId));

    // All three not-found branches raise the SAME code: from outside they
    // are one answer - this run is not yours to read.
    if (!run || run.projectId !== input.projectId) throw new RunNotFoundError(runId);

    // A run whose owning experiment was archived must not keep serving status from the cache.
    if (run.experimentId) {
      const stillLive = await this.experiments.isActive({
        projectId: input.projectId,
        id: run.experimentId,
      });
      if (!stillLive) throw new RunNotFoundError(runId);
    }

    // Started, not yet folded by the worker: main's just-registered run (spec section 7).
    // The concurrency the run's plan fixed; a run started without a plan answers none.
    const concurrency = run.concurrency !== undefined ? { concurrency: run.concurrency } : {};
    if (!runState) {
      return {
        runId,
        status: "running",
        progress: 0,
        total: run.total,
        ...concurrency,
        startedAt: run.startedAt,
      };
    }

    logger.debug({ runId, status: runState.status }, "Run status queried");

    const { status, progress, total, startedAt } = runState;
    if (status === "running" || status === "pending") {
      return { runId: runState.runId, status, progress, total, ...concurrency, startedAt };
    }

    const { finishedAt } = runState;
    if (status === "completed") {
      return {
        runId: runState.runId,
        status,
        progress,
        total,
        ...concurrency,
        startedAt,
        finishedAt,
        summary: runState.summary,
      };
    }

    if (status === "failed") {
      return {
        runId: runState.runId,
        status,
        progress,
        total,
        ...concurrency,
        startedAt,
        finishedAt,
        // The code, never the thrown message (ADR-045).
        error: runState.error,
        ...(runState.domainError ? { domainError: runState.domainError } : {}),
        ...(runState.traceId ? { traceId: runState.traceId } : {}),
      };
    }

    return {
      runId: runState.runId,
      status,
      progress,
      total,
      ...concurrency,
      startedAt,
      finishedAt,
    };
  }

  /** `GET /runs/:runId/results`: every row of a run, found through the cache or the slug. */
  async readRunResults(input: RunResultsRequest): Promise<ExperimentRunWithItems> {
    const { projectId, runId } = input;

    const runState = await this.#progressOf(runId);
    const ownState = runState && runState.projectId === projectId ? runState : undefined;

    const experimentSlug = input.experimentSlug ?? ownState?.experimentSlug;
    let experimentId = ownState?.experimentId;

    if (!experimentId && experimentSlug) {
      const experiment = await this.experiments.findIdBySlug({ projectId, slug: experimentSlug });
      experimentId = experiment?.id;
    } else if (experimentId) {
      const stillLive = await this.experiments.isActive({ projectId, id: experimentId });
      if (!stillLive) experimentId = undefined;
    }

    if (!experimentId) throw new RunNotFoundError(runId);

    try {
      const run = await this.experiments.findRun({ projectId, experimentId, runId });
      if (!run) throw new RunNotFoundError(runId);

      return run;
    } catch (error) {
      // Only a genuine miss is a 404 (ADR-045).
      if (HandledError.isHandled(error)) throw error;
      logger.error({ error, runId }, "Failed to fetch run results");
      throw error;
    }
  }

  /**
   * `POST /abort`: the run's own project may stop it, read from its progress fold; any other gets
   * main's 404. The flag is the cells' fast signal, the command the manager's durable record.
   */
  async abortRun(
    input: Readonly<{ projectId: string; runId: string }>,
    by: Readonly<{ id: string }>,
  ): Promise<{ success: true; runId: string; message: "Abort requested" }> {
    const { projectId, runId } = input;
    const runState = (await this.#progressOf(runId)) ?? (await this.#startOf(runId));
    if (!runState || runState.projectId !== projectId) throw new RunNotFoundError(runId);

    logger.info({ projectId, runId }, "Requesting abort");
    const runs = this.#pipeline();
    await runs.abort.requestAbort(runId);
    await runs.commands.abortExperimentRun({
      tenantId: projectId,
      occurredAt: nowInstant().epochMilliseconds,
      runId,
      experimentId: runState.experimentId,
      requestedBy: by.id,
    });

    return { success: true, runId, message: "Abort requested" };
  }

  /** `POST /execute/follow`: a page that lost its stream gets the run's results and next frames. */
  async followRun({
    projectId,
    runId,
  }: Readonly<{ projectId: string; runId: string }>): Promise<WorkbenchRunAnswer> {
    const run = (await this.#progressOf(runId)) ?? (await this.#startOf(runId));
    if (!run || run.projectId !== projectId) throw new RunNotFoundError(runId);

    return {
      kind: "streaming",
      events: this.#runsOn().followRun({ runId, total: run.total }),
    };
  }

  /** The run's progress fold, by runId alone as main's poller keyed it. */
  async #progressOf(runId: string): Promise<ExperimentRunProgressState | undefined> {
    const runs = this.#pipeline();
    // The refusal a process without Redis owes: its runs could never be read back.
    refuse(runs.refusals.read);
    const read = await runs.folds.readRunProgress({ runId });

    return read.kind === "folded" ? read.state : undefined;
  }

  /** A polled run's recorded start, read while the worker has not folded it yet. */
  async #startOf(runId: string): Promise<ExperimentRunStartRecord | undefined> {
    const [start] = await this.#pipeline().folds.findRunStart({ runId });

    return start;
  }

  /** The link a polled run answers with, which a process with no public address cannot give. */
  #runUrl({
    projectSlug,
    slug,
    runId,
  }: {
    projectSlug: string;
    slug: string;
    runId: string;
  }): string {
    const baseUrl = this.#pipeline().publicBaseUrl;
    if (!baseUrl) {
      throw new ExperimentRunLoopUnavailableError({ capability: "public address" });
    }

    return getRunUrl({ baseUrl, projectSlug, experimentSlug: slug, runId });
  }

  /** The run pipeline, once this process may start a run on it. */
  #startable(): WorkbenchRunPipeline {
    const runs = this.#pipeline();
    refuse(runs.refusals.start);

    return runs;
  }

  #runsOn(): ExperimentWorkbenchPipelineRunService {
    return ExperimentWorkbenchPipelineRunService.create({
      experiments: this.experiments,
      observer: this.observer,
      runs: this.#pipeline(),
    });
  }

  #pipeline(): WorkbenchRunPipeline {
    if (!this.runs) {
      throw new Error("Experiment was asked to start a run on its pipeline, but none was built");
    }

    return this.runs;
  }
}

/** Refuses by the capability this process lacks, as the retired run loop did. */
function refuse(refusal: ExperimentRunRefusal | undefined): void {
  if (refusal) throw new ExperimentRunLoopUnavailableError(refusal);
}

/** The page size a list asks for: 50 unless given, never above 200. */
function pageSizeOf(requested: number | undefined): number {
  return Math.min(requested ?? 50, 200);
}
