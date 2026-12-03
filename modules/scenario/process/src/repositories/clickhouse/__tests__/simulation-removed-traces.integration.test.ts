/**
 * @vitest-environment node
 * @see modules/trace/specs/trace-removal.feature
 * The Simulations reads over the migrated ClickHouse once traces of a run were archived or deleted
 * (ADR-217): the run is hidden when none is left, else shown without the removed traces.
 */
import { randomUUID } from "node:crypto";

import { type ClickHouseClient, createClient } from "@clickhouse/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { ResultAtomsClickHouseRepository } from "../clickhouse.result-atoms.repository.ts";
import { SimulationClickHouseRepository } from "../simulation-clickhouse.repository.ts";
import { scenarioClickHouseOver } from "./simulation-clickhouse-rows.fixture.ts";

const clickHouseUrl =
  process.env.LANGWATCH_TEST_CLICKHOUSE_URL ??
  process.env.TEST_CLICKHOUSE_URL ??
  process.env.CI_CLICKHOUSE_URL;

const tag = randomUUID();
const start = Date.now() - 60_000;
const SET = "set";

let client: ClickHouseClient;
let simulations: SimulationClickHouseRepository;
let atoms: ResultAtomsClickHouseRepository;

interface SeededRun {
  projectId: string;
  runId: string;
  /** One message per entry; '' is a message that names no trace. */
  messageTraceIds: string[];
  minute?: number;
  metadata?: Record<string, unknown>;
}

async function seedRun({ projectId, runId, messageTraceIds, minute = 0, metadata }: SeededRun) {
  const at = new Date(start - minute * 60_000);
  await client.insert({
    table: "simulation_runs",
    format: "JSONEachRow",
    values: [
      {
        ProjectionId: `${projectId}:${runId}`,
        TenantId: projectId,
        ScenarioRunId: runId,
        ScenarioId: `scenario-${runId}`,
        BatchRunId: `batch-${runId}`,
        ScenarioSetId: SET,
        Version: "v1",
        Status: "SUCCESS",
        Name: runId,
        Description: "described",
        Metadata: metadata ? JSON.stringify(metadata) : null,
        "Messages.Id": messageTraceIds.map((_, index) => `message-${index}`),
        "Messages.Role": messageTraceIds.map((_, index) => (index % 2 ? "assistant" : "user")),
        "Messages.Content": messageTraceIds.map((traceId) => `said in ${traceId || "no trace"}`),
        "Messages.TraceId": messageTraceIds,
        "Messages.Rest": messageTraceIds.map(() => "{}"),
        TraceIds: [...new Set(messageTraceIds.filter((traceId) => traceId !== ""))],
        Verdict: "success",
        Reasoning: "quotes the conversation",
        MetCriteria: ["greets"],
        UnmetCriteria: [],
        "Criteria.Criterion": ["greets"],
        "Criteria.Requirement": [""],
        "Criteria.Status": ["passed"],
        "Criteria.Reasoning": ["quotes the greeting"],
        "Evaluations.EvaluatorId": ["evaluator"],
        "Evaluations.Name": ["Evaluator"],
        "Evaluations.Status": ["processed"],
        "Evaluations.Required": [1],
        "Evaluations.Passed": [1],
        "Evaluations.Score": [0.9],
        "Evaluations.Label": ["good"],
        "Evaluations.Details": ["quotes the answer"],
        "Evaluations.CostAmount": [null],
        "Evaluations.CostCurrency": [""],
        "Evaluations.InputsJson": [JSON.stringify({ input: "the question" })],
        DurationMs: "1500",
        TotalCost: 0.25,
        StartedAt: at,
        CreatedAt: at,
        UpdatedAt: at,
        FinishedAt: at,
        ArchivedAt: null,
        LastSnapshotOccurredAt: new Date(0),
      },
    ],
  });
}

async function remove({
  projectId,
  traceIds,
  state = "archived",
}: {
  projectId: string;
  traceIds: string[];
  state?: "archived" | "restored" | "deleted";
}) {
  const now = new Date();
  await client.insert({
    table: "trace_removals",
    format: "JSONEachRow",
    values: traceIds.map((traceId) => ({
      TenantId: projectId,
      TraceId: traceId,
      State: state,
      OccurredAt: now,
      RemovedAt: now,
      RemovedByUserId: "user",
      RequestId: randomUUID(),
      UpdatedAt: now,
    })),
  });
}

const atomsOf = (projectId: string) =>
  atoms.listAtoms({
    filter: { projectId, startDate: start - 86_400_000, endDate: start + 86_400_000 },
    limit: 50,
  });

/** Every list, count and by-id read the pages and the API make, as the run ids it names. */
async function runIdsEverywhere({ projectId, runId }: { projectId: string; runId: string }) {
  const batchRunId = `batch-${runId}`;
  const [byId, history, summary, batch, all, page, suites, count, exported, list, results, sets] =
    await Promise.all([
      simulations.findScenarioRunData({ projectId, scenarioRunId: runId }),
      simulations.listBatchHistoryForScenarioSet({ projectId, scenarioSetId: SET }),
      simulations.findBatchSummary({ projectId, batchRunId }),
      simulations.findRunDataForBatchRun({ projectId, batchRunId }),
      simulations.findAllRunDataForScenarioSet({ projectId, scenarioSetId: SET }),
      simulations.listRunDataForScenarioSet({ projectId, scenarioSetId: SET }),
      simulations.findRunDataForAllSuites({ projectId }),
      simulations.findBatchRunCountForScenarioSet({ projectId, scenarioSetId: SET }),
      simulations.listRunsForExport({ projectId, limit: 50 }),
      atomsOf(projectId),
      simulations.findLastResultSummaries({ projectId }),
      simulations.findScenarioSetsData({ projectId }),
    ]);
  return {
    byId: byId !== null,
    history: history.totalCount + history.batches.length,
    summary: summary !== null,
    batch: batch.changed ? batch.runs.length : -1,
    all: all.length,
    page: page.runs.length,
    suites: suites.changed ? suites.runs.length : -1,
    count,
    exported: exported.runs.length,
    exportCount: await simulations.countRunsForExport({ projectId }),
    external: (await simulations.findExternalSetSummaries({ projectId })).length,
    atoms: list.atoms.length,
    results: results.length,
    sets: sets.length,
  };
}

const SHOWN_EVERYWHERE = {
  byId: true,
  history: 2,
  summary: true,
  batch: 1,
  all: 1,
  page: 1,
  suites: 1,
  count: 1,
  exported: 1,
  exportCount: 1,
  external: 1,
  atoms: 1,
  results: 1,
  sets: 1,
};
const HIDDEN_EVERYWHERE = {
  byId: false,
  history: 0,
  summary: false,
  batch: 0,
  all: 0,
  page: 0,
  suites: 0,
  count: 0,
  exported: 0,
  exportCount: 0,
  external: 0,
  atoms: 0,
  results: 0,
  sets: 0,
};

describe.skipIf(!clickHouseUrl)("the Simulations reads of a run with removed traces", () => {
  beforeAll(() => {
    client = createClient({
      url: clickHouseUrl,
      clickhouse_settings: { date_time_input_format: "best_effort" },
    });
    simulations = SimulationClickHouseRepository.create(scenarioClickHouseOver(client));
    atoms = ResultAtomsClickHouseRepository.create(scenarioClickHouseOver(client));
  });

  afterAll(async () => {
    for (const table of ["simulation_runs", "trace_removals"]) {
      await client.command({
        query: `ALTER TABLE ${table} DELETE WHERE startsWith(TenantId, {tag:String})`,
        query_params: { tag },
      });
    }
    await client.close();
  });

  describe("given one of a run's two traces is archived", () => {
    /** @scenario A simulation run keeps the turns of its remaining traces */
    it("shows the run without the removed trace or any prose that could quote it", async () => {
      const projectId = `${tag}-partly`;
      await seedRun({
        projectId,
        runId: "run",
        messageTraceIds: ["", "gone", "gone", "kept", "kept"],
        metadata: {
          note: "nightly",
          audioUrl: "/recording",
          langwatch: {
            targetReferenceId: "agent",
            hooks: { setup: { status: "ok", durationMs: 5, traceId: "hook", state: { a: 1 } } },
          },
        },
      });
      expect(await runIdsEverywhere({ projectId, runId: "run" })).toEqual(SHOWN_EVERYWHERE);

      await remove({ projectId, traceIds: ["gone"] });

      expect(await runIdsEverywhere({ projectId, runId: "run" })).toEqual(SHOWN_EVERYWHERE);
      const run = await simulations.findScenarioRunData({ projectId, scenarioRunId: "run" });
      expect(run?.messages.map((message) => message.content)).toEqual([
        "said in kept",
        "said in kept",
      ]);
      expect(run?.messages.map((message) => message.trace_id)).toEqual(["kept", "kept"]);
      expect(run).toMatchObject({
        status: "SUCCESS",
        totalCost: 0.25,
        durationInMs: 1500,
        messagesTruncated: false,
        results: {
          verdict: "success",
          metCriteria: ["greets"],
          criteria: [{ criterion: "greets", status: "passed", reasoning: "" }],
          evaluations: [{ name: "Evaluator", score: 0.9, label: "good" }],
        },
        metadata: {
          note: "nightly",
          langwatch: {
            targetReferenceId: "agent",
            hooks: { setup: { status: "ok", durationMs: 5 } },
          },
        },
      });

      const pages = await Promise.all([
        simulations.findScenarioRunData({ projectId, scenarioRunId: "run" }),
        simulations.listBatchHistoryForScenarioSet({ projectId, scenarioSetId: SET }),
        simulations.findRunDataForBatchRun({ projectId, batchRunId: "batch-run" }),
        simulations.findAllRunDataForScenarioSet({ projectId, scenarioSetId: SET }),
        simulations.listRunDataForScenarioSet({ projectId, scenarioSetId: SET }),
        simulations.findRunDataForAllSuites({ projectId, shouldIncludeMessages: true }),
        simulations.listRunsForExport({ projectId, limit: 50 }),
      ]);
      for (const answer of pages) {
        const text = JSON.stringify(answer);
        expect(text).toContain("said in kept");
        expect(text).not.toMatch(/gone|no trace|quotes|the question|recording|"state"|"hook"/);
      }
    });

    /** @scenario A simulation run keeps the turns of its remaining traces */
    it("fills the six messages of a list row from what is left, and counts only those", async () => {
      const projectId = `${tag}-sliced`;
      await seedRun({
        projectId,
        runId: "run",
        messageTraceIds: [
          ...Array.from({ length: 6 }, () => "gone"),
          ...Array.from({ length: 6 }, () => "kept"),
        ],
      });
      await remove({ projectId, traceIds: ["gone"] });

      const { runs } = await simulations.listRunDataForScenarioSet({
        projectId,
        scenarioSetId: SET,
      });

      expect(runs[0]?.messages).toHaveLength(6);
      expect(runs[0]?.messagesTruncated).toBe(false);
    });
  });

  describe("given every trace of a run is archived or deleted", () => {
    /** @scenario A simulation run is hidden once all its traces are removed */
    it("leaves the run out of every read, and only for that project", async () => {
      const projectId = `${tag}-all`;
      const otherProjectId = `${tag}-all-other`;
      for (const id of [projectId, otherProjectId]) {
        await seedRun({ projectId: id, runId: "run", messageTraceIds: ["", "one", "two"] });
      }
      await remove({ projectId, traceIds: ["one"] });
      await remove({ projectId, traceIds: ["two"], state: "deleted" });

      expect(await runIdsEverywhere({ projectId, runId: "run" })).toEqual(HIDDEN_EVERYWHERE);
      expect(await runIdsEverywhere({ projectId: otherProjectId, runId: "run" })).toEqual(
        SHOWN_EVERYWHERE,
      );
      expect(await simulations.hasRemovedTrace({ projectId, scenarioRunId: "run" })).toBe(true);
      expect(
        await simulations.hasRemovedTrace({ projectId: otherProjectId, scenarioRunId: "run" }),
      ).toBe(false);
    });

    /** @scenario A restored trace brings its simulation run back */
    it("shows the run whole again after a restore, and reports both as a change", async () => {
      const projectId = `${tag}-restored`;
      await seedRun({ projectId, runId: "run", messageTraceIds: ["", "one"] });
      const before = await simulations.findLastUpdatedAt({ projectId });

      await remove({ projectId, traceIds: ["one"] });
      const archived = await simulations.findLastUpdatedAt({ projectId });
      expect(await runIdsEverywhere({ projectId, runId: "run" })).toEqual(HIDDEN_EVERYWHERE);
      await new Promise((resolve) => setTimeout(resolve, 5));
      await remove({ projectId, traceIds: ["one"], state: "restored" });

      expect(await runIdsEverywhere({ projectId, runId: "run" })).toEqual(SHOWN_EVERYWHERE);
      const run = await simulations.findScenarioRunData({ projectId, scenarioRunId: "run" });
      expect(run?.messages).toHaveLength(2);
      expect(run?.results?.reasoning).toBe("quotes the conversation");
      expect(archived).toBeGreaterThan(before);
      expect(await simulations.findLastUpdatedAt({ projectId })).toBeGreaterThan(archived);
    });

    /** @scenario A hidden simulation run still counts as usage */
    it("keeps the run in the usage counts and in the archive of its set", async () => {
      const projectId = `${tag}-usage`;
      await seedRun({ projectId, runId: "run", messageTraceIds: ["one"] });
      await remove({ projectId, traceIds: ["one"] });

      expect(await simulations.countUsage({ projectIds: [projectId] })).toBe(1);
      expect(await simulations.countOrganizationRuns({ projectIds: [projectId] })).toBe(1);
      expect(
        await simulations.findRunCountsByProject({
          projectIds: [projectId],
          since: start - 86_400_000,
          until: start + 86_400_000,
        }),
      ).toEqual([{ projectId, runs: 1, suites: 1, failedRuns: 0 }]);
      expect(
        await simulations.findAllRunIdsForSet({ projectId, scenarioSetId: SET }),
      ).toMatchObject({ runIds: ["run"] });
    });
  });

  describe("given hidden runs between the ones a page lists", () => {
    /** @scenario A page of simulation runs stays full when runs are hidden */
    it("fills every page and counts only the runs that are shown", async () => {
      const projectId = `${tag}-paged`;
      for (let index = 0; index < 8; index++) {
        const runId = `run-${index}`;
        await seedRun({ projectId, runId, messageTraceIds: [`trace-${index}`], minute: index });
      }
      await remove({ projectId, traceIds: ["trace-0", "trace-1", "trace-3", "trace-6"] });

      const first = await simulations.listBatchHistoryForScenarioSet({
        projectId,
        scenarioSetId: SET,
        limit: 2,
      });
      const second = await simulations.listBatchHistoryForScenarioSet({
        projectId,
        scenarioSetId: SET,
        limit: 2,
        cursor: first.nextCursor,
      });

      expect(first.totalCount).toBe(4);
      expect(first.batches.map((batch) => batch.batchRunId)).toEqual([
        "batch-run-2",
        "batch-run-4",
      ]);
      expect(second.batches.map((batch) => batch.batchRunId)).toEqual([
        "batch-run-5",
        "batch-run-7",
      ]);
      expect(second.hasMore).toBe(false);
      const exported = await simulations.listRunsForExport({ projectId, limit: 3 });
      expect(exported.runs).toHaveLength(3);
      expect(await simulations.countRunsForExport({ projectId })).toBe(4);
    });
  });

  describe("given a run that names no trace", () => {
    /** @scenario A simulation run that names no trace is untouched */
    it("shows it whole while other traces of the project are removed", async () => {
      const projectId = `${tag}-untraced`;
      await seedRun({ projectId, runId: "run", messageTraceIds: ["", ""] });
      await remove({ projectId, traceIds: ["elsewhere"] });

      expect(await runIdsEverywhere({ projectId, runId: "run" })).toEqual(SHOWN_EVERYWHERE);
      const run = await simulations.findScenarioRunData({ projectId, scenarioRunId: "run" });
      expect(run?.messages).toHaveLength(2);
      expect(run?.results?.reasoning).toBe("quotes the conversation");
    });
  });
});
