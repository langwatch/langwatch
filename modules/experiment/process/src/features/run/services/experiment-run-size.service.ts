import type { ExperimentKind, ExperimentRunSizes } from "@langwatch/experiment-contract";
import { nowInstant, type Instant } from "@langwatch/time";

import type {
  ExperimentRunResultSize,
  ExperimentRunShape,
  ExperimentRunSizeRepository,
} from "../../../repositories/experiment-run-size.repository.ts";
import type { ExperimentRepository } from "../../../repositories/experiment.repository.ts";
import { foldRunSizes } from "../../../rules/experiment-run-size.rules.ts";

/** The newest runs of each experiment that are measured; the run count covers them all. */
export const MEASURED_RUNS_PER_EXPERIMENT = 50;
/** Runs whose results one query measures; the batches run one after the other. */
export const RUNS_PER_RESULT_SIZE_QUERY = 100;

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

  findKinds({ projectId }: { projectId: string }): Promise<ExperimentKind[]> {
    return this.options.experiments.findKinds({ projectId });
  }

  async findRunSizes({
    projectId,
    experimentIds,
  }: {
    projectId: string;
    experimentIds: readonly string[];
  }): Promise<ExperimentRunSizes[]> {
    if (experimentIds.length === 0) return [];
    const [totals, runs] = await Promise.all([
      this.options.sizes.findTotals({ projectId, experimentIds }),
      this.options.sizes.findNewestRuns({
        projectId,
        experimentIds,
        perExperiment: MEASURED_RUNS_PER_EXPERIMENT,
      }),
    ]);
    const results = await this.resultSizesOf({ projectId, runs });
    const totalsById = new Map(totals.map((row) => [row.experimentId, row]));
    const runsById = byExperiment(runs);
    const resultsById = byExperiment(results);
    const nowMs = (this.options.now ?? nowInstant)().epochMilliseconds;
    return experimentIds.map((experimentId) =>
      foldRunSizes({
        experimentId,
        totals: totalsById.get(experimentId),
        runs: runsById.get(experimentId) ?? [],
        results: new Map(
          (resultsById.get(experimentId) ?? []).map((result) => [result.runId, result]),
        ),
        nowMs,
      }),
    );
  }

  private async resultSizesOf({
    projectId,
    runs,
  }: {
    projectId: string;
    runs: readonly ExperimentRunShape[];
  }): Promise<ExperimentRunResultSize[]> {
    // Newest first across experiments, so each batch spans as few weeks of results as it can.
    const byAge = runs.toSorted((a, b) => b.createdAt - a.createdAt);
    const found: ExperimentRunResultSize[] = [];
    for (let start = 0; start < byAge.length; start += RUNS_PER_RESULT_SIZE_QUERY) {
      const batch = byAge.slice(start, start + RUNS_PER_RESULT_SIZE_QUERY);
      found.push(...(await this.options.sizes.findResultSizes({ projectId, runs: batch })));
    }
    return found;
  }
}

function byExperiment<Row extends { experimentId: string }>(
  rows: readonly Row[],
): ReadonlyMap<string, Row[]> {
  const grouped = new Map<string, Row[]>();
  for (const row of rows) {
    const held = grouped.get(row.experimentId);
    if (held) held.push(row);
    else grouped.set(row.experimentId, [row]);
  }
  return grouped;
}
