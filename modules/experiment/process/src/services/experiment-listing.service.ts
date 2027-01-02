/**
 * The experiments a project lists, and the one a lookup names by id or slug.
 * Spec: modules/experiment/specs/experiment-service.feature.
 */
import type { Dataset, DatasetApi } from "@langwatch/dataset-contract";
import {
  experimentEvaluationsListInputSchema,
  experimentRunSummaryListInputSchema,
  ExperimentIdOrSlugRequiredError,
  type Experiment,
  type ExperimentEvaluationsListInput,
  type ExperimentEvaluationsListPage,
  type ExperimentIdOrSlugInput,
  type ExperimentListKind,
  type ExperimentListRunStatus,
  type ExperimentPage,
  type ExperimentRunListingSummary,
  type ExperimentRunSummaryListInput,
} from "@langwatch/experiment-contract";
import { nowInstant } from "@langwatch/time";

import type { ExperimentWorkflowLinkService } from "../features/workflow/services/experiment-workflow-link.service.ts";
import type { ExperimentRunRepository } from "../repositories/experiment-run.repository.ts";
import type {
  EvaluationsListCandidateQuery,
  EvaluationsListPageQuery,
  ExperimentRepository,
} from "../repositories/experiment.repository.ts";
import {
  evaluationsListRowOf,
  experimentListRunStatusOf,
  extractDatasetId,
  leadingEvaluationsOf,
  pickLatestRun,
} from "../rules/experiment-evaluations-list.rules.ts";
import type { ExperimentService } from "./experiment.service.ts";

export type ExperimentListingServiceOptions = {
  experiments: Pick<
    ExperimentService,
    | "getById"
    | "getBySlug"
    | "listEvaluationsPage"
    | "listEvaluationsCandidateIds"
    | "listRunSummaries"
    | "listRuns"
  >;
  links: Pick<ExperimentWorkflowLinkService, "findWorkflow">;
  dataset: Pick<DatasetApi, "getByIds">;
  /** The current time used to read a run's status; defaults to the clock. */
  nowMs?: () => number;
};

type RunStatusFilter = {
  summariesByExperimentId: Record<string, ExperimentRunListingSummary>;
  statusExperimentIds: string[];
};

type RunStatusFilterInput = {
  experiments: ExperimentListingServiceOptions["experiments"];
  projectId: string;
  filters: { search: string | undefined; kinds: readonly ExperimentListKind[] | undefined };
  statuses: readonly ExperimentListRunStatus[];
  nowMs: number;
};

async function runStatusFilterFor({
  experiments,
  projectId,
  filters,
  statuses,
  nowMs,
}: RunStatusFilterInput): Promise<RunStatusFilter> {
  // Read run summaries for the name/kind filter set only, so a one-row page does not make
  // ClickHouse group the project's retained run history before the page's own filters apply.
  const candidateIds = await experiments.listEvaluationsCandidateIds({
    projectId,
    ...(filters.search === undefined ? {} : { search: filters.search }),
    ...(filters.kinds === undefined ? {} : { kinds: filters.kinds }),
  });
  if (candidateIds.length === 0) return { summariesByExperimentId: {}, statusExperimentIds: [] };

  const summariesByExperimentId = await experiments.listRunSummaries({
    projectId,
    experimentIds: candidateIds,
  });
  const statusExperimentIds = Object.entries(summariesByExperimentId)
    .filter(([, summary]) => {
      const status = experimentListRunStatusOf({ summary, nowMs });
      return status !== "none" && statuses.includes(status);
    })
    .map(([experimentId]) => experimentId);
  return { summariesByExperimentId, statusExperimentIds };
}

async function datasetIdsForPage(
  links: ExperimentListingServiceOptions["links"],
  projectId: string,
  experiments: readonly Experiment[],
): Promise<Map<string, string | undefined>> {
  // Only the page's workflows are read, and only for the dataset their entry node names.
  return new Map(
    await Promise.all(
      experiments.map(async (experiment) => {
        const workflow = experiment.workflowId
          ? await links.findWorkflow({
              id: experiment.workflowId,
              projectId,
              includeVersion: true,
            })
          : null;
        return [experiment.id, extractDatasetId(workflow?.currentVersion?.dsl)] as const;
      }),
    ),
  );
}

type PageRowsInput = {
  options: ExperimentListingServiceOptions;
  projectId: string;
  experiments: Experiment[];
  summariesByExperimentId: Record<string, ExperimentRunListingSummary>;
};

async function listRowsForPage({
  options,
  projectId,
  experiments: pagedExperiments,
  summariesByExperimentId,
}: PageRowsInput): Promise<ExperimentEvaluationsListPage["experiments"]> {
  const pageIds = pagedExperiments.map((experiment) => experiment.id);
  const datasetIdByExperimentId = await datasetIdsForPage(
    options.links,
    projectId,
    pagedExperiments,
  );
  const datasetIds = [...datasetIdByExperimentId.values()].filter((id): id is string => !!id);

  const datasetsById = Object.fromEntries(
    (await options.dataset.getByIds({ projectId, datasetIds })).map((dataset: Dataset) => [
      dataset.id,
      { id: dataset.id, name: dataset.name },
    ]),
  );

  const runsByExperimentId = await options.experiments.listRuns({
    projectId,
    experimentIds: pageIds,
  });

  return pagedExperiments
    .map((experiment) => {
      const runs = runsByExperimentId[experiment.id] ?? [];
      const summary = summariesByExperimentId[experiment.id];
      // The summary and the detailed-run read observe the store at different times; keep the
      // latest-run evidence the summary carries, and fall back to the listed runs' newest one.
      const latestRunOf = pickLatestRun(runs);
      const latestRun =
        summary?.latestRun ?? (latestRunOf ? { timestamps: latestRunOf.timestamps } : undefined);
      const primaryMetric = leadingEvaluationsOf(runs)[0];
      const datasetId = datasetIdByExperimentId.get(experiment.id);

      return {
        ...evaluationsListRowOf(experiment),
        runsSummary: {
          count: summary?.runsCount ?? runs.length,
          /**
           * The total run history, distinct from the `latestRun` evidence that verifies the
           * newest run: the detail endpoint caps its rows, so the count is not a lower bound
           * the detail read must satisfy.
           */
          totalRuns: summary?.runsCount ?? runs.length,
          primaryMetric,
          latestRun: { timestamps: latestRun?.timestamps },
        },
        dataset: datasetId ? datasetsById[datasetId] : undefined,
        updatedAt: latestRun?.timestamps.createdAt ?? experiment.updatedAt.getTime(),
      };
    })
    .toSorted((a, b) => b.updatedAt - a.updatedAt);
}

export abstract class ExperimentListingReadsService {
  protected constructor(
    private readonly experimentRepository: ExperimentRepository,
    private readonly runRepository: ExperimentRunRepository,
  ) {}

  /** One page of the evaluations list, narrowed in storage before the page is cut. */
  listEvaluationsPage(input: EvaluationsListPageQuery): Promise<ExperimentPage> {
    return this.experimentRepository.listEvaluationsListPage(input);
  }

  /**
   * The list's project/search/kind filter set as ids, before status filtering or paging. The
   * status path reads run summaries for these ids only, so the run-history scan follows the
   * page's own name/kind filters instead of the whole project.
   */
  listEvaluationsCandidateIds(input: EvaluationsListCandidateQuery): Promise<string[]> {
    return this.experimentRepository.findEvaluationsListCandidateIds(input);
  }

  listRunSummaries(
    input: ExperimentRunSummaryListInput,
  ): Promise<Record<string, ExperimentRunListingSummary>> {
    return this.runRepository.findSummaries(experimentRunSummaryListInputSchema.parse(input));
  }
}

export class ExperimentListingService {
  static create(options: ExperimentListingServiceOptions): ExperimentListingService {
    return new ExperimentListingService(options);
  }

  private constructor(private readonly options: ExperimentListingServiceOptions) {}

  async getByIdOrSlug(input: ExperimentIdOrSlugInput): Promise<Experiment> {
    if (input.experimentId) {
      return this.options.experiments.getById({
        projectId: input.projectId,
        id: input.experimentId,
      });
    }
    if (input.experimentSlug) {
      return this.options.experiments.getBySlug({
        projectId: input.projectId,
        slug: input.experimentSlug,
      });
    }

    throw new ExperimentIdOrSlugRequiredError();
  }

  async listForEvaluations(
    input: ExperimentEvaluationsListInput,
  ): Promise<ExperimentEvaluationsListPage> {
    const query = experimentEvaluationsListInputSchema.parse(input);
    const search = query.search?.trim() || undefined;
    const kinds = query.kinds && query.kinds.length > 0 ? query.kinds : undefined;
    const statuses = query.statuses && query.statuses.length > 0 ? query.statuses : undefined;

    const statusFilter = statuses
      ? await runStatusFilterFor({
          experiments: this.options.experiments,
          projectId: query.projectId,
          filters: { search, kinds },
          statuses,
          nowMs: this.nowMs(),
        })
      : undefined;
    if (statusFilter?.statusExperimentIds.length === 0) {
      return { experiments: [], totalHits: 0 };
    }

    const page = await this.options.experiments.listEvaluationsPage({
      projectId: query.projectId,
      skip: query.pageOffset ?? 0,
      take: query.pageSize ?? 25,
      ...(search === undefined ? {} : { search }),
      ...(kinds === undefined ? {} : { kinds }),
      ...(statusFilter === undefined ? {} : { experimentIds: statusFilter.statusExperimentIds }),
    });
    if (page.experiments.length === 0) {
      return { experiments: [], totalHits: page.totalHits };
    }

    const summariesByExperimentId =
      statusFilter?.summariesByExperimentId ??
      (await this.options.experiments.listRunSummaries({
        projectId: query.projectId,
        experimentIds: page.experiments.map((experiment) => experiment.id),
      }));

    return {
      experiments: await listRowsForPage({
        options: this.options,
        projectId: query.projectId,
        experiments: page.experiments,
        summariesByExperimentId,
      }),
      totalHits: page.totalHits,
    };
  }

  private nowMs(): number {
    return this.options.nowMs?.() ?? nowInstant().epochMilliseconds;
  }
}
