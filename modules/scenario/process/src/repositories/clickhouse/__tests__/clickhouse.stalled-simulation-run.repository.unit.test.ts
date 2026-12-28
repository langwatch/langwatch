/** Spec: modules/scenario/specs/close-stalled-runs-step.feature */
import {
  ClickHouseNotConfiguredError,
  type ClickHouseServingServer,
  type QueryRequest,
} from "@langwatch/clickhouse-client";
import type * as Observability from "@langwatch/observability";
import { clickHouseQueryClientDouble } from "@langwatch/test-harness/client-doubles/clickhouse";
import { describe, expect, it, onTestFinished, vi } from "vitest";

import { ClickHouseStalledSimulationRunRepository } from "../clickhouse.stalled-simulation-run.repository.ts";

const warn = vi.hoisted(() => vi.fn());

vi.mock("@langwatch/observability", async (importActual) => ({
  ...(await importActual<typeof Observability>()),
  createLogger: () => ({ warn }),
}));

const SWEEP = { now: 1_800_000_000_000, thresholdMs: 1_000 };
const MANAGED_URL = "http://managed.test/free1";

/** A sweep whose servers answer `answer`, by the organization or placement each read names. */
function sweepOver({
  privateRoutes = {},
  answer = () => [],
  serving = { kind: "unavailable" },
  moveMark = () => "",
}: {
  privateRoutes?: Record<string, string>;
  answer?: (organizationId: string | undefined) => unknown[];
  serving?: ClickHouseServingServer;
  moveMark?: () => string | null;
}) {
  const query = vi.fn(async (request: QueryRequest) => ({ rows: answer(request.organizationId) }));
  const repository = ClickHouseStalledSimulationRunRepository.create(
    clickHouseQueryClientDouble({
      query,
      privateRoutes: () => new Map(Object.entries(privateRoutes)),
      servingServersOfTenants: async ({ tenantIds }) =>
        new Map([...tenantIds].map((tenantId) => [tenantId, serving])),
      moveMark,
    }),
  );
  return { repository, requests: () => query.mock.calls.map(([request]) => request) };
}

describe("ClickHouseStalledSimulationRunRepository", () => {
  describe("given two private routes to one server", () => {
    /** @scenario "Two routes to one ClickHouse server are swept once" */
    it("asks the shared server and the private server once each", async () => {
      const { repository, requests } = sweepOver({
        privateRoutes: { placement_free1: MANAGED_URL, organization_same: MANAGED_URL },
      });

      await repository.findStalledRuns(SWEEP);

      expect(requests().map(({ organizationId }) => organizationId)).toEqual([
        undefined,
        "placement_free1",
      ]);
    });
  });

  describe("given a tenant whose server this process cannot reach", () => {
    /** @scenario "A ClickHouse server that does not answer does not hide the others' stalled runs" */
    it("leaves out the copy on the server it left, and says not every server was read", async () => {
      const { repository } = sweepOver({
        privateRoutes: { placement_free2: MANAGED_URL },
        answer: (organizationId) =>
          organizationId === undefined ? [{ tenantId: "project_1", scenarioRunId: "run_1" }] : [],
      });

      expect(await repository.findStalledRuns(SWEEP)).toEqual({ runs: [], everyServerRead: false });
    });
  });

  describe("given a group of organizations that moved to a placement", () => {
    const runs = Array.from({ length: 50_000 }, (_, index) => ({
      tenantId: "project_1",
      scenarioRunId: `run_${index}`,
    }));
    const moved = {
      privateRoutes: { placement_free1: MANAGED_URL },
      answer: () => runs,
      serving: { kind: "private", url: MANAGED_URL },
    } as const;

    /** @scenario "Copies that a move left behind do not fill the sweep's cap" */
    it("counts the runs of the placement alone against the cap", async () => {
      const { repository } = sweepOver(moved);

      const found = await repository.findStalledRuns(SWEEP);

      expect(found.everyServerRead).toBe(true);
      expect(found.runs).toHaveLength(runs.length);
    });

    /** @scenario "Stalled runs are closed only from a read that no switch fell into" */
    it("finds no run while organizations move, so that the step runs again", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
      onTestFinished(() => void vi.useRealTimers());
      const { repository, requests } = sweepOver({ ...moved, moveMark: () => null });

      const finding = repository.findStalledRuns(SWEEP);
      await vi.advanceTimersByTimeAsync(5 * 60_000);

      expect(await finding).toEqual({ runs: [], everyServerRead: false });
      expect(requests()).toEqual([]);
    });
  });

  describe("given a server with as many stalled runs as the sweep takes", () => {
    const full = Array.from({ length: 100_000 }, (_, index) => ({
      tenantId: "project_1",
      scenarioRunId: `run_${index}`,
    }));

    /** @scenario "A server with too many stalled runs does not hide the others'" */
    it("finds the shared server's runs, and says that one server was not read", async () => {
      const onShared = { tenantId: "project_2", scenarioRunId: "run_shared" };
      const { repository } = sweepOver({
        privateRoutes: { placement_free1: MANAGED_URL },
        answer: (organizationId) => (organizationId === undefined ? [onShared] : full),
        serving: { kind: "shared" },
      });

      expect(await repository.findStalledRuns(SWEEP)).toEqual({
        runs: [onShared],
        everyServerRead: false,
      });
      expect(warn).toHaveBeenLastCalledWith(
        {
          error: expect.objectContaining({
            message: expect.stringContaining("Check the query and deploy ordering"),
          }),
        },
        "The stalled-run sweep could not read one ClickHouse server",
      );
    });

    /** @scenario "A server with too many stalled runs does not hide the others'" */
    it("fails where it is the only server", async () => {
      const { repository } = sweepOver({ answer: () => full });

      await expect(repository.findStalledRuns(SWEEP)).rejects.toThrow("sanity cap");
    });
  });

  describe("given a process with no private route", () => {
    /** @scenario "A process with no private route sweeps stalled runs with one statement" */
    it("sends one statement that names no organization", async () => {
      const { repository, requests } = sweepOver({});

      expect(await repository.findStalledRuns(SWEEP)).toEqual({ runs: [], everyServerRead: true });
      expect(requests()).toHaveLength(1);
      expect(requests()[0]).toHaveProperty("tenantId", "");
      expect(requests()[0]).not.toHaveProperty("organizationId");
    });

    it("fails where the shared server does not answer", async () => {
      const { repository } = sweepOver({
        answer: () => {
          throw new Error("the shared server did not answer");
        },
      });

      await expect(repository.findStalledRuns(SWEEP)).rejects.toThrow(
        "the shared server did not answer",
      );
    });
  });

  describe("given an install with no shared server", () => {
    it("counts the private servers as every server", async () => {
      const { repository } = sweepOver({
        privateRoutes: { placement_free1: MANAGED_URL },
        answer: (organizationId) => {
          if (organizationId === undefined) throw new ClickHouseNotConfiguredError();
          return [];
        },
      });

      expect(await repository.findStalledRuns(SWEEP)).toEqual({ runs: [], everyServerRead: true });
    });
  });
});
