/**
 * @vitest-environment node
 * The fleet scans over the organization module's real store on Postgres: each call pages one
 * page of ids in the database's collation, and a full walk answers every match once, in order.
 * @see modules/staff-access/specs/staff-access-functions-people.feature
 * @see modules/staff-access/specs/staff-access-functions-activity.feature
 */
import { randomUUID } from "node:crypto";

import type { AuthApi } from "@langwatch/auth-contract";
import type { CodingAgentApi } from "@langwatch/coding-agent-contract";
import type {
  EntitlementApi,
  OrganizationUsageLimits,
  Plan,
} from "@langwatch/entitlement-contract";
import type { EvaluationApi } from "@langwatch/evaluation-contract";
import type { GatewayApi } from "@langwatch/gateway-contract";
import type { InstantEvalApi } from "@langwatch/instant-eval-contract";
import { createLogger } from "@langwatch/observability";
import { ORGANIZATION_ID_PAGE_LIMIT, type OrganizationApi } from "@langwatch/organization-contract";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaTenancyGuardService,
} from "@langwatch/prisma-client";
import { OrganizationUserRole } from "@langwatch/prisma-client/generated";
import type { ProjectApi } from "@langwatch/project-contract";
import type { ScenarioApi } from "@langwatch/scenario-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { cleanupTestRows } from "@langwatch/test-harness/prisma";
import { Temporal } from "@langwatch/time";
import type { TraceApi } from "@langwatch/trace-contract";
import type { UserApi } from "@langwatch/user-contract";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { StaffAccessActivityFunctionReadsService } from "../../services/staff-access-activity-function-reads.service.ts";
import { StaffAccessPeopleFunctionReadsService } from "../../services/staff-access-people-function-reads.service.ts";
import {
  cursorBeforeTheScan,
  organizationsOver,
  walkPages,
} from "./support/staff-access-organization-store.ts";

const AT = Temporal.Instant.from("2026-11-04T10:00:00Z");
const SINCE = "2026-10-28T10:00:00Z";
const COUNT = 1201;
const namespace = `fleet-scan-${randomUUID().slice(0, 8)}`;

const databaseUrl = process.env.LANGWATCH_TEST_DATABASE_URL;
const connection = databaseUrl
  ? PrismaConnectionService.create({
      guard: PrismaTenancyGuardService.create(),
      logger: createLogger("staff-access-fleet-scans-test"),
    }).connect(PrismaConfigService.create().resolve({ databaseUrl, log: ["error"] }))
  : null;

/** Ids alternating `a` and `A`: JavaScript sorts every `A` first, the collation by number. */
function idOf(index: number): string {
  return `${namespace}_${index % 2 === 0 ? "a" : "A"}${String(index).padStart(4, "0")}`;
}

describe.skipIf(!connection)("the fleet scans over the organization store on Postgres", () => {
  const prisma = () => {
    if (!connection) throw new Error("LANGWATCH_TEST_DATABASE_URL is required here");
    return connection.client;
  };
  const userIds: string[] = [];
  /** The namespace's ids in the database's order, and the four the scans answer. */
  let order: string[] = [];
  let matching: string[] = [];
  let store: Awaited<ReturnType<typeof organizationsOver>>;

  beforeAll(async () => {
    await prisma().organization.createMany({
      data: Array.from({ length: COUNT }, (_, index) => ({
        id: idOf(index),
        name: idOf(index),
        slug: `--test-org-${idOf(index)}`.toLowerCase(),
      })),
    });
    order = (
      await prisma().organization.findMany({
        where: { id: { startsWith: namespace } },
        orderBy: { id: "asc" },
        select: { id: true },
      })
    ).map((row) => row.id);
    matching = [0, 3, 599, COUNT - 1].map((at) => order[at] ?? "");
    for (const organizationId of matching) {
      for (const seat of [1, 2, 3]) {
        const user = await prisma().user.create({
          data: { name: `Seat ${seat}`, email: `${organizationId}-${seat}@example.com` },
        });
        userIds.push(user.id);
        await prisma().organizationUser.create({
          data: { userId: user.id, organizationId, role: OrganizationUserRole.MEMBER },
        });
      }
    }
    store = await organizationsOver({ prisma: prisma() });
  });

  afterAll(async () => {
    try {
      await store?.stop();
      await cleanupTestRows(prisma(), [
        ["organizationUser", { organizationId: { in: matching } }],
        ["organization", { id: { startsWith: namespace } }],
        ["user", { id: { in: userIds } }],
      ]);
    } finally {
      await connection?.client.$disconnect();
    }
  });

  function seatReads() {
    const checked = { count: 0 };
    const reads = StaffAccessPeopleFunctionReadsService.create({
      organizations: createApiFixture<OrganizationApi>({
        listAllIds: (input) => store.organizations.listAllIds(input),
        countMemberSeats: (input) => {
          checked.count += 1;
          return store.organizations.countMemberSeats(input);
        },
      }),
      users: createApiFixture<UserApi>({}),
      entitlements: createApiFixture<EntitlementApi>({
        getActivePlan: async () =>
          createApiFixture<Plan>({
            type: "GROWTH",
            maxMembers: 2,
            maxMembersLite: 2,
            overPlan: null,
          }),
      }),
    }).reads;
    return { reads, checked };
  }

  function runReads({ ran }: { ran: () => readonly string[] }) {
    const checked = { count: 0 };
    const reads = StaffAccessActivityFunctionReadsService.create({
      organizations: createApiFixture<OrganizationApi>({
        listAllIds: (input) => store.organizations.listAllIds(input),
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
            .filter((projectId) => ran().some((id) => projectId === `${id}_project`))
            .map((projectId) => ({ projectId, runs: 2, suites: 1, failedRuns: 0 })),
      }),
      auth: createApiFixture<AuthApi>({}),
      entitlements: createApiFixture<EntitlementApi>({
        getUsageLimits: async () => createApiFixture<OrganizationUsageLimits>({ plan: "GROWTH" }),
      }),
    }).reads;
    return { reads, checked };
  }

  const ours = (ids: string[]) => ids.filter((id) => id.startsWith(namespace));

  it("holds ids whose database order is not JavaScript's", (context) => {
    expect(order).toHaveLength(COUNT);
    // Under C collation (a native `initdb --no-locale`) ASCII ids sort as JavaScript sorts them.
    context.skip(order.join() === order.toSorted().join(), "the database uses C collation");
    expect(order).not.toEqual(order.toSorted());
    expect(matching).not.toEqual(matching.toSorted());
  });

  describe("when the agent walks orgs.seat_overage one row a call", () => {
    /** @scenario "orgs.seat_overage checks at most 500 organizations a call and pages through every one" */
    it("checks at most 500 a call and answers each organization over its cap once, in store order", async () => {
      const { reads, checked } = seatReads();

      const { rows, checksPerCall } = await walkPages({
        checked,
        read: (cursor) =>
          reads["orgs.seat_overage"]({
            input: { limit: 1, ...(cursor === undefined ? {} : { cursor }) },
            organizationId: "",
            at: AT,
          }),
      });

      expect(Math.max(...checksPerCall)).toBeLessThanOrEqual(ORGANIZATION_ID_PAGE_LIMIT);
      expect(ours(rows.map((row) => row.organizationId))).toEqual(matching);
    });
  });

  describe("when the agent reads orgs.seat_overage on with a cursor from before the bound", () => {
    /** @scenario "orgs.seat_overage refuses a cursor handed out before scans were bounded" */
    it("refuses it as a bad cursor", async () => {
      const { reads } = seatReads();

      await expect(
        reads["orgs.seat_overage"]({
          input: {
            cursor: cursorBeforeTheScan({ name: "orgs.seat_overage", key: order[0] ?? "" }),
          },
          organizationId: "",
          at: AT,
        }),
      ).rejects.toMatchObject({ code: "staff_function_bad_cursor" });
    });
  });

  describe("when the agent walks scenarios.runs_by_org one row a call", () => {
    /** @scenario "scenarios.runs_by_org checks at most 500 organizations a call and pages through every one" */
    it("checks at most 500 a call and answers each organization that ran once, in store order", async () => {
      const { reads, checked } = runReads({ ran: () => matching });

      const { rows, checksPerCall } = await walkPages({
        checked,
        read: (cursor) =>
          reads["scenarios.runs_by_org"]({
            input: { since: SINCE, limit: 1, ...(cursor === undefined ? {} : { cursor }) },
            organizationId: "",
            at: AT,
          }),
      });

      expect(Math.max(...checksPerCall)).toBeLessThanOrEqual(ORGANIZATION_ID_PAGE_LIMIT);
      expect(ours(rows.map((row) => row.organizationId))).toEqual(matching);
    });

    it("answers every organization once, in the database's order, when every one ran", async () => {
      const { reads, checked } = runReads({ ran: () => order });

      const { rows } = await walkPages({
        checked,
        calls: 2 * COUNT,
        read: (cursor) =>
          reads["scenarios.runs_by_org"]({
            input: { since: SINCE, limit: 1, ...(cursor === undefined ? {} : { cursor }) },
            organizationId: "",
            at: AT,
          }),
      });

      expect(ours(rows.map((row) => row.organizationId))).toEqual(order);
    });
  });

  describe("when the agent reads scenarios.runs_by_org on with a cursor from before the bound", () => {
    /** @scenario "scenarios.runs_by_org refuses a cursor handed out before scans were bounded" */
    it("refuses it as a bad cursor", async () => {
      const { reads } = runReads({ ran: () => matching });

      await expect(
        reads["scenarios.runs_by_org"]({
          input: {
            since: SINCE,
            cursor: cursorBeforeTheScan({ name: "scenarios.runs_by_org", key: order[0] ?? "" }),
          },
          organizationId: "",
          at: AT,
        }),
      ).rejects.toMatchObject({ code: "staff_function_bad_cursor" });
    });
  });
});
