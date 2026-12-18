/**
 * A workbench run streamed over the run's pipeline: subscribed to its frames, started, and read
 * until it ends. Design: specs/experiment-run-execution.md section 7.
 */
import type {
  CarriedOverCell,
  EvaluationV3Event,
  EvaluationsV3State,
  ExperimentRunPlan,
} from "@langwatch/experiment-contract";
import { HandledError } from "@langwatch/handled-error";
import { createLogger } from "@langwatch/observability";
import type { RunActor } from "@langwatch/scenario-contract";
import { nowInstant } from "@langwatch/time";

import { mapThrownErrorEvent } from "../../../eventing/experiment-result-mapping.process.ts";
import type { ExperimentRunStartedEventData } from "../../../eventing/experiment-run-events.process.ts";
import type { ExperimentRunAbortRepository } from "../../../repositories/experiment-run-abort.repository.ts";
import type {
  ExperimentRunEventStreamRepository,
  ExperimentRunStreamMessage,
} from "../../../repositories/experiment-run-event-stream.repository.ts";
import type { ExperimentRunFoldRepository } from "../../../repositories/experiment-run-fold.repository.ts";
import type { ExperimentRunRefusals } from "../../../rules/experiment-run-availability.rules.ts";
import type { ExperimentAgentOwnershipService } from "../../../services/experiment-agent-ownership.service.ts";
import { ExperimentCarriedBoardService } from "../../../services/experiment-carried-board.service.ts";
import type {
  ExecutionDataServices,
  LoadedExecutionData,
} from "../../../services/experiment-execution-data.service.ts";
import { ExperimentResultDispatchService } from "../../../services/experiment-result-dispatch.service.ts";
import { ExperimentRunDatasetVersionService } from "../../../services/experiment-run-dataset-version.service.ts";
import type { ExperimentService } from "../../../services/experiment.service.ts";
import type { ExperimentRunCommandDispatcherService } from "../../run/services/experiment-run-command-dispatcher.service.ts";
import type { ExperimentRunConcurrencyService } from "../../run/services/experiment-run-concurrency.service.ts";
import type { ExperimentWorkbenchObserver } from "./experiment-workbench-observer.service.ts";

const logger = createLogger("langwatch:experiments-v3");

/** The run pipeline's senders, folds, stop signal and frames' channel, and what a start reads. */
export type WorkbenchRunPipeline = Readonly<{
  commands: Pick<
    ExperimentRunCommandDispatcherService,
    "startExperimentRun" | "completeExperimentRun" | "abortExperimentRun"
  >;
  stream: ExperimentRunEventStreamRepository;
  folds: ExperimentRunFoldRepository;
  abort: ExperimentRunAbortRepository;
  /** This deployment's public origin, for the link a polled run answers with. */
  publicBaseUrl: string | undefined;
  /** The peers a run's execution data is loaded through before it is planned. */
  services: ExecutionDataServices;
  /** Refuses a run against someone else's personal development agent before it starts. */
  ownership: Pick<ExperimentAgentOwnershipService, "assertConnectedAgentsRunnable">;
  /** The cells in flight at once a run starts with when it names no limit of its own. */
  concurrency: Pick<ExperimentRunConcurrencyService, "resolve" | "release">;
  /** What this process refuses of a run, for want of Redis or a public address. */
  refusals: ExperimentRunRefusals;
}>;

/** What one pipeline run starts from: its start, and what is checked and carried beside it. */
export type PipelineRunStart = {
  start: ExperimentRunStartedEventData & { tenantId: string; occurredAt: number };
  /** Whom a personal development agent is checked against; nobody is refused by its rule. */
  actor: RunActor | undefined;
  data: LoadedExecutionData;
  state: EvaluationsV3State;
  carriedOverCells: CarriedOverCell[];
  /** What an unnamed failure is reported with. */
  reportContext: Readonly<Record<string, unknown>>;
  /** Recorded once a streamed run ends done or stopped; only a person's run records one. */
  ran?: Parameters<ExperimentWorkbenchObserver["recordExperimentRan"]>[0];
};

type WorkbenchPipelineRunDeps = {
  experiments: ExperimentService;
  observer: ExperimentWorkbenchObserver;
  runs: WorkbenchRunPipeline;
};

export class ExperimentWorkbenchPipelineRunService {
  private readonly experiments: ExperimentService;
  private readonly observer: ExperimentWorkbenchObserver;
  private readonly runs: WorkbenchRunPipeline;

  private constructor(deps: WorkbenchPipelineRunDeps) {
    this.experiments = deps.experiments;
    this.observer = deps.observer;
    this.runs = deps.runs;
  }

  static create(deps: WorkbenchPipelineRunDeps): ExperimentWorkbenchPipelineRunService {
    return new ExperimentWorkbenchPipelineRunService(deps);
  }

  /** The start a pipeline run sends: its plan, its cell count and its targets' metadata. */
  startOf({
    projectId,
    runId,
    experimentId,
    plan,
    state,
    data,
  }: {
    projectId: string;
    runId: string;
    experimentId: string;
    plan: ExperimentRunPlan;
    state: EvaluationsV3State;
    data: LoadedExecutionData;
  }): PipelineRunStart["start"] {
    return {
      tenantId: projectId,
      occurredAt: nowInstant().epochMilliseconds,
      runId,
      experimentId,
      workflowVersionId: null,
      total: plan.cells.length,
      targets: ExperimentResultDispatchService.create().buildTargetMetadata({
        targets: state.targets,
        loadedPrompts: data.loadedPrompts,
        loadedAgents: data.loadedAgents,
        loadedEvaluators: data.loadedEvaluators,
        loadedWorkflows: data.loadedWorkflows,
      }),
      plan,
    };
  }

  /**
   * A streamed run: subscribed before the start is sent, so no frame is missed, and ended on done,
   * stopped or the run's own error. A dropped stream is not resumed; the client polls
   * `GET /runs/:runId` (spec section 7).
   */
  async *streamRun(run: PipelineRunStart): AsyncGenerator<EvaluationV3Event> {
    const sent = { start: false };
    try {
      // A personal development agent runs on one person's machine; only they may send it a turn.
      await this.runs.ownership.assertConnectedAgentsRunnable({
        agents: [...run.data.loadedAgents.values()],
        actor: run.actor,
      });
      for await (const frame of this.#frames(run, sent)) {
        yield frame;
        if (run.ran && (frame.type === "done" || frame.type === "stopped")) {
          this.observer.recordExperimentRan(run.ran);
        }
      }
    } catch (error) {
      // Once the start is sent the worker runs the cells, so the claim stays until completion.
      if (!sent.start) await this.#releaseClaim(run);
      logger.error({ error, ...run.reportContext }, "Pipeline run error");
      this.observer.reportError(error, run.reportContext);
      yield mapThrownErrorEvent({ error });
    }
  }

  /**
   * A polled run: its command sent and its start recorded, then answered at once; a poll before the
   * worker folds it reads the start (spec section 7). A refusal is the run's failure (wire note 6).
   */
  async startRun(run: PipelineRunStart): Promise<void> {
    try {
      await this.runs.ownership.assertConnectedAgentsRunnable({
        agents: [...run.data.loadedAgents.values()],
        actor: run.actor,
      });
    } catch (error) {
      await this.#failBeforeStart({ run, error });
      await this.#recordStart({ run });
      return;
    }

    try {
      await this.runs.commands.startExperimentRun(run.start);
    } catch (error) {
      await this.#releaseClaim(run);
      throw error;
    }
    await this.#linkDatasetVersion({ run });
    await this.#carryBoard({ run });
    await this.#recordStart({ run });
  }

  /** A run whose start command was never sent gives its concurrency claim back. */
  async #releaseClaim(run: PipelineRunStart): Promise<void> {
    await this.runs.concurrency.release({ projectId: run.start.tenantId, runId: run.start.runId });
  }

  /** The run's frames in `seq` order, a redelivered one dropped, until the run ends. */
  async *#frames(
    run: PipelineRunStart,
    sent: { start: boolean },
  ): AsyncGenerator<EvaluationV3Event> {
    const { runId } = run.start;
    const queued: ExperimentRunStreamMessage[] = [];
    let wake: (() => void) | null = null;
    const unsubscribe = await this.runs.stream.subscribe({
      runId,
      onMessage: (message) => {
        queued.push(message);
        wake?.();
      },
    });
    try {
      await this.runs.commands.startExperimentRun(run.start);
      sent.start = true;
      await this.#linkDatasetVersion({ run });
      await this.#carryBoard({ run });
      // The page polls the moment a frame names the run; the run API answers for it first.
      await this.#recordStart({ run });

      let seen = 0;
      // Folded frames have consecutive sequence numbers, but pub/sub can reorder delivery.
      const pending = new Map<number, EvaluationV3Event>();
      let ended = false;
      while (!ended) {
        const next = queued.shift();
        if (next === undefined) {
          await new Promise<void>((resolve) => {
            wake = resolve;
          });
          wake = null;
          continue;
        }
        // Never folded, so it repeats the last seq; only folded frames are deduplicated.
        if (next.frame.type === "cell_started") {
          yield next.frame;
          continue;
        }
        if (next.seq <= seen || pending.has(next.seq)) continue;
        pending.set(next.seq, next.frame);

        // Delay later frames, including completion, until earlier results have arrived.
        for (const ready of consecutiveFrames(pending, seen)) {
          seen++;
          yield ready;
          if (endsRun(ready)) {
            ended = true;
            break;
          }
        }
      }
    } finally {
      await unsubscribe();
    }
  }

  /** The run completed failed before it started, with the refusal when it is handled. */
  async #failBeforeStart({ run, error }: { run: PipelineRunStart; error: unknown }): Promise<void> {
    const { runId, experimentId, tenantId } = run.start;
    logger.error({ error, runId, ...run.reportContext }, "Execution error");
    if (!HandledError.isHandled(error)) this.observer.reportError(error, run.reportContext);

    await this.runs.commands.completeExperimentRun({
      tenantId,
      occurredAt: nowInstant().epochMilliseconds,
      runId,
      experimentId,
      outcome: "failed",
      total: run.start.total,
      ...(HandledError.isHandled(error) ? { error: error.serialize() } : {}),
    });
  }

  /** Records the dataset version the run read; a failed link is logged, never the run's failure. */
  async #linkDatasetVersion({ run }: { run: PipelineRunStart }): Promise<void> {
    await ExperimentRunDatasetVersionService.create({ datasets: this.runs.services.datasets }).link(
      {
        projectId: run.start.tenantId,
        runId: run.start.runId,
        experimentId: run.start.experimentId,
        datasetVersion: run.data.datasetVersion,
      },
    );
  }

  async #recordStart({ run }: { run: PipelineRunStart }): Promise<void> {
    const { tenantId, runId, experimentId, total, occurredAt, plan } = run.start;
    await this.runs.folds.recordRunStart({
      start: {
        projectId: tenantId,
        runId,
        experimentId,
        total,
        ...(plan ? { concurrency: plan.concurrency } : {}),
        startedAt: occurredAt,
      },
    });
  }

  /** The board cells the page carried into the run, recorded as the run's and never streamed. */
  async #carryBoard({ run }: { run: PipelineRunStart }): Promise<void> {
    if (run.start.experimentId === "") return;

    await ExperimentCarriedBoardService.create({
      commands: this.experiments,
      dispatches: ExperimentResultDispatchService.create(),
    }).recordCarriedOverBoard({
      projectId: run.start.tenantId,
      runId: run.start.runId,
      experimentId: run.start.experimentId,
      cells: run.carriedOverCells,
      datasetRows: run.data.datasetRows,
      state: run.state,
      loadedEvaluators: run.data.loadedEvaluators,
    });
  }
}

/** Remove and emit the buffered frames until the next sequence number is missing. */
function* consecutiveFrames(
  pending: Map<number, EvaluationV3Event>,
  seen: number,
): Generator<EvaluationV3Event> {
  let seq = seen + 1;
  let frame = pending.get(seq);
  while (frame !== undefined) {
    pending.delete(seq);
    yield frame;
    seq++;
    frame = pending.get(seq);
  }
}

/** A run ends on done, stopped, or an error frame naming no cell, which only the run sends. */
function endsRun(frame: EvaluationV3Event): boolean {
  if (frame.type === "done" || frame.type === "stopped") return true;

  return frame.type === "error" && frame.rowIndex === undefined && frame.targetId === undefined;
}
