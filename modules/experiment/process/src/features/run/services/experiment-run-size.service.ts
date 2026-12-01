import type {
  ExperimentKind,
  ExperimentRunSize,
  ExperimentRunSizes,
  ExperimentRunTotals,
} from "@langwatch/experiment-contract";
import { nowInstant, type Instant } from "@langwatch/time";
import { ClickHouseOverloadedError } from "@langwatch/trace-contract";

import type {
  ExperimentRunSizeRepository,
  ExperimentRunTimes,
} from "../../../repositories/experiment-run-size.repository.ts";
import type { ExperimentRepository } from "../../../repositories/experiment.repository.ts";
import { isDatedRun, runSizeOf, runTotalsOf } from "../../../rules/experiment-run-size.rules.ts";

/** Runs measured in one call, shared out over the experiments named. */
export const MEASURED_RUNS_PER_CALL = 200;
/** The longest one query runs; the call's deadline cuts it shorter. */
const QUERY_TIMEOUT_MS = 8_000;
/** The shortest time limit the store takes; with less left, no query starts. */
const MIN_QUERY_TIMEOUT_MS = 1_000;

type Options = Readonly<{
  experiments: Pick<ExperimentRepository, "findKinds">;
  sizes: ExperimentRunSizeRepository;
  now?: () => Instant;
}>;

/** How big a project's experiments are, in counts, bytes and times. */
export class ExperimentRunSizeService {
  static create(options: Options): ExperimentRunSizeService {
    return new ExperimentRunSizeService(options);
  }

  private constructor(private readonly options: Options) {}

  findKinds(input: { projectId: string; slug?: string }): Promise<ExperimentKind[]> {
    return this.options.experiments.findKinds(input);
  }

  /** @throws {ClickHouseOverloadedError} when the counts pass their limit or the deadline */
  async findRunTotals({
    projectId,
    experimentIds,
    deadlineAtMs,
  }: {
    projectId: string;
    experimentIds?: readonly string[];
    deadlineAtMs: number;
  }): Promise<ExperimentRunTotals[]> {
    if (this.isPast(deadlineAtMs)) throw new ClickHouseOverloadedError();
    const timeoutMs = this.timeoutOf(deadlineAtMs);
    const counts = await this.options.sizes.findCounts({ projectId, experimentIds, timeoutMs });
    if (counts.capped) throw new ClickHouseOverloadedError();
    const nowMs = this.nowMs();
    return counts.rows.map((count) => runTotalsOf({ count, nowMs }));
  }

  async findRunSizes({
    projectId,
    experimentIds,
    deadlineAtMs,
  }: {
    projectId: string;
    experimentIds: readonly string[];
    deadlineAtMs: number;
  }): Promise<ExperimentRunSizes[]> {
    if (experimentIds.length === 0) return [];
    const cappedAll = () =>
      experimentIds.map((experimentId) => ({ experimentId, runs: [], capped: true }));
    if (this.isPast(deadlineAtMs)) return cappedAll();
    const newest = await this.options.sizes.findNewestRuns({
      projectId,
      experimentIds,
      perExperiment: Math.max(1, Math.floor(MEASURED_RUNS_PER_CALL / experimentIds.length)),
      timeoutMs: this.timeoutOf(deadlineAtMs),
    });
    if (newest.capped) return cappedAll();
    const sized: ExperimentRunSizes[] = [];
    // One experiment at a time, so a slow one is capped alone and the store runs one query of ours.
    for (const experimentId of experimentIds) {
      const runs = newest.rows.filter((run) => run.experimentId === experimentId);
      sized.push(await this.sizesOf({ projectId, experimentId, runs, deadlineAtMs }));
    }
    return sized;
  }

  /** The runs measured; past a limit only the newest one, and none when that passes it too. */
  private async sizesOf({
    projectId,
    experimentId,
    runs,
    deadlineAtMs,
  }: {
    projectId: string;
    experimentId: string;
    runs: readonly ExperimentRunTimes[];
    deadlineAtMs: number;
  }): Promise<ExperimentRunSizes> {
    const dated = runs.filter(isDatedRun);
    const attempts = dated.length > 1 ? [dated, dated.slice(0, 1)] : [dated];
    for (const [index, attempt] of attempts.entries()) {
      const found = await this.measured({ projectId, experimentId, runs: attempt, deadlineAtMs });
      if (found) return { experimentId, runs: found, capped: index > 0 };
    }
    return { experimentId, runs: [], capped: true };
  }

  /** Undefined when a read passed its limit, or a run was written again since it was picked. */
  private async measured({
    projectId,
    experimentId,
    runs,
    deadlineAtMs,
  }: {
    projectId: string;
    experimentId: string;
    runs: readonly ExperimentRunTimes[];
    deadlineAtMs: number;
  }): Promise<ExperimentRunSize[] | undefined> {
    if (runs.length === 0) return [];
    if (this.isPast(deadlineAtMs)) return undefined;
    const read = { projectId, experimentId, runs };
    const targets = await this.options.sizes.findTargetSizes({
      ...read,
      timeoutMs: this.timeoutOf(deadlineAtMs),
    });
    if (targets.capped || this.isPast(deadlineAtMs)) return undefined;
    const results = await this.options.sizes.findResultSizes({
      ...read,
      timeoutMs: this.timeoutOf(deadlineAtMs),
    });
    if (results.capped) return undefined;
    const targetByRun = new Map(targets.rows.map((row) => [row.runId, row]));
    if (!runs.every((run) => targetByRun.has(run.runId))) return undefined;
    const resultByRun = new Map(results.rows.map((row) => [row.runId, row]));
    return runs.map((run) =>
      runSizeOf({
        run,
        target: targetByRun.get(run.runId),
        result: resultByRun.get(run.runId),
      }),
    );
  }

  private timeoutOf(deadlineAtMs: number): number {
    return Math.min(QUERY_TIMEOUT_MS, deadlineAtMs - this.nowMs());
  }

  /** Whether too little time is left for a query. */
  private isPast(deadlineAtMs: number): boolean {
    return deadlineAtMs - this.nowMs() < MIN_QUERY_TIMEOUT_MS;
  }

  private nowMs(): number {
    return (this.options.now ?? nowInstant)().epochMilliseconds;
  }
}
