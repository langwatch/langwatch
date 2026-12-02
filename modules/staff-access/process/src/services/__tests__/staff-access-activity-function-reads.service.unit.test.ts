/** @see modules/staff-access/specs/staff-access-functions-activity.feature */
import type { AuthApi } from "@langwatch/auth-contract";
import type { CodingAgentApi } from "@langwatch/coding-agent-contract";
import type { EntitlementApi } from "@langwatch/entitlement-contract";
import type { EvaluationApi } from "@langwatch/evaluation-contract";
import type { GatewayApi } from "@langwatch/gateway-contract";
import type { InstantEvalApi } from "@langwatch/instant-eval-contract";
import type { OrganizationApi } from "@langwatch/organization-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import type { ScenarioApi } from "@langwatch/scenario-contract";
import { STAFF_ACCESS_FUNCTION_LIMITS } from "@langwatch/staff-access-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { Temporal } from "@langwatch/time";
import type { TraceApi } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { DAY_MS } from "../../rules/staff-access-function.rules.ts";
import { StaffAccessActivityFunctionReadsService } from "../staff-access-activity-function-reads.service.ts";
import { cursorBeforeTheScan, organizationStore, walkPages } from "./support/organization-store.ts";

const AT = Temporal.Instant.from("2026-11-04T10:00:00Z");
const DAY = Date.parse("2026-11-02T00:00:00Z");
const PROJECT = "acme_project";

type Span = { since: number; until: number };

function readsOver({
  codingAgents,
  spans = [],
}: {
  codingAgents?: Pick<CodingAgentApi, "findDailySessionCounts">;
  spans?: Span[];
}) {
  const record = ({ since, until }: Span) => {
    spans.push({ since, until });
    return Promise.resolve([]);
  };
  return StaffAccessActivityFunctionReadsService.create({
    organizations: createApiFixture<OrganizationApi>({ getAllMembers: async () => [] }),
    projects: createApiFixture<ProjectApi>({ listIdsByOrganization: async () => [PROJECT] }),
    codingAgents:
      codingAgents ?? createApiFixture<CodingAgentApi>({ findDailySessionCounts: record }),
    gateway: createApiFixture<GatewayApi>({ findDailyKeySpend: record }),
    instantEvals: createApiFixture<InstantEvalApi>({ findDailyRunCounts: record }),
    traces: createApiFixture<TraceApi>({ countIngestionByProject: async () => [] }),
    evaluations: createApiFixture<EvaluationApi>({ countEvaluatorOutcomes: async () => [] }),
    scenarios: createApiFixture<ScenarioApi>({ findRunCountsByProject: async () => [] }),
    auth: createApiFixture<AuthApi>({}),
    entitlements: createApiFixture<EntitlementApi>({}),
  }).reads;
}

describe("the activity ops function reads", () => {
  describe("when two agent kinds both read as other on one project and day", () => {
    /** @scenario "org.coding_agents keeps two agent kinds that both read as other in their own rows" */
    it("answers one other row per kind with its own distinct users", async () => {
      const reads = readsOver({
        codingAgents: createApiFixture<CodingAgentApi>({
          findDailySessionCounts: async () => [
            { projectId: PROJECT, day: DAY, agent: "ACME Agent", sessions: 3, users: 2 },
            { projectId: PROJECT, day: DAY, agent: "Other/Agent", sessions: 4, users: 2 },
            { projectId: PROJECT, day: DAY, agent: "claude_code", sessions: 5, users: 3 },
          ],
        }),
      });

      const answered = await reads["org.coding_agents"]({
        input: { since: "2026-10-28T10:00:00Z" },
        organizationId: "acme",
        at: AT,
      });

      expect(answered.total).toBe(3);
      expect(
        answered.items
          .map(({ agent, sessions, users }) => ({ agent, sessions, users }))
          .toSorted((a, b) => a.sessions - b.sessions),
      ).toEqual([
        { agent: "other", sessions: 3, users: 2 },
        { agent: "other", sessions: 4, users: 2 },
        { agent: "claude_code", sessions: 5, users: 3 },
      ]);
    });
  });

  describe("when more weeks are asked for than one range holds", () => {
    /** @scenario "org.activity_weekly reads its daily figures in spans within the range limit" */
    it("answers every week and keeps each daily read within the range limit", async () => {
      const spans: Span[] = [];
      const reads = readsOver({ spans });

      const answered = await reads["org.activity_weekly"]({
        input: { weeks: 9 },
        organizationId: "acme",
        at: AT,
      });

      expect(answered.items).toHaveLength(9);
      expect(spans).toHaveLength(9);
      for (const span of spans) {
        expect(span.until - span.since).toBeLessThanOrEqual(
          STAFF_ACCESS_FUNCTION_LIMITS.maxRangeDays * DAY_MS,
        );
      }
      const weeks = answered.items.map((row) => Date.parse(row.week));
      expect(Math.min(...spans.map((span) => span.since))).toBe(weeks[0]);
      expect(Math.max(...spans.map((span) => span.until))).toBe((weeks.at(-1) ?? 0) + 7 * DAY_MS);
    });
  });
});

const RAN = ["org_0", "org_4", "org_599", "org_1200"];

function runReads() {
  const store = organizationStore({ count: 1201 });
  const checked = { count: 0 };
  const reads = StaffAccessActivityFunctionReadsService.create({
    organizations: createApiFixture<OrganizationApi>({
      listAllIds: store.listAllIds,
      listProvisioningSummaries: async () =>
        store.ids.map((id) => ({ id, slug: id, name: id, createdAt: AT })),
    }),
    projects: createApiFixture<ProjectApi>({
      listIdsByOrganization: async ({ organizationId }) => {
        checked.count += 1;
        return [`${organizationId}_project`];
      },
    }),
    codingAgents: createApiFixture<CodingAgentApi>({}),
    gateway: createApiFixture<GatewayApi>({}),
    instantEvals: createApiFixture<InstantEvalApi>({}),
    traces: createApiFixture<TraceApi>({}),
    evaluations: createApiFixture<EvaluationApi>({}),
    scenarios: createApiFixture<ScenarioApi>({
      findRunCountsByProject: async ({ projectIds }) =>
        projectIds
          .filter((projectId) =>
            RAN.some((organizationId) => projectId === `${organizationId}_project`),
          )
          .map((projectId) => ({ projectId, runs: 2, suites: 1, failedRuns: 0 })),
    }),
    auth: createApiFixture<AuthApi>({}),
    entitlements: createApiFixture<EntitlementApi>({
      getUsageLimits: async () => ({ plan: "GROWTH" }) as never,
    }),
  }).reads;
  return { reads, checked };
}

describe("the scenario runs scan", () => {
  describe("when the install holds more organizations than one call checks", () => {
    /** @scenario "scenarios.runs_by_org checks at most 500 organizations a call and pages through every one" */
    it("checks at most 500 a call and answers each organization that ran once, in store order", async () => {
      const { reads, checked } = runReads();

      const { rows, checksPerCall } = await walkPages({
        checked,
        read: (cursor) =>
          reads["scenarios.runs_by_org"]({
            input: {
              since: "2026-10-28T10:00:00Z",
              limit: 1,
              ...(cursor === undefined ? {} : { cursor }),
            },
            organizationId: "",
            at: AT,
          }),
      });

      expect(Math.max(...checksPerCall)).toBeLessThanOrEqual(500);
      expect(rows.map((row) => row.organizationId)).toEqual(RAN);
    });
  });

  describe("when the agent reads on with a cursor handed out before the scan was bounded", () => {
    /** @scenario "scenarios.runs_by_org refuses a cursor handed out before scans were bounded" */
    it("refuses it as a bad cursor", async () => {
      const { reads } = runReads();

      await expect(
        reads["scenarios.runs_by_org"]({
          input: {
            since: "2026-10-28T10:00:00Z",
            cursor: cursorBeforeTheScan({ name: "scenarios.runs_by_org", key: "org_0" }),
          },
          organizationId: "",
          at: AT,
        }),
      ).rejects.toMatchObject({ code: "staff_function_bad_cursor" });
    });
  });
});
