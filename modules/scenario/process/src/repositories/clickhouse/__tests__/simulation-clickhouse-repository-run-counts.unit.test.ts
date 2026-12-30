/**
 * @vitest-environment node
 *
 * The staff investigation read of scenario runs per project over a large organisation: set
 * statements of at most 1,000 projects, one after another.
 * @see modules/staff-access/specs/staff-access-functions-activity.feature
 */
import type { QueryRequest } from "@langwatch/clickhouse-client";
import { idIndexedClientDouble } from "@langwatch/clickhouse-client/testing";
import { describe, expect, it } from "vitest";

import {
  SCENARIO_ID_INDEXES,
  SCENARIO_SECOND_ID_INDEXES,
} from "../clickhouse.scenario-id-indexes.database.ts";
import { ClickHouseSimulationSession } from "../clickhouse.simulation-session.store.ts";
import { SimulationClickHouseRepository } from "../simulation-clickhouse.repository.ts";

const projectIds = Array.from({ length: 7_000 }, (_, index) => `project-${index}`);
const holds = (projectId: string) => Number(projectId.split("-")[1]) % 7 === 0;

/** The process's client over a recording driver: each statement answers its declared holders. */
function recordingRepository() {
  const statements: QueryRequest[] = [];
  let inFlight = 0;
  let mostInFlight = 0;
  const client = idIndexedClientDouble({
    indexes: [...SCENARIO_ID_INDEXES, ...SCENARIO_SECOND_ID_INDEXES],
    driver: {
      async execute(request) {
        inFlight += 1;
        mostInFlight = Math.max(mostInFlight, inFlight);
        await Promise.resolve();
        statements.push(request);
        inFlight -= 1;
        const rows = (request.tenantIds ?? [])
          .filter(holds)
          .map((each) => ({ ProjectId: each, Runs: "3", Suites: "2", Failed: "1" }));
        return { rows };
      },
    },
  });
  const repo = SimulationClickHouseRepository.create(ClickHouseSimulationSession.resolver(client));
  return { repo, statements, mostInFlight: () => mostInFlight };
}

describe("SimulationClickHouseRepository.findRunCountsByProject", () => {
  describe("given 7,000 projects of one organisation, one in seven with runs", () => {
    /** @scenario "org.activity_weekly reads a large organization's projects in sets of at most 1,000" */
    it("reads them in 7 set statements of 1,000, one after another, with each holder's row", async () => {
      const { repo, statements, mostInFlight } = recordingRepository();

      const counts = await repo.findRunCountsByProject({ projectIds, since: 0, until: 1 });

      expect(statements.map((each) => each.tenantIds?.length)).toEqual(Array(7).fill(1_000));
      expect(mostInFlight()).toBe(1);
      expect(statements.every((each) => each.sql.includes("IN ({tenantIds:Array(String)})"))).toBe(
        true,
      );
      expect(counts).toEqual(
        projectIds
          .filter(holds)
          .map((projectId) => ({ projectId, runs: 3, suites: 2, failedRuns: 1 })),
      );
    });
  });
});
