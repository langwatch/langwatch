import {
  isInstantEvalMonthlyMaximumError,
  type EvaluatorFailureCause,
} from "@langwatch/evaluation-contract";
import { createLogger } from "@langwatch/observability";
import { nowInstant } from "@langwatch/time";

import type { MonitorErrorRateRepository } from "../../../repositories/monitor-error-rate.repository.ts";
import {
  isCountedMonitorRun,
  isMonitorErrorRateExceeded,
  isMonitorSetupError,
  MONITOR_ERROR_RATE_WINDOW_MS,
  type MonitorRunOutcome,
  normalizeMonitorErrorMessage,
} from "../../../rules/monitor-error-rate.rules.ts";
import type { EvaluationLifecycleService } from "../../../services/evaluation-lifecycle.service.ts";

const logger = createLogger("langwatch:evaluation:monitor-error-rate");
/** How long a judge waits on the store before it runs with no cache marker. */
const RUNS_LAST_HOUR_DEADLINE_MS = 500;

/** The settled run, as the execution outcome knows it. */
type ObservedMonitorRun = Readonly<{
  projectId: string;
  monitorId: string;
  /** The monitor's `updatedAt` in epoch milliseconds: a change to it starts the count again. */
  monitorRevision: number;
  executionMode: string;
  isGuardrail: boolean;
  outcome: MonitorRunOutcome;
  error?: string | null;
  /** The error's cause as the run stored it; absent when only its text can name one. */
  cause?: EvaluatorFailureCause | undefined;
}>;

/**
 * Counts each on-message monitor's settled runs and records, once per monitor revision, that most
 * of the last hour's runs errored. Monitor pauses itself from its own side.
 * Spec: modules/evaluation/specs/monitor-error-rate.feature
 */
export class MonitorErrorRateService {
  static create(input: {
    counts: MonitorErrorRateRepository;
    lifecycle: Pick<EvaluationLifecycleService, "monitorErrorRateExceeded">;
  }): MonitorErrorRateService {
    return new MonitorErrorRateService(input);
  }

  private constructor(
    private readonly deps: {
      counts: MonitorErrorRateRepository;
      lifecycle: Pick<EvaluationLifecycleService, "monitorErrorRateExceeded">;
    },
  ) {}

  /** Never throws: an evaluation is never failed for want of a count. */
  async observe(run: ObservedMonitorRun): Promise<void> {
    try {
      await this.count(run);
    } catch (error) {
      logger.warn(
        { error, projectId: run.projectId, monitorId: run.monitorId },
        "the monitor's error rate was not counted",
      );
    }
  }

  /**
   * The monitor revision's settled runs in the last hour, counting nothing: a judge reads it to
   * pick how long its prompt cache lasts (ADR-249). Never throws; an unreadable or slow count is 0.
   */
  async runsLastHour(key: {
    projectId: string;
    monitorId: string;
    monitorRevision: number;
  }): Promise<number> {
    return this.readInTime({
      key,
      fallback: 0,
      what: "the monitor's recent runs",
      read: () => this.deps.counts.countRuns({ ...key, now: nowInstant().epochMilliseconds }),
    });
  }

  /**
   * Whether the monitor sent this stable block within `withinMs`, the marker's cache lifetime, so
   * a marker goes only on text that repeats while cached (ADR-249). Never throws; an unreadable
   * or slow store answers false.
   */
  async stableBlockRepeats(input: {
    projectId: string;
    monitorId: string;
    digest: string;
    withinMs: number;
  }): Promise<boolean> {
    return this.readInTime({
      key: { projectId: input.projectId, monitorId: input.monitorId },
      fallback: false,
      what: "the monitor's stable block",
      read: () =>
        this.deps.counts.hasStableBlock({ ...input, now: nowInstant().epochMilliseconds }),
    });
  }

  /** Records a stable block a judge call sent. Never throws; a lost record costs one marker. */
  async stableBlockSent(input: {
    projectId: string;
    monitorId: string;
    digest: string;
  }): Promise<void> {
    await this.readInTime({
      key: { projectId: input.projectId, monitorId: input.monitorId },
      fallback: undefined,
      what: "the monitor's sent stable block",
      read: () =>
        this.deps.counts.recordStableBlock({ ...input, now: nowInstant().epochMilliseconds }),
    });
  }

  /** A store read the judge waits on for at most the deadline, answering `fallback` past it. */
  private async readInTime<T>({
    key,
    fallback,
    what,
    read,
  }: {
    key: Record<string, unknown>;
    fallback: T;
    what: string;
    read: () => Promise<T>;
  }): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<T>((resolve) => {
      timer = setTimeout(() => {
        logger.warn(key, `${what} was not read in time`);
        resolve(fallback);
      }, RUNS_LAST_HOUR_DEADLINE_MS);
    });
    try {
      return await Promise.race([read(), deadline]);
    } catch (error) {
      logger.warn({ error, ...key }, `${what} was not read`);
      return fallback;
    } finally {
      clearTimeout(timer);
    }
  }

  private async count(run: ObservedMonitorRun): Promise<void> {
    const { outcome } = run;
    if (outcome === "skipped") return;
    // Judging starts again by itself on the 1st, so the maximum's refusals never pause a monitor.
    if (outcome === "error" && isInstantEvalMonthlyMaximumError(run.error)) return;
    if (!isCountedMonitorRun({ executionMode: run.executionMode, isGuardrail: run.isGuardrail })) {
      return;
    }

    const key = {
      projectId: run.projectId,
      monitorId: run.monitorId,
      monitorRevision: run.monitorRevision,
    };
    const now = nowInstant().epochMilliseconds;
    const counts = await this.deps.counts.record({
      ...key,
      outcome,
      ...(outcome === "error" && run.error
        ? { errorMessage: normalizeMonitorErrorMessage(run.error), errorCause: run.cause }
        : {}),
      isSetupError: outcome === "error" && isMonitorSetupError(run),
      now,
    });
    if (outcome !== "error" || !isMonitorErrorRateExceeded(counts)) {
      return;
    }
    if (!(await this.deps.counts.claimReport(key))) return;

    try {
      const [top] = await this.deps.counts.findTopErrors({ ...key, now });
      const topError = top?.message ?? null;
      const topCause = top?.cause ?? null;
      logger.warn(
        { ...key, ...counts, topCause },
        "most of a monitor's recent evaluations errored; recording it so the monitor pauses",
      );
      await this.deps.lifecycle.monitorErrorRateExceeded({
        projectId: run.projectId,
        monitorId: run.monitorId,
        monitorRevision: run.monitorRevision,
        occurredAt: now,
        windowMs: MONITOR_ERROR_RATE_WINDOW_MS,
        runs: counts.runs,
        errors: counts.errors,
        topError,
        topCause,
      });
    } catch (error) {
      // The next error claims it again; the fact's idempotency key keeps it one event.
      await this.deps.counts.releaseReport(key);
      throw error;
    }
  }
}
