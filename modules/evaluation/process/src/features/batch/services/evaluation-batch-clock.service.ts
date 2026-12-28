import type { EventingCommands } from "@langwatch/eventing";
import type { MonitorApi } from "@langwatch/monitor-contract";

import { RunOnlineEvaluationBackfillCommand } from "../../../eventing/evaluation-backfill.commands.ts";
import type { RunOnlineEvaluationBackfillCommandData } from "../../../eventing/evaluation-backfill.process.ts";
import { RunOnlineEvaluationBatchCommand } from "../../../eventing/evaluation-batch.commands.ts";
import {
  buildEvaluationBatchPipeline,
  type EvaluationBatchPipeline,
} from "../../../eventing/evaluation-batch.pipeline.ts";
import type { RunOnlineEvaluationBatchCommandData } from "../../../eventing/evaluation-batch.process.ts";
import { RunOnlineEvaluationDailyChecksCommand } from "../../../eventing/evaluation-daily-check.commands.ts";
import type { RunOnlineEvaluationDailyChecksCommandData } from "../../../eventing/evaluation-daily-check.process.ts";
import type { EvaluationBackfillRepository } from "../../../repositories/evaluation-backfill.repository.ts";
import type { EvaluationBatchWindowRepository } from "../../../repositories/evaluation-batch-window.repository.ts";
import { BACKFILL_RUNS_PER_TICK } from "../../../rules/evaluation-backfill.rules.ts";
import {
  BATCH_SCHEDULE_PAGES_PER_TICK,
  BATCH_SCHEDULES_PER_PAGE,
  BATCH_STALE_REASON,
  BATCH_STALE_RUNNING_MS,
  batchFirstWindowOf,
  dueBatchWindows,
} from "../../../rules/evaluation-batch.rules.ts";
import type { EvaluationBackfillRunService } from "../../backfill/services/evaluation-backfill-run.service.ts";
import type { EvaluationEditorFlagService } from "../../execution/services/evaluation-editor-flag.service.ts";
import type { EvaluationStuckRunSweepService } from "../../execution/services/evaluation-stuck-run-sweep.service.ts";
import type { EvaluationDailyCheckService } from "../../review/services/evaluation-daily-check.service.ts";
import type { EvaluationBatchRunService } from "./evaluation-batch-run.service.ts";
import type { EvaluationBatchSettleService } from "./evaluation-batch-settle.service.ts";

type EvaluationBatchClockDeps = Readonly<{
  runner: Pick<EvaluationBatchRunService, "runMonitor">;
  monitors: Pick<MonitorApi, "listBatchSchedules">;
  windows: Pick<EvaluationBatchWindowRepository, "findLatestEnds" | "failStale">;
  flag: Pick<EvaluationEditorFlagService, "isOn">;
  /** Records the finished windows whose results settled (ADR-263). */
  settle: Pick<EvaluationBatchSettleService, "reportSettled">;
  /** The running backfills and what runs one, on this pipeline's own clock (ADR-277). */
  backfills: Pick<EvaluationBackfillRepository, "findRunning">;
  backfillRunner: Pick<EvaluationBackfillRunService, "run">;
  /** What each online evaluation's judge is checked with once a day (ADR-283). */
  dailyChecks: Pick<EvaluationDailyCheckService, "findDue" | "run">;
  /** Ends the runs that stopped making progress, on this pipeline's own clock. */
  stuckRuns: Pick<EvaluationStuckRunSweepService, "sweep">;
}>;

/**
 * The batch level's pipeline and its own sender: each tick reads the batch evaluations as saved
 * and their latest windows, and sends one run per evaluation with a window due. ADR-261.
 */
export class EvaluationBatchClockService {
  #commands: EventingCommands<EvaluationBatchPipeline> | undefined;

  static create(deps: EvaluationBatchClockDeps): EvaluationBatchClockService {
    return new EvaluationBatchClockService(deps);
  }

  private constructor(private readonly deps: EvaluationBatchClockDeps) {}

  pipeline({
    deleteDispatchedBefore,
  }: {
    deleteDispatchedBefore: (params: { processName: string; before: number }) => Promise<number>;
  }): EvaluationBatchPipeline {
    return buildEvaluationBatchPipeline({
      runCommand: RunOnlineEvaluationBatchCommand.create(this.deps.runner),
      tick: {
        findDueRuns: (input) => this.findDueRuns(input),
        sendRun: (data) => this.sendRun(data),
      },
      deleteDispatchedBefore,
      backfills: {
        runCommand: RunOnlineEvaluationBackfillCommand.create(this.deps.backfillRunner),
        tick: {
          findRunning: () => this.deps.backfills.findRunning({ limit: BACKFILL_RUNS_PER_TICK }),
          sendRun: (data) => this.sendBackfillRun(data),
        },
      },
      dailyChecks: {
        runCommand: RunOnlineEvaluationDailyChecksCommand.create(this.deps.dailyChecks),
        tick: {
          findDue: (input) => this.deps.dailyChecks.findDue(input),
          sendRun: (data) => this.sendDailyChecks(data),
        },
      },
      sweepStuckRuns: (input) => this.deps.stuckRuns.sweep(input),
    });
  }

  /** Binds the pipeline's own sender. Called once, by the eventing module. */
  connect(commands: EventingCommands<EvaluationBatchPipeline>): void {
    this.#commands = commands;
  }

  /**
   * One run per batch evaluation whose schedule closed a window after its latest one. Each page's
   * windows stuck for over an hour are recorded as failed first, then its settled windows recorded.
   */
  async findDueRuns({ nowMs }: { nowMs: number }): Promise<RunOnlineEvaluationBatchCommandData[]> {
    const runs: RunOnlineEvaluationBatchCommandData[] = [];
    const flags = new Map<string, Promise<boolean>>();
    const isOn = (projectId: string) => {
      const known = flags.get(projectId) ?? this.deps.flag.isOn(projectId);
      flags.set(projectId, known);
      return known;
    };
    let afterId: string | undefined;
    for (let pages = 0; pages < BATCH_SCHEDULE_PAGES_PER_TICK; pages += 1) {
      const page = await this.deps.monitors.listBatchSchedules({
        ...(afterId === undefined ? {} : { afterId }),
        limit: BATCH_SCHEDULES_PER_PAGE,
      });
      if (page.length === 0) break;
      const monitorIds = page.map((monitor) => monitor.id);
      await this.deps.windows.failStale({
        monitorIds,
        beforeMs: nowMs - BATCH_STALE_RUNNING_MS,
        error: BATCH_STALE_REASON,
        nowMs,
      });
      await this.deps.settle.reportSettled({ monitorIds, isOn, nowMs });
      const latest = await this.deps.windows.findLatestEnds({
        monitorIds,
      });
      const latestOf = new Map(latest.map((entry) => [entry.monitorId, entry.periodEndMs]));
      const firstOf = new Map(
        latest.map((entry) => [entry.monitorId, batchFirstWindowOf(entry.earliest)]),
      );
      for (const monitor of page) {
        const due = dueBatchWindows({
          schedule: monitor.schedule,
          nowMs,
          lastEndMs: latestOf.get(monitor.id) ?? null,
          firstStartMs: monitor.batchStartsAtMs ?? null,
          first: firstOf.get(monitor.id),
        });
        const last = due.at(-1);
        if (!last || !(await isOn(monitor.projectId))) continue;
        runs.push({
          tenantId: monitor.projectId,
          monitorId: monitor.id,
          dueEndMs: last.endMs,
          occurredAt: nowMs,
        });
      }
      if (page.length < BATCH_SCHEDULES_PER_PAGE) break;
      afterId = page.at(-1)?.id;
    }
    return runs;
  }

  private async sendRun(data: RunOnlineEvaluationBatchCommandData): Promise<void> {
    if (!this.#commands) {
      throw new Error("evaluation_batch registered no runOnlineEvaluationBatch sender");
    }
    await this.#commands.runOnlineEvaluationBatch.send(data);
  }

  private async sendDailyChecks(data: RunOnlineEvaluationDailyChecksCommandData): Promise<void> {
    if (!this.#commands) {
      throw new Error("evaluation_batch registered no runOnlineEvaluationDailyChecks sender");
    }
    await this.#commands.runOnlineEvaluationDailyChecks.send(data);
  }

  private async sendBackfillRun(data: RunOnlineEvaluationBackfillCommandData): Promise<void> {
    if (!this.#commands) {
      throw new Error("evaluation_batch registered no runOnlineEvaluationBackfill sender");
    }
    await this.#commands.runOnlineEvaluationBackfill.send(data);
  }
}
