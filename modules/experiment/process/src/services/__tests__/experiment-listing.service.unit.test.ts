import type { Dataset } from "@langwatch/dataset-contract";
import {
  isLegacyOnlineEvaluationWorkbenchState,
  type Experiment,
  type ExperimentRun,
  type ExperimentRunListingSummary,
} from "@langwatch/experiment-contract";
import type { WorkflowWithVersion } from "@langwatch/workflow-contract";
import { describe, expect, it } from "vitest";

import {
  experimentListKindOf,
  matchesExperimentListSearch,
} from "../../rules/experiment-evaluations-list.rules.ts";
import {
  ExperimentListingService,
  type ExperimentListingServiceOptions,
} from "../experiment-listing.service.ts";

type Options = ExperimentListingServiceOptions;
type ExperimentReads = Options["experiments"];
type WorkflowLinks = Options["links"];
type DatasetReads = Options["dataset"];
type PageQuery = Parameters<ExperimentReads["listEvaluationsPage"]>[0];
type SummaryQuery = Parameters<ExperimentReads["listRunSummaries"]>[0];
type CandidateQuery = Parameters<ExperimentReads["listEvaluationsCandidateIds"]>[0];

class NoExperiments implements ExperimentReads {
  getById(): Promise<Experiment> {
    return Promise.reject(new Error("no experiment is read by id here"));
  }
  getBySlug(): Promise<Experiment> {
    return Promise.reject(new Error("no experiment is read by slug here"));
  }
  listEvaluationsPage(
    _input: PageQuery,
  ): Promise<{ experiments: Experiment[]; totalHits: number }> {
    return Promise.resolve({ experiments: [], totalHits: 0 });
  }
  listEvaluationsCandidateIds(_input: CandidateQuery): Promise<string[]> {
    return Promise.resolve([]);
  }
  listRunSummaries(_input: SummaryQuery): Promise<Record<string, ExperimentRunListingSummary>> {
    return Promise.resolve({});
  }
  listRuns(
    _input: Parameters<ExperimentReads["listRuns"]>[0],
  ): Promise<Record<string, ExperimentRun[]>> {
    return Promise.resolve({});
  }
}

class NoWorkflows implements WorkflowLinks {
  findWorkflow(): Promise<WorkflowWithVersion | null> {
    return Promise.resolve(null);
  }
}

class NoDatasets implements DatasetReads {
  getByIds(): Promise<Dataset[]> {
    return Promise.resolve([]);
  }
}

describe("ExperimentListingService", () => {
  describe("given a lookup with neither an experiment id nor a slug", () => {
    /** @scenario "A lookup naming neither an id nor a slug is refused" */
    it("refuses as validation_error (400)", async () => {
      const listing = ExperimentListingService.create({
        experiments: new NoExperiments(),
        links: new NoWorkflows(),
        dataset: new NoDatasets(),
      });

      await expect(listing.getByIdOrSlug({ projectId: "project-1" })).rejects.toMatchObject({
        code: "validation_error",
        httpStatus: 400,
      });
    });
  });
});

/** About 1 MB of saved state: a workbench with an inline dataset, or a workflow's DSL. */
const largeBlob = () => ({
  rows: Array.from({ length: 2_000 }, (_, index) => ({
    question: `question ${index} `.repeat(25),
  })),
});

const experimentOf = ({
  index,
  workflowId = null,
  workbenchState = null,
}: {
  index: number;
  workflowId?: string | null;
  workbenchState?: Experiment["workbenchState"];
}): Experiment => ({
  id: `experiment-${index}`,
  name: `Experiment ${index}`,
  type: workflowId ? "BATCH_EVALUATION_V2" : "EVALUATIONS_V3",
  slug: `experiment-${index}`,
  projectId: "project-1",
  workflowId,
  createdAt: new Date(1_000 + index),
  updatedAt: new Date(2_000 + index),
  archivedAt: null,
  workbenchState,
  workbenchVersion: 3,
});

const summaryOfRuns = (runs: ExperimentRun[]): ExperimentRunListingSummary => {
  const latest = runs
    .slice()
    .toSorted((a, b) => b.timestamps.createdAt - a.timestamps.createdAt)[0];
  return {
    runsCount: runs.length,
    latestRun: latest ? { timestamps: latest.timestamps } : null,
  };
};

class StoredExperiments extends NoExperiments {
  readonly pageQueries: PageQuery[] = [];
  readonly summaryQueries: SummaryQuery[] = [];
  readonly candidateQueries: CandidateQuery[] = [];
  readonly runQueries: SummaryQuery[] = [];

  constructor(
    private readonly experiments: Experiment[],
    private readonly options: {
      runs?: Record<string, ExperimentRun[]>;
      summaries?: Record<string, ExperimentRunListingSummary>;
    } = {},
  ) {
    super();
  }

  override listEvaluationsPage(
    input: PageQuery,
  ): Promise<{ experiments: Experiment[]; totalHits: number }> {
    this.pageQueries.push(input);
    const matched = this.experiments
      .filter(
        (experiment) =>
          experiment.projectId === input.projectId &&
          !isLegacyOnlineEvaluationWorkbenchState(experiment.workbenchState) &&
          (input.experimentIds === undefined || input.experimentIds.includes(experiment.id)) &&
          (input.kinds === undefined || input.kinds.includes(experimentListKindOf(experiment))) &&
          (input.search === undefined || matchesExperimentListSearch(experiment, input.search)),
      )
      .toSorted(
        (a, b) => b.updatedAt.getTime() - a.updatedAt.getTime() || b.id.localeCompare(a.id),
      );
    const skip = Math.max(0, Math.trunc(input.skip));
    const take = Math.max(0, Math.trunc(input.take));
    return Promise.resolve({
      experiments: matched.slice(skip, skip + take),
      totalHits: matched.length,
    });
  }

  override listEvaluationsCandidateIds(input: CandidateQuery): Promise<string[]> {
    this.candidateQueries.push(input);
    return Promise.resolve(
      this.experiments
        .filter(
          (experiment) =>
            experiment.projectId === input.projectId &&
            !isLegacyOnlineEvaluationWorkbenchState(experiment.workbenchState) &&
            (input.kinds === undefined ||
              input.kinds.length === 0 ||
              input.kinds.includes(experimentListKindOf(experiment))) &&
            (input.search === undefined || matchesExperimentListSearch(experiment, input.search)),
        )
        .toSorted(
          (a, b) => b.updatedAt.getTime() - a.updatedAt.getTime() || b.id.localeCompare(a.id),
        )
        .map((experiment) => experiment.id),
    );
  }

  override listRunSummaries(
    input: SummaryQuery,
  ): Promise<Record<string, ExperimentRunListingSummary>> {
    this.summaryQueries.push(input);
    const runs = this.options.runs ?? {};
    const summaries: Record<string, ExperimentRunListingSummary> = {
      ...Object.fromEntries(
        Object.entries(runs).map(([experimentId, list]) => [experimentId, summaryOfRuns(list)]),
      ),
      ...this.options.summaries,
    };
    return Promise.resolve(
      Object.fromEntries(
        Object.entries(summaries).filter(
          ([experimentId]) =>
            input.experimentIds === undefined || input.experimentIds.includes(experimentId),
        ),
      ),
    );
  }

  override listRuns(
    input: Parameters<ExperimentReads["listRuns"]>[0],
  ): Promise<Record<string, ExperimentRun[]>> {
    this.runQueries.push(input);
    const runs = this.options.runs ?? {};
    return Promise.resolve(
      Object.fromEntries(
        Object.entries(runs).filter(([experimentId]) => input.experimentIds.includes(experimentId)),
      ),
    );
  }
}

class LargeWorkflows implements WorkflowLinks {
  readonly read: string[] = [];
  findWorkflow({ id }: { id: string }): Promise<WorkflowWithVersion | null> {
    this.read.push(id);
    const at = new Date(1_000);
    return Promise.resolve({
      id,
      projectId: "project-1",
      name: "Support agent",
      icon: null,
      description: null,
      latestVersionId: `${id}-v1`,
      currentVersionId: `${id}-v1`,
      publishedId: null,
      publishedById: null,
      copiedFromWorkflowId: null,
      isEvaluator: false,
      isComponent: false,
      archivedAt: null,
      createdAt: at,
      updatedAt: at,
      currentVersion: {
        id: `${id}-v1`,
        workflowId: id,
        projectId: "project-1",
        version: "1",
        autoSaved: false,
        commitMessage: "first",
        authorId: null,
        parentId: null,
        dsl: { version: "1", name: "Support agent", nodes: [], edges: [], state: largeBlob() },
        createdAt: at,
        updatedAt: at,
      },
    });
  }
}

class OneDataset implements DatasetReads {
  getByIds(): Promise<Dataset[]> {
    return Promise.resolve([{ id: "dataset-1", name: "Support questions" } as Dataset]);
  }
}

const runOf = ({
  experimentId = "experiment-0",
  runId = "run-1",
  createdAt = 5_000,
  finishedAt,
  stoppedAt,
  updatedAt = createdAt + 1_000,
}: {
  experimentId?: string;
  runId?: string;
  createdAt?: number;
  finishedAt?: number | null;
  stoppedAt?: number | null;
  updatedAt?: number;
}): ExperimentRun => ({
  experimentId,
  runId,
  workflowVersion: null,
  timestamps: {
    createdAt,
    updatedAt,
    finishedAt: finishedAt ?? null,
    stoppedAt: stoppedAt ?? null,
  },
  summary: { evaluations: { exact: { name: "Exact match", averageScore: 0.8 } } },
});

describe("ExperimentListingService.listForEvaluations", () => {
  describe("given experiments whose saved workbench and workflow are large", () => {
    /** @scenario "The experiments list carries only what its table draws" */
    it("answers rows of a few hundred bytes with no saved state", async () => {
      const listing = ExperimentListingService.create({
        experiments: new StoredExperiments(
          [
            experimentOf({ index: 0, workbenchState: { task: "llm_app", ...largeBlob() } }),
            experimentOf({ index: 1, workflowId: "workflow-1" }),
          ],
          { runs: { "experiment-0": [runOf({})] } },
        ),
        links: new LargeWorkflows(),
        dataset: new OneDataset(),
      });

      const page = await listing.listForEvaluations({ projectId: "project-1" });

      expect(JSON.stringify(page).length).toBeLessThan(2_000);
      const [workbenchRow, workflowRow] = page.experiments;
      expect(workbenchRow).toMatchObject({
        name: "Experiment 0",
        type: "EVALUATIONS_V3",
        workbenchState: { task: "llm_app" },
        runsSummary: { count: 1, primaryMetric: { name: "Exact match" } },
        updatedAt: 5_000,
      });
      expect(workflowRow).toMatchObject({
        workflowId: "workflow-1",
        workbenchState: null,
      });
      for (const row of page.experiments) {
        expect(row).not.toHaveProperty("workflow");
        expect(row).not.toHaveProperty("workbenchVersion");
      }
    });
  });

  describe("given a project with 30 workflow experiments", () => {
    /** @scenario "The experiments list reads workflows only for the experiments on its page" */
    it("reads the workflows of the 25 on the first page only", async () => {
      const workflows = new LargeWorkflows();
      const listing = ExperimentListingService.create({
        experiments: new StoredExperiments(
          Array.from({ length: 30 }, (_, index) =>
            experimentOf({ index, workflowId: `workflow-${index}` }),
          ),
        ),
        links: workflows,
        dataset: new OneDataset(),
      });

      const page = await listing.listForEvaluations({ projectId: "project-1", pageSize: 25 });

      expect(page.totalHits).toBe(30);
      expect(page.experiments).toHaveLength(25);
      expect(workflows.read).toHaveLength(25);
    });

    /** @scenario "A page of the experiments list reads only the experiments on it" */
    it("asks storage for the requested page and no other", async () => {
      const stored = new StoredExperiments(
        Array.from({ length: 30 }, (_, index) =>
          experimentOf({ index, workflowId: `workflow-${index}` }),
        ),
      );
      const workflows = new LargeWorkflows();
      const listing = ExperimentListingService.create({
        experiments: stored,
        links: workflows,
        dataset: new OneDataset(),
      });

      const page = await listing.listForEvaluations({
        projectId: "project-1",
        pageOffset: 25,
        pageSize: 25,
      });

      expect(stored.pageQueries).toEqual([{ projectId: "project-1", skip: 25, take: 25 }]);
      expect(page.experiments).toHaveLength(5);
      expect(page.totalHits).toBe(30);
      expect(workflows.read).toHaveLength(5);
    });

    /** @scenario "A page past the last matching experiment is empty" */
    it("answers an empty page with the total still reported", async () => {
      const stored = new StoredExperiments(
        Array.from({ length: 30 }, (_, index) =>
          experimentOf({ index, workflowId: `workflow-${index}` }),
        ),
      );
      const workflows = new LargeWorkflows();
      const listing = ExperimentListingService.create({
        experiments: stored,
        links: workflows,
        dataset: new OneDataset(),
      });

      const page = await listing.listForEvaluations({
        projectId: "project-1",
        pageOffset: 30,
        pageSize: 25,
      });

      expect(page).toEqual({ experiments: [], totalHits: 30 });
      expect(workflows.read).toEqual([]);
      expect(stored.summaryQueries).toEqual([]);
    });
  });

  describe("given a project with several experiment kinds", () => {
    const kinds = [
      experimentOf({ index: 0, workflowId: "workflow-0" }),
      experimentOf({ index: 1, workbenchState: { task: "llm_app" } }),
      experimentOf({ index: 2 }),
      experimentOf({ index: 3, workbenchState: { task: "real_time" } }),
    ];

    /** @scenario "The experiments list narrows on the server before it cuts a page" */
    it("passes the search and kind filters to storage and counts only matches", async () => {
      const stored = new StoredExperiments(kinds);
      const listing = ExperimentListingService.create({
        experiments: stored,
        links: new NoWorkflows(),
        dataset: new NoDatasets(),
      });

      const page = await listing.listForEvaluations({
        projectId: "project-1",
        search: "llm",
        kinds: ["LLM app experiment"],
        pageSize: 1,
      });

      expect(stored.pageQueries).toEqual([
        {
          projectId: "project-1",
          skip: 0,
          take: 1,
          search: "llm",
          kinds: ["LLM app experiment"],
        },
      ]);
      expect(page.totalHits).toBe(1);
      expect(page.experiments.map((row) => row.id)).toEqual(["experiment-1"]);
    });

    /** @scenario "A search matches an experiment by its name, slug or kind label" */
    it("matches the search text against each experiment's name, slug and kind", async () => {
      const stored = new StoredExperiments(kinds);
      const listing = ExperimentListingService.create({
        experiments: stored,
        links: new NoWorkflows(),
        dataset: new NoDatasets(),
      });

      const bySlug = await listing.listForEvaluations({
        projectId: "project-1",
        search: "EXPERIMENT-2",
      });
      const byKind = await listing.listForEvaluations({
        projectId: "project-1",
        search: "workbench",
      });

      expect(bySlug.experiments.map((row) => row.id)).toEqual(["experiment-2"]);
      expect(byKind.experiments.map((row) => row.id)).toEqual(["experiment-2"]);
    });

    /** @scenario "The server filters by the latest run's state before paging" */
    it("keeps only experiments whose latest run is in the asked states", async () => {
      const nowMs = 100_000;
      const stored = new StoredExperiments(
        [experimentOf({ index: 0 }), experimentOf({ index: 1 }), experimentOf({ index: 2 })],
        {
          summaries: {
            "experiment-0": {
              runsCount: 1,
              latestRun: {
                timestamps: { createdAt: 1_000, updatedAt: nowMs - 1_000, finishedAt: null },
              },
            },
            "experiment-1": {
              runsCount: 1,
              latestRun: {
                timestamps: { createdAt: 2_000, updatedAt: 2_000, finishedAt: 3_000 },
              },
            },
            "experiment-2": {
              runsCount: 1,
              latestRun: {
                timestamps: { createdAt: 3_000, updatedAt: nowMs - 10 * 60 * 1000 },
              },
            },
          },
        },
      );
      const listing = ExperimentListingService.create({
        experiments: stored,
        links: new NoWorkflows(),
        dataset: new NoDatasets(),
        nowMs: () => nowMs,
      });

      const page = await listing.listForEvaluations({
        projectId: "project-1",
        statuses: ["running", "completed"],
      });

      expect(stored.candidateQueries).toEqual([{ projectId: "project-1" }]);
      expect(stored.summaryQueries).toEqual([
        {
          projectId: "project-1",
          experimentIds: ["experiment-2", "experiment-1", "experiment-0"],
        },
      ]);
      expect(stored.pageQueries).toEqual([
        {
          projectId: "project-1",
          skip: 0,
          take: 25,
          experimentIds: ["experiment-0", "experiment-1"],
        },
      ]);
      expect(page.experiments.map((row) => row.id)).toEqual(["experiment-1", "experiment-0"]);
      expect(page.totalHits).toBe(2);
    });
  });

  describe("given a row whose runs are older than the runs the server read", () => {
    /** @scenario "A row whose runs are older than the run read still shows its runs" */
    it("takes the count and latest run from the run summary", async () => {
      const oldRun = runOf({ createdAt: 5_000, finishedAt: 6_000 });
      const listing = ExperimentListingService.create({
        experiments: new StoredExperiments([experimentOf({ index: 0 })], {
          runs: {},
          summaries: {
            "experiment-0": {
              runsCount: 2,
              latestRun: { timestamps: oldRun.timestamps },
            },
          },
        }),
        links: new NoWorkflows(),
        dataset: new NoDatasets(),
      });

      const page = await listing.listForEvaluations({ projectId: "project-1" });

      expect(page.experiments[0]).toMatchObject({
        runsSummary: {
          count: 2,
          latestRun: { timestamps: oldRun.timestamps },
        },
        updatedAt: 5_000,
      });
    });
  });

  describe("given the latest run of every experiment", () => {
    /** @scenario "The server filters by the latest run's state before paging" */
    it("reads an empty page without asking for runs when no run has the asked state", async () => {
      const stored = new StoredExperiments([experimentOf({ index: 0 })], {
        summaries: {
          "experiment-0": {
            runsCount: 1,
            latestRun: { timestamps: { createdAt: 1_000, updatedAt: 1_000, finishedAt: 2_000 } },
          },
        },
      });
      const listing = ExperimentListingService.create({
        experiments: stored,
        links: new NoWorkflows(),
        dataset: new NoDatasets(),
        nowMs: () => 100_000,
      });

      const page = await listing.listForEvaluations({
        projectId: "project-1",
        statuses: ["running"],
      });

      expect(page).toEqual({ experiments: [], totalHits: 0 });
      expect(stored.pageQueries).toEqual([]);
      expect(stored.runQueries).toEqual([]);
    });
  });
});
