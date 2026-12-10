/**
 * @see modules/evaluation/specs/evaluator-platform-usage.feature
 * The platform-wide type usage read walks the shared ClickHouse and every private one.
 */
import { describe, expect, it } from "vitest";

import type {
  EvaluationClickHouseClient,
  EvaluationClickHouseQuery,
} from "../clickhouse.evaluation-session.store.ts";
import { ClickHouseMonitorPerformanceRepository } from "../monitor-performance.repository.ts";

const SHARED = "shared";

/** One placement's answer per routed organization; the shared one answers under `shared`. */
function placementsAnswering(answers: Record<string, unknown[] | Error>) {
  const asked: string[] = [];
  const client: EvaluationClickHouseClient = {
    insert: () => Promise.reject(new Error("the usage read never inserts")),
    query: async (input: EvaluationClickHouseQuery) => {
      const placement = input.organizationId ?? SHARED;
      asked.push(placement);
      const answer = answers[placement] ?? [];
      if (answer instanceof Error) throw answer;
      return { json: async <T>() => answer as T[] };
    },
  };
  return { asked, resolveClient: () => Promise.resolve(client) };
}

describe("ClickHouseMonitorPerformanceRepository type usage", () => {
  describe("when an organization keeps its runs on a private ClickHouse", () => {
    it("reads every placement and adds each type's counts up", async () => {
      const placements = placementsAnswering({
        [SHARED]: [
          {
            EvaluatorType: "langevals/llm_boolean",
            Projects: "3",
            Runs: "10",
            Errors: "2",
            Skipped: "1",
            ErrorCodes: [["timeout"], ["2"]],
          },
        ],
        org_acme: [
          {
            EvaluatorType: "langevals/llm_boolean",
            Projects: "1",
            Runs: "5",
            Errors: "1",
            Skipped: "0",
            ErrorCodes: [["timeout"], ["1"]],
          },
          {
            EvaluatorType: "presidio/pii_detection",
            Projects: "1",
            Runs: "20",
            Errors: "0",
            Skipped: "0",
            ErrorCodes: [[], []],
          },
        ],
      });
      const repository = ClickHouseMonitorPerformanceRepository.create({
        resolveClient: placements.resolveClient,
        privateOrganizations: () => ["org_acme"],
      });

      const rows = await repository.findTypeUsageRows({ since: 0, until: 1_000, limit: 10 });

      expect(placements.asked.toSorted()).toEqual(["org_acme", SHARED]);
      expect(rows).toEqual([
        {
          evaluatorType: "presidio/pii_detection",
          projects: 1,
          runs: 20,
          errors: 0,
          skipped: 0,
          errorsByCode: {},
        },
        {
          evaluatorType: "langevals/llm_boolean",
          projects: 4,
          runs: 15,
          errors: 3,
          skipped: 1,
          errorsByCode: { timeout: 3 },
        },
      ]);
    });
  });
});

describe("ClickHouseMonitorPerformanceRepository version coverage", () => {
  const versionRow = (type: string, runs: number, versioned: number) => ({
    EvaluatorType: type,
    Runs: String(runs),
    VersionedRuns: String(versioned),
    Evaluators: "2",
    VersionedEvaluators: versioned > 0 ? "1" : "0",
    MixedEvaluators: "0",
  });

  describe("when an organization keeps its runs on a private ClickHouse", () => {
    it("reads every placement and adds each type's counts up", async () => {
      const placements = placementsAnswering({
        [SHARED]: [versionRow("langevals/llm_boolean", 10, 4)],
        org_acme: [versionRow("langevals/llm_boolean", 6, 6)],
      });
      const repository = ClickHouseMonitorPerformanceRepository.create({
        resolveClient: placements.resolveClient,
        privateOrganizations: () => ["org_acme"],
      });

      const read = await repository.findTypeVersionRows({ since: 0, until: 1_000, limit: 10 });

      expect(placements.asked.toSorted()).toEqual(["org_acme", SHARED]);
      expect(read).toEqual({
        rows: [
          {
            evaluatorType: "langevals/llm_boolean",
            runs: 16,
            versionedRuns: 10,
            evaluators: 4,
            versionedEvaluators: 2,
            mixedEvaluators: 0,
          },
        ],
        unreadServers: 0,
      });
    });
  });

  describe("when a private ClickHouse cannot be read", () => {
    /** @scenario "evaluators.version_coverage says how many ClickHouse servers it could not read" */
    it("answers the shared placement and counts the private one unread", async () => {
      const placements = placementsAnswering({
        [SHARED]: [versionRow("langevals/llm_boolean", 10, 4)],
        org_acme: new Error("connect ECONNREFUSED"),
      });
      const repository = ClickHouseMonitorPerformanceRepository.create({
        resolveClient: placements.resolveClient,
        privateOrganizations: () => ["org_acme"],
      });

      const read = await repository.findTypeVersionRows({ since: 0, until: 1_000, limit: 10 });

      expect(read.unreadServers).toBe(1);
      expect(read.rows.map((row) => [row.evaluatorType, row.runs])).toEqual([
        ["langevals/llm_boolean", 10],
      ]);
    });
  });
});
