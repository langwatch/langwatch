import type { AuthApi } from "@langwatch/auth-contract";
/** @see modules/staff-access/specs/staff-access-functions-platform.feature */
import type { DataRetentionApi } from "@langwatch/data-retention-contract";
import type { EntitlementApi } from "@langwatch/entitlement-contract";
import {
  EVALUATOR_PROJECT_USAGE_MAX_EVALUATORS,
  type EvaluationApi,
  type EvaluatorProjectUsage,
  type EvaluatorTypeUsage,
} from "@langwatch/evaluation-contract";
import type { MonitorApi } from "@langwatch/monitor-contract";
import type { OrganizationApi } from "@langwatch/organization-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { Temporal } from "@langwatch/time";
import type { TraceApi } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import {
  platformPeers,
  platformPeerState,
  type PlatformPeerState,
} from "../../app/__tests__/support/staff-access-platform-peers.ts";
import { StaffAccessPlatformFunctionReadsService } from "../staff-access-platform-function-reads.service.ts";
import { inFlightCounter } from "./support/in-flight.ts";

const AT = Temporal.Instant.from("2026-11-02T10:00:00Z");

function readsOver({
  parkedTenants = 3,
  upgradeTenants = [],
  ops = {},
  evaluations,
}: {
  parkedTenants?: number;
  upgradeTenants?: PlatformPeerState["upgradeTenants"];
  ops?: Partial<ReturnType<typeof platformPeers.ops>>;
  evaluations?: Pick<EvaluationApi, "countEvaluatorUsageByType">;
}) {
  const state = platformPeerState();
  state.parkedTenants = parkedTenants;
  state.upgradeTenants = upgradeTenants;
  return StaffAccessPlatformFunctionReadsService.create({
    ops: { ...platformPeers.ops(state), ...ops },
    langy: platformPeers.mirror(state),
    projects: createApiFixture<Pick<ProjectApi, "listIdsByOrganization" | "listNamesByIds">>(
      platformPeers.projectNames(state),
    ),
    dataRetention: platformPeers.dataRetention(),
    traces: createApiFixture({}),
    evaluations: {
      ...(evaluations ?? platformPeers.evaluatorUsage(state)),
      ...platformPeers.typeRuns(state),
      ...platformPeers.versionCoverage(state),
    },
    organizations: createApiFixture({}),
    monitors: createApiFixture({}),
    entitlements: createApiFixture({}),
    auth: createApiFixture({}),
    dataPrivacy: createApiFixture({}),
    logs: createApiFixture({}),
    metrics: createApiFixture({}),
    gateway: createApiFixture({}),
    billing: createApiFixture({}),
    automations: createApiFixture({}),
    evaluators: createApiFixture({}),
    modelShutdowns: createApiFixture({}),
    modelShutdownProjects: createApiFixture({}),
    lease: createApiFixture({}),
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
    projects: createApiFixture<Pick<ProjectApi, "listIdsByOrganization" | "listNamesByIds">>({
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
    traces: createApiFixture<
      Pick<TraceApi, "countIngestionByProject" | "countStoredSpanContent" | "findTraceStartTimes">
    >({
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
    monitors: createApiFixture({}),
    entitlements: createApiFixture({}),
    auth: createApiFixture({}),
    dataPrivacy: createApiFixture({}),
    logs: createApiFixture({}),
    metrics: createApiFixture({}),
    gateway: createApiFixture({}),
    billing: createApiFixture({}),
    automations: createApiFixture({}),
    evaluators: createApiFixture({}),
    modelShutdowns: createApiFixture({}),
    modelShutdownProjects: createApiFixture({}),
    lease: createApiFixture({}),
  }).reads;
  return {
    reads,
    readFor,
    counted,
    inFlight: { settings: settings.counter, rewrites: rewrites.counter },
  };
}

/** 3 projects in 2 organizations that ran one type, recording what each read named. */
function typeStore({
  evaluationTruncated = false,
  evaluatorsPerProject = 1,
  monitorType,
}: {
  evaluationTruncated?: boolean;
  evaluatorsPerProject?: number;
  /** The type each project's monitor runs now; no monitor when absent. */
  monitorType?: string;
} = {}) {
  const owners: Record<string, string> = {
    project_a1: "org_a",
    project_a2: "org_a",
    project_b1: "org_b",
  };
  const run = (projectId: string, runs: number): EvaluatorProjectUsage => ({
    projectId,
    runs,
    errors: 0,
    lastRunAt: Date.parse("2026-11-01T00:00:00Z"),
    evaluators: Array.from({ length: evaluatorsPerProject }, (_, index) => ({
      evaluatorId: index === 0 ? `monitor_${projectId}` : `evaluator_${index}`,
      guardrail: false,
    })),
  });
  const read = {
    projects: [] as string[],
    organizations: [] as string[],
    traceReads: [] as string[][],
  };
  const reads = StaffAccessPlatformFunctionReadsService.create({
    ops: createApiFixture({}),
    langy: createApiFixture({}),
    projects: createApiFixture<Pick<ProjectApi, "listIdsByOrganization" | "listNamesByIds">>({
      listNamesByIds: async ({ projectIds }) => {
        read.projects.push(...projectIds.map((id) => `names:${id}`));
        return projectIds.map((id) => ({
          id,
          name: id,
          slug: id,
          teamId: "team",
          organizationId: owners[id] ?? "org_gone",
          isPersonal: false,
          ownerUserId: null,
          kind: "application",
        }));
      },
    }),
    dataRetention: createApiFixture({}),
    traces: createApiFixture<
      Pick<TraceApi, "countIngestionByProject" | "countStoredSpanContent" | "findTraceStartTimes">
    >({
      countIngestionByProject: async ({ projectIds }) => {
        read.projects.push(...projectIds.map((id) => `traces:${id}`));
        read.traceReads.push([...projectIds]);
        return [];
      },
    }),
    evaluations: createApiFixture<
      Pick<
        EvaluationApi,
        | "countEvaluatorUsageByType"
        | "countEvaluatorRunsByProject"
        | "countEvaluatorVersionCoverage"
      >
    >({
      countEvaluatorRunsByProject: async () => ({
        projects: [run("project_a1", 30), run("project_a2", 20), run("project_b1", 10)],
        truncated: evaluationTruncated,
      }),
    }),
    organizations: createApiFixture<
      Pick<
        OrganizationApi,
        | "findBannedEmailDomains"
        | "findPlusAddressDomains"
        | "getAllMembers"
        | "findProvisioningSummary"
        | "listAllIds"
      >
    >({
      getAllMembers: async ({ organizationId }) => {
        read.organizations.push(`members:${organizationId}`);
        return [{ id: `user_${organizationId}` }] as never;
      },
    }),
    monitors: createApiFixture<Pick<MonitorApi, "list" | "findPromptConditions">>({
      list: async ({ projectId }) => {
        read.projects.push(`monitors:${projectId}`);
        if (monitorType === undefined) return [];
        return [
          {
            id: `monitor_${projectId}`,
            checkType: monitorType,
            experimentId: null,
            executionMode: "ON_MESSAGE",
            enabled: true,
          },
        ] as never;
      },
    }),
    entitlements: createApiFixture<Pick<EntitlementApi, "getActivePlan">>({
      getActivePlan: async ({ organizationId }) => {
        read.organizations.push(`plan:${organizationId}`);
        return { type: "FREE", free: true } as never;
      },
    }),
    auth: createApiFixture<Pick<AuthApi, "findSessionUsersSince">>({
      findSessionUsersSince: async ({ userIds }) => [...userIds],
    }),
    dataPrivacy: createApiFixture({}),
    logs: createApiFixture({}),
    metrics: createApiFixture({}),
    gateway: createApiFixture({}),
    billing: createApiFixture({}),
    automations: createApiFixture({}),
    evaluators: createApiFixture({}),
    modelShutdowns: createApiFixture({}),
    modelShutdownProjects: createApiFixture({}),
    lease: createApiFixture({}),
  }).reads;
  return { reads, read };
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

  describe("when a step parked more tenants than one call names or scans", () => {
    /** @scenario "upgrade.steps caps the tenants it names and says when a scan stopped" */
    it("names 20 among all steps and 200 of one, and says what it left out", async () => {
      const call = async (
        parkedTenants: number,
        input: { stepId?: string; tenantCursor?: string },
      ) => {
        const reads = readsOver({ parkedTenants });
        const answered = await reads["upgrade.steps"]({ input, organizationId: "", at: AT });
        return answered.items.find((item) => item.stepId === "dataset:move-records")?.tenants;
      };

      const amongAll = await call(300, {});
      const alone = await call(300, { stepId: "dataset:move-records" });
      const tooMany = await call(10_001, {});

      expect(amongAll).toMatchObject({ parked: 300, truncated: true, scanComplete: true });
      expect(amongAll?.items).toHaveLength(20);
      expect(alone?.items).toHaveLength(200);
      const rest = await call(300, {
        stepId: "dataset:move-records",
        tenantCursor: alone?.nextCursor ?? "",
      });
      expect(rest).toMatchObject({ total: 300, truncated: false, nextCursor: null });
      const named = [...(alone?.items ?? []), ...(rest?.items ?? [])];
      expect(new Set(named.map((tenant) => tenant.tenantId)).size).toBe(300);
      expect(tooMany).toMatchObject({ parked: 10_000, scanComplete: false });
    });
  });

  /** @scenario "upgrade.steps keeps no stored report while it pages" */
  it("reads each tenant's report while its page is in hand, and never after", async () => {
    let lastPage: { revoke: () => void } | undefined;
    const reads = readsOver({
      parkedTenants: 0,
      ops: {
        listUpgradeTenants: async ({ state, cursor }) => {
          if (state !== "parked") return { items: [], cursor: null };
          lastPage?.revoke();
          const report = Proxy.revocable({ message: "Connection refused", rowsSeen: 3 }, {});
          lastPage = report;
          return {
            items: [
              {
                migrationName: "identity:link-accounts",
                tenantId: cursor ? "project_b" : "project_a",
                status: "parked",
                report: report.proxy,
                updatedAt: new Date("2026-11-02T09:20:00Z"),
              },
            ],
            cursor: cursor ? null : "next",
          };
        },
        listUpgradeSteps: async () => ({ items: [], cursor: null }),
      },
    });

    const answered = await reads["upgrade.steps"]({ input: {}, organizationId: "", at: AT });

    expect(
      answered.items[0]?.tenants.items.map(({ tenantId, counts, error }) => [
        tenantId,
        counts,
        error?.message,
      ]),
    ).toEqual([
      ["project_a", { rowsSeen: 3 }, "Connection refused"],
      ["project_b", { rowsSeen: 3 }, "Connection refused"],
    ]);
  });

  describe("when the upgrade moves on between the reads of one call", () => {
    const parkedRow = {
      migrationName: "identity:link-accounts",
      tenantId: "project_moving",
      updatedAt: new Date("2026-11-02T09:20:00Z"),
      report: null,
    };
    const answerOver = async ({
      ops,
      stepId,
    }: {
      ops: Partial<ReturnType<typeof platformPeers.ops>>;
      stepId?: string;
    }) => {
      const reads = readsOver({ parkedTenants: 0, ops });
      return reads["upgrade.steps"]({
        input: stepId === undefined ? {} : { stepId },
        organizationId: "",
        at: AT,
      });
    };

    /** @scenario "upgrade.steps counts a tenant once and loses no step while the upgrade runs" */
    it("counts a tenant read as parked and then held once, in its newest state", async () => {
      const answered = await answerOver({
        ops: {
          listUpgradeTenants: async ({ state }) => ({
            items: [
              state === "parked"
                ? { ...parkedRow, status: "parked" }
                : {
                    ...parkedRow,
                    status: "migrated",
                    heldReason: "proof",
                    updatedAt: new Date("2026-11-02T09:21:00Z"),
                  },
            ],
            cursor: null,
          }),
        },
      });

      const step = answered.items.find((item) => item.stepId === parkedRow.migrationName);
      expect(step?.state).toBe("held");
      expect(step?.tenants).toMatchObject({ held: 1, parked: 0 });
      expect(step?.tenants.items).toHaveLength(1);
    });

    /** @scenario "upgrade.steps counts a tenant once and loses no step while the upgrade runs" */
    it("answers the state its complete scan read, not an older count", async () => {
      const reads = readsOver({
        parkedTenants: 0,
        upgradeTenants: [{ ...parkedRow, status: "migrated", heldReason: "proof" }],
        ops: { listSystemMigrations: async () => Promise.reject(new Error("not asked")) },
      });

      const answered = await reads["upgrade.steps"]({
        input: { state: "held" },
        organizationId: "",
        at: AT,
      });

      expect(answered.items.map((item) => item.stepId)).toEqual([parkedRow.migrationName]);
    });

    /** @scenario "upgrade.steps counts a tenant once and loses no step while the upgrade runs" */
    it("answers a step the ledger recorded after the list was read", async () => {
      const answered = await answerOver({
        stepId: "trace:backfill-costs",
        ops: { listUpgradeSteps: async () => ({ items: [], cursor: null }) },
      });

      expect(answered.items.map(({ stepId, state }) => [stepId, state])).toEqual([
        ["trace:backfill-costs", "failed"],
      ]);
    });

    /** @scenario "upgrade.steps counts a tenant once and loses no step while the upgrade runs" */
    it("answers a step whose parked tenants lie past the scan", async () => {
      const reads = readsOver({
        parkedTenants: 10_001,
        upgradeTenants: [{ ...parkedRow, status: "parked" }],
      });

      const answered = await reads["upgrade.steps"]({
        input: { state: "parked" },
        organizationId: "",
        at: AT,
      });

      const step = answered.items.find((item) => item.stepId === parkedRow.migrationName);
      expect(step?.tenants).toMatchObject({ parked: 0, scanComplete: false });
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

  describe("when 3 projects in 2 organizations ran the evaluator type", () => {
    /** @scenario "evaluators.projects_by_type reads only the projects of the page it answers" */
    it("reads monitors, plan, traces and members for the page's one project and its organization", async () => {
      const store = typeStore();
      const call = (input: { limit: number; cursor?: string }) =>
        store.reads["evaluators.projects_by_type"]({
          input: {
            evaluatorType: "presidio/pii_detection",
            since: "2026-10-30T10:00:00Z",
            ...input,
          },
          organizationId: "",
          at: AT,
        });

      const first = await call({ limit: 1 });

      expect(first).toMatchObject({ total: 3, truncated: true });
      expect(first.items.map((row) => row.projectId)).toEqual(["project_a1"]);
      expect(store.read.projects.toSorted()).toEqual([
        "monitors:project_a1",
        "names:project_a1",
        "traces:project_a1",
      ]);
      expect(store.read.organizations.toSorted()).toEqual(["members:org_a", "plan:org_a"]);

      const second = await call({ limit: 1, cursor: first.nextCursor ?? "" });
      store.read.projects.length = 0;
      store.read.organizations.length = 0;
      const third = await call({ limit: 1, cursor: second.nextCursor ?? "" });

      expect(third).toMatchObject({ total: 3, truncated: false });
      expect(third.items.map((row) => row.projectId)).toEqual(["project_b1"]);
      expect(store.read.projects.toSorted()).toEqual([
        "monitors:project_b1",
        "names:project_b1",
        "traces:project_b1",
      ]);
      expect(store.read.organizations.toSorted()).toEqual(["members:org_b", "plan:org_b"]);
    });
  });

  describe("when one page holds projects of 2 organizations", () => {
    /** @scenario "evaluators.projects_by_type counts traces one organization at a time" */
    it("names one organization's projects in each trace read", async () => {
      const store = typeStore();

      const page = await store.reads["evaluators.projects_by_type"]({
        input: { evaluatorType: "presidio/pii_detection", since: "2026-10-30T10:00:00Z" },
        organizationId: "",
        at: AT,
      });

      expect(page.items).toHaveLength(3);
      expect(store.read.traceReads).toHaveLength(2);
      expect(store.read.traceReads).toEqual(
        expect.arrayContaining([["project_a1", "project_a2"], ["project_b1"]]),
      );
    });
  });

  describe("when the monitor that ran the type has since moved to another type", () => {
    /** @scenario "evaluators.projects_by_type keeps the kind of a monitor since moved to another type" */
    it("reads its runs as a monitor's and counts no monitor of the type", async () => {
      const store = typeStore({ monitorType: "langevals/exact_match" });

      const page = await store.reads["evaluators.projects_by_type"]({
        input: { evaluatorType: "presidio/pii_detection", since: "2026-10-30T10:00:00Z", limit: 1 },
        organizationId: "",
        at: AT,
      });

      expect(page.items[0]).toMatchObject({
        kinds: ["monitor"],
        kindsComplete: true,
        monitors: 0,
        enabledMonitors: 0,
      });
    });
  });

  describe("when a project ran the type from as many evaluators as evaluation names", () => {
    /** @scenario "evaluators.projects_by_type says when a project's kinds may be incomplete" */
    it("marks the row's kinds incomplete", async () => {
      const store = typeStore({ evaluatorsPerProject: EVALUATOR_PROJECT_USAGE_MAX_EVALUATORS });

      const page = await store.reads["evaluators.projects_by_type"]({
        input: { evaluatorType: "presidio/pii_detection", since: "2026-10-30T10:00:00Z", limit: 1 },
        organizationId: "",
        at: AT,
      });

      expect(page.items[0]?.kindsComplete).toBe(false);
    });
  });

  describe("when evaluation answered only the busiest projects that ran the type", () => {
    /** @scenario "evaluators.projects_by_type says when evaluation answered only the busiest projects" */
    it("marks even the last page truncated", async () => {
      const store = typeStore({ evaluationTruncated: true });

      const page = await store.reads["evaluators.projects_by_type"]({
        input: { evaluatorType: "presidio/pii_detection", since: "2026-10-30T10:00:00Z" },
        organizationId: "",
        at: AT,
      });

      expect(page).toMatchObject({ total: 3, truncated: true, nextCursor: null });
    });
  });
});
