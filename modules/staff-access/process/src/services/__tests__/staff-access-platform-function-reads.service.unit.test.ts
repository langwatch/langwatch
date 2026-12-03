/** @see modules/staff-access/specs/staff-access-functions-platform.feature */
import type { DataRetentionApi } from "@langwatch/data-retention-contract";
import type { EvaluationApi, EvaluatorTypeUsage } from "@langwatch/evaluation-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { Temporal } from "@langwatch/time";
import type { TraceApi } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import {
  platformPeers,
  platformPeerState,
} from "../../app/__tests__/support/staff-access-platform-peers.ts";
import { StaffAccessPlatformFunctionReadsService } from "../staff-access-platform-function-reads.service.ts";
import { inFlightCounter } from "./support/in-flight.ts";

const AT = Temporal.Instant.from("2026-11-02T10:00:00Z");

function readsOver({
  parkedTenants = 3,
  evaluations,
}: {
  parkedTenants?: number;
  evaluations?: Pick<EvaluationApi, "countEvaluatorUsageByType">;
}) {
  const state = platformPeerState();
  state.parkedTenants = parkedTenants;
  return StaffAccessPlatformFunctionReadsService.create({
    ops: platformPeers.ops(state),
    langy: platformPeers.mirror(state),
    projects: createApiFixture({}),
    dataRetention: platformPeers.dataRetention(),
    traces: createApiFixture({}),
    evaluations: evaluations ?? platformPeers.evaluatorUsage(state),
    organizations: createApiFixture({}),
  }).reads;
}

/** An organization of `count` projects, recording whose retention and traces were read. */
function retentionStore({ count }: { count: number }) {
  const projectIds = Array.from(
    { length: count },
    (_, index) => `project_${String(index).padStart(4, "0")}`,
  );
  const readFor = new Set<string>();
  const counted: string[][] = [];
  const settings = inFlightCounter();
  const rewrites = inFlightCounter();
  const reads = StaffAccessPlatformFunctionReadsService.create({
    ops: createApiFixture({}),
    langy: createApiFixture({}),
    projects: createApiFixture<Pick<ProjectApi, "listIdsByOrganization">>({
      listIdsByOrganization: async () => projectIds.toReversed(),
    }),
    dataRetention: createApiFixture<
      Pick<DataRetentionApi, "getResolvedForProject" | "getRetroactiveMutationProgress">
    >({
      getResolvedForProject: ({ projectId }) => {
        readFor.add(projectId);
        return settings.track({ traces: 30, scenarios: 90, experiments: 180 });
      },
      getRetroactiveMutationProgress: ({ projectId }) => {
        readFor.add(projectId);
        return rewrites.track([]);
      },
    }),
    traces: createApiFixture<Pick<TraceApi, "countIngestionByProject">>({
      countIngestionByProject: async (input) => {
        counted.push(input.projectIds);
        return input.projectIds.map((projectId) => ({
          projectId,
          traces: 1,
          lastTraceAt: null,
          planLimitRefusals: 0,
        }));
      },
    }),
    evaluations: createApiFixture({}),
    organizations: createApiFixture({}),
  }).reads;
  return {
    reads,
    readFor,
    counted,
    inFlight: { settings: settings.counter, rewrites: rewrites.counter },
  };
}

function usage(evaluatorType: string): EvaluatorTypeUsage {
  return { evaluatorType, projects: 1, runs: 1, errors: 0, skipped: 0, errorsByCode: [] };
}

describe("the platform ops function reads", () => {
  /** @scenario "The tenant ids of one step are capped" */
  it("counts every parked tenant of a step and lists at most 20 ids", async () => {
    const reads = readsOver({ parkedTenants: 30 });

    const answered = await reads["upgrade.step_failures"]({
      input: { stepId: "dataset:move-records" },
      organizationId: "",
      at: AT,
    });

    expect(answered.items).toHaveLength(1);
    expect(answered.items[0]?.failedTenants).toBe(30);
    expect(answered.items[0]?.tenantIds).toHaveLength(20);
    expect(answered.items[0]?.tenantScanComplete).toBe(true);
  });

  describe("when the serving roles take more than one page", () => {
    /** @scenario "releases.state reads its service rows on, page by page" */
    it("answers the rest of the service rows from the cursor", async () => {
      const reads = readsOver({});
      const call = (input: { limit?: number; cursor?: string }) =>
        reads["releases.state"]({ input, organizationId: "", at: AT });

      const whole = await call({});
      const first = await call({ limit: 1 });
      const rest = await call({ limit: 50, cursor: first.services.nextCursor ?? "" });

      expect(whole.services.total).toBeGreaterThan(1);
      expect(first.services).toMatchObject({ truncated: true, total: whole.services.total });
      expect([...first.services.items, ...rest.services.items]).toEqual(whole.services.items);
      expect(rest.services.truncated).toBe(false);
    });
  });

  describe("when a step parked more tenants than one read scans", () => {
    it("marks the count incomplete", async () => {
      const reads = readsOver({ parkedTenants: 10_001 });

      const answered = await reads["upgrade.step_failures"]({
        input: { stepId: "dataset:move-records" },
        organizationId: "",
        at: AT,
      });

      expect(answered.items[0]?.failedTenants).toBe(10_000);
      expect(answered.items[0]?.tenantScanComplete).toBe(false);
    });
  });

  describe("when several stored evaluator types read as other", () => {
    it("pages through every one of them", async () => {
      const reads = readsOver({
        evaluations: createApiFixture<Pick<EvaluationApi, "countEvaluatorUsageByType">>({
          countEvaluatorUsageByType: async () => [
            usage("custom/ACME tone (v1)"),
            usage("custom/ACME tone (v2)"),
            usage("langevals/llm_boolean"),
          ],
        }),
      });

      const seen: string[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < 5; page += 1) {
        const answered = await reads["evaluators.platform_usage"]({
          input: { since: "2026-10-30T10:00:00Z", limit: 1, ...(cursor ? { cursor } : {}) },
          organizationId: "",
          at: AT,
        });
        seen.push(...answered.items.map((item) => item.evaluatorType));
        if (answered.nextCursor === null) break;
        cursor = answered.nextCursor;
      }

      expect(seen.toSorted()).toEqual(["langevals/llm_boolean", "other", "other"]);
      expect(JSON.stringify(seen)).not.toContain("ACME");
    });
  });

  describe("when an organization has more projects than one page", () => {
    /** @scenario "org.retention reads only the projects of the page it answers" */
    it("reads retention and monthly traces for the page's projects only", async () => {
      const store = retentionStore({ count: 3_000 });

      const first = await store.reads["org.retention"]({
        input: { limit: 1 },
        organizationId: "org_large",
        at: AT,
      });

      expect(first).toMatchObject({ total: 3_000, truncated: true });
      expect(first.items.map((row) => row.projectId)).toEqual(["project_0000"]);
      expect([...store.readFor]).toEqual(["project_0000"]);
      expect(store.counted).toHaveLength(12);
      expect(store.counted.every((ids) => ids.join() === "project_0000")).toBe(true);
      expect(first.items[0]).toMatchObject({
        tracesRetentionDays: 30,
        oldestMonthWithTraces: expect.any(String),
        pendingRetentionRewrites: 0,
      });

      store.readFor.clear();
      const next = await store.reads["org.retention"]({
        input: { limit: 1, cursor: first.nextCursor ?? "" },
        organizationId: "org_large",
        at: AT,
      });

      expect(next.items.map((row) => row.projectId)).toEqual(["project_0001"]);
      expect([...store.readFor]).toEqual(["project_0001"]);
    });

    /** @scenario "org.retention reads at most 8 projects at a time" */
    it("reads a full page at most 8 projects at a time", async () => {
      const store = retentionStore({ count: 3_000 });

      const page = await store.reads["org.retention"]({
        input: { limit: 200 },
        organizationId: "org_large",
        at: AT,
      });

      expect(page.items).toHaveLength(200);
      expect(store.readFor.size).toBe(200);
      expect(store.inFlight.settings.most).toBeGreaterThan(1);
      expect(store.inFlight.settings.most).toBeLessThanOrEqual(8);
      expect(store.inFlight.rewrites.most).toBeLessThanOrEqual(8);
    });
  });
});
