/**
 * The experiments a project lists, and the one a lookup names by id or slug.
 * Spec: modules/experiment/specs/experiment-service.feature.
 */
import type { Dataset, DatasetApi } from "@langwatch/dataset-contract";
import {
  experimentEvaluationsListInputSchema,
  ExperimentIdOrSlugRequiredError,
  type Experiment,
  type ExperimentEvaluationsListInput,
  type ExperimentEvaluationsListPage,
  type ExperimentIdOrSlugInput,
  type ExperimentRunListingSummary,
} from "@langwatch/experiment-contract";
import { nowInstant } from "@langwatch/time";

import type { ExperimentWorkflowLinkService } from "../features/workflow/services/experiment-workflow-link.service.ts";
import {
  evaluationsListRowOf,
  experimentListRunStatusOf,
  extractDatasetId,
  leadingEvaluationsOf,
} from "../rules/experiment-evaluations-list.rules.ts";
import type { ExperimentService } from "./experiment.service.ts";

export type ExperimentListingServiceOptions = {
  experiments: Pick<
    ExperimentService,
    "getById" | "getBySlug" | "listEvaluationsPage" | "listRunSummaries" | "listRuns"
  >;
  links: Pick<ExperimentWorkflowLinkService, "findWorkflow">;
  dataset: Pick<DatasetApi, "getByIds">;
  /** The current time used to read a run's status; defaults to the clock. */
  nowMs?: () => number;
};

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
    const pageOffset = query.pageOffset ?? 0;
    const pageSize = query.pageSize ?? 25;
    const search = query.search?.trim() || undefined;
    const kinds = query.kinds && query.kinds.length > 0 ? query.kinds : undefined;
    const statuses = query.statuses && query.statuses.length > 0 ? query.statuses : undefined;

    let summariesByExperimentId: Record<string, ExperimentRunListingSummary> | undefined;
    let statusExperimentIds: string[] | undefined;
    if (statuses) {
      summariesByExperimentId = await this.options.experiments.listRunSummaries({
        projectId: query.projectId,
      });
      const nowMs = this.nowMs();
      statusExperimentIds = Object.entries(summariesByExperimentId)
        .filter(([, summary]) => {
          const status = experimentListRunStatusOf({ summary, nowMs });
          return status !== "none" && statuses.includes(status);
        })
        .map(([experimentId]) => experimentId);
      if (statusExperimentIds.length === 0) return { experiments: [], totalHits: 0 };
    }

    const page = await this.options.experiments.listEvaluationsPage({
      projectId: query.projectId,
      skip: pageOffset,
      take: pageSize,
      ...(search === undefined ? {} : { search }),
      ...(kinds === undefined ? {} : { kinds }),
      ...(statusExperimentIds === undefined ? {} : { experimentIds: statusExperimentIds }),
    });
    if (page.experiments.length === 0) {
      return { experiments: [], totalHits: page.totalHits };
    }

    const pagedExperiments = page.experiments;
    const pageIds = pagedExperiments.map((experiment) => experiment.id);
    if (summariesByExperimentId === undefined) {
      summariesByExperimentId = await this.options.experiments.listRunSummaries({
        projectId: query.projectId,
        experimentIds: pageIds,
      });
    }

    // Only the page's workflows are read, and only for the dataset their entry node names.
    const datasetIdByExperimentId = new Map(
      await Promise.all(
        pagedExperiments.map(async (experiment) => {
          const workflow = experiment.workflowId
            ? await this.options.links.findWorkflow({
                id: experiment.workflowId,
                projectId: query.projectId,
                includeVersion: true,
              })
            : null;
          return [experiment.id, extractDatasetId(workflow?.currentVersion?.dsl)] as const;
        }),
      ),
    );
    const datasetIds = [...datasetIdByExperimentId.values()].filter((id): id is string => !!id);

    const datasetsById = Object.fromEntries(
      (await this.options.dataset.getByIds({ projectId: query.projectId, datasetIds })).map(
        (dataset: Dataset) => [dataset.id, { id: dataset.id, name: dataset.name }],
      ),
    );

    const runsByExperimentId = await this.options.experiments.listRuns({
      projectId: query.projectId,
      experimentIds: pageIds,
    });

    const experimentsWithDatasetsAndRuns = pagedExperiments
      .map((experiment) => {
        const runs = runsByExperimentId[experiment.id] ?? [];
        const summary = summariesByExperimentId?.[experiment.id];
        const latestRun = summary?.latestRun ?? undefined;
        const primaryMetric = leadingEvaluationsOf(runs)[0];
        const datasetId = datasetIdByExperimentId.get(experiment.id);

        return {
          ...evaluationsListRowOf(experiment),
          runsSummary: {
            count: summary?.runsCount ?? runs.length,
            primaryMetric,
            latestRun: { timestamps: latestRun?.timestamps },
          },
          dataset: datasetId ? datasetsById[datasetId] : undefined,
          updatedAt: latestRun?.timestamps.createdAt ?? experiment.updatedAt.getTime(),
        };
      })
      .toSorted((a, b) => b.updatedAt - a.updatedAt);

    return { experiments: experimentsWithDatasetsAndRuns, totalHits: page.totalHits };
  }

  private nowMs(): number {
    return this.options.nowMs?.() ?? nowInstant().epochMilliseconds;
  }
}
