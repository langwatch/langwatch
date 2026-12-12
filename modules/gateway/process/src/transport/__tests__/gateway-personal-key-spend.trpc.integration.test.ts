/**
 * @vitest-environment node
 * Another member's personal key's spend, read over tRPC off the real application on its memory
 * twins: the keys table's month spend, one key's usage and the usage summary leave it out for a
 * member who sees the key but not its spend.
 * @see modules/gateway/specs/gateway-budget-service.feature
 */
import { bindTrpcMiddlewareContext, createTrpcRuntime } from "@langwatch/api/trpc";
import type { AuthzApi } from "@langwatch/authz-contract";
import { MemberNotFoundError, type OrganizationApi } from "@langwatch/organization-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { trpcTestMembers } from "@langwatch/test-harness/trpc-members";
import { Temporal } from "@langwatch/time";
import type { TraceApi } from "@langwatch/trace-contract";
import { initTRPC } from "@trpc/server";
import { describe, expect, it } from "vitest";

import {
  memoryBudgetSeed,
  memoryVirtualKeySeed,
} from "../../__tests__/support/gateway-memory-seeds.fixture.ts";
import { MemoryGatewayChannels } from "../../channels/memory/memory.gateway.channels.ts";
import { MemoryGatewayRepositories } from "../../repositories/memory/memory.gateway.repositories.ts";
import { MemoryGatewayStore } from "../../repositories/memory/memory.gateway.store.ts";
import { gatewayUsageTrpcTransport } from "../gateway-usage.trpc.ts";
import { gatewaySessionContext, virtualKeyTrpcTransport } from "../virtual-key.trpc.ts";
import { refusalOf } from "./support/gateway-budget-visibility.fixture.ts";
import { memoryGatewayApp } from "./support/gateway-memory-app.fixture.ts";

type TrpcTestContext = { actor: { id: string } };

const ORG_ID = "org_1";
const TEAM_ID = "team_1";
const PROJECT_ID = "project_1";
const OWNER = "usr_owner";
const PERSONAL_KEY_ID = "vk_personal";
const SHARED_KEY_ID = "vk_shared";
const KEY_BUDGET_ID = "bdg_personal_key";

/** Every caller is a member on team_1, so each sees both team keys; only the auditor sees more. */
const CALLERS = ["usr_owner", "usr_member", "usr_auditor"] as const;
type Caller = (typeof CALLERS)[number];

/** This month's spend per key, as the trace module holds it. */
const SPEND: Readonly<Record<string, string>> = {
  [PERSONAL_KEY_ID]: "2.5",
  [SHARED_KEY_ID]: "1.25",
};

const WINDOW = { fromDate: "2026-12-01T00:00:00.000Z", toDate: "2027-01-01T00:00:00.000Z" };

/** The trace module over `SPEND`, noting each usage read so a refusal can show none was made. */
function traceModule({ reads }: { reads: string[] }) {
  return createApiFixture<TraceApi>({
    findSpendByProjectAndValue: async () =>
      Object.entries(SPEND).map(([value, spentUsd]) => ({
        projectId: PROJECT_ID,
        value,
        spentUsd,
        requests: 1,
        lastOccurredAtMs: 0,
      })),
    findAttributeUsageBuckets: async ({ values }) => {
      reads.push("usage buckets");
      return Object.entries(SPEND)
        .filter(([value]) => values === undefined || values.includes(value))
        .map(([value, totalUsd]) => ({
          value,
          model: "gpt-5",
          day: "2026-12-01",
          totalUsd,
          requests: 1,
          blockedRequests: 0,
        }));
    },
    findAttributedTraces: async () => {
      reads.push("recent traces");
      return [];
    },
  });
}

/** Only the auditor holds `virtualKeys:viewOtherPersonal`, at the organization. */
const authz = createApiFixture<AuthzApi>({
  hasPermission: async ({
    userId,
    permission,
    organizationId,
  }: {
    userId: string;
    permission: string;
    organizationId?: string;
  }) =>
    userId === "usr_auditor" &&
    permission === "virtualKeys:viewOtherPersonal" &&
    organizationId === ORG_ID,
});

const organizations = createApiFixture<OrganizationApi>({
  getMember: async ({ organizationId, userId }) => {
    if (!(CALLERS as readonly string[]).includes(userId)) throw new MemberNotFoundError(userId);
    const at = Temporal.Instant.from("2026-01-01T00:00:00Z");
    return {
      userId,
      organizationId,
      role: "MEMBER",
      disabledAt: null,
      createdAt: at,
      updatedAt: at,
      user: { id: userId, name: userId, email: `${userId}@example.test` },
      teams: [],
    };
  },
  findMemberTeamIds: async () => [TEAM_ID],
});

/** The usage and key procedures for `caller`, over the owner's personal key and a shared key. */
async function proceduresFor({ caller }: { caller: Caller }) {
  const store = MemoryGatewayStore.create({
    teams: [{ id: TEAM_ID, organizationId: ORG_ID, name: "Platform", slug: "platform" }],
  });
  store.budgets.set(
    KEY_BUDGET_ID,
    memoryBudgetSeed({
      id: KEY_BUDGET_ID,
      organizationId: ORG_ID,
      scopeType: "VIRTUAL_KEY",
      scopeId: PERSONAL_KEY_ID,
    }),
  );
  const { repositories } = new MemoryGatewayRepositories(store);
  await repositories.virtualKeys.create({
    ...memoryVirtualKeySeed({ id: PERSONAL_KEY_ID, name: "personal", organizationId: ORG_ID }),
    principalUserId: OWNER,
    createdById: OWNER,
  });
  await repositories.virtualKeys.create(
    memoryVirtualKeySeed({ id: SHARED_KEY_ID, name: "shared", organizationId: ORG_ID }),
  );
  const reads: string[] = [];
  const app = await memoryGatewayApp({
    channels: MemoryGatewayChannels.create(),
    repositories,
    authz,
    projects: createApiFixture<ProjectApi>({
      listIdsByOrganization: async () => [PROJECT_ID],
      listNamesByIds: async () => [],
      resolveTraceDestination: async () => ({ outcome: "unknown" }),
    }),
    organizations,
    traces: traceModule({ reads }),
  });
  const trpc = initTRPC.context<TrpcTestContext>().create();
  const runtime = () =>
    createTrpcRuntime<TrpcTestContext>({
      root: trpc,
      procedure: trpc.procedure,
      members: trpcTestMembers<TrpcTestContext>(),
    });
  const keys = runtime()
    .mount(virtualKeyTrpcTransport, () => app, {
      middlewareContext: [
        bindTrpcMiddlewareContext(gatewaySessionContext, (ctx) => ({ user: { id: ctx.actor.id } })),
      ],
    })
    .createCaller({ actor: { id: caller } });
  const usage = runtime()
    .mount(gatewayUsageTrpcTransport, () => app)
    .createCaller({ actor: { id: caller } });

  return {
    spendThisMonth: () => keys.spendThisMonth({ organizationId: ORG_ID }),
    summary: () => usage.summary({ organizationId: ORG_ID, ...WINDOW }),
    summaryFor: (virtualKeyId: string) =>
      usage.summaryForVirtualKey({ organizationId: ORG_ID, virtualKeyId, ...WINDOW }),
    reads,
  };
}

/** Each key's month spend and direct budget id, keyed by key. */
async function monthSpendSeenBy(caller: Caller) {
  const rows = await (await proceduresFor({ caller })).spendThisMonth();
  return Object.fromEntries(
    rows.map((row) => [
      row.virtualKeyId,
      { spentUsd: row.spentUsd, budgetId: row.budget?.budgetId ?? null },
    ]),
  );
}

const BOTH_KEYS_SPEND = {
  [PERSONAL_KEY_ID]: { spentUsd: "2.5", budgetId: KEY_BUDGET_ID },
  [SHARED_KEY_ID]: { spentUsd: "1.25", budgetId: null },
};

describe("virtualKeys.spendThisMonth, beside another member's personal key", () => {
  /** @scenario "The virtual key list's month spend leaves out another member's personal key" */
  it("gives another member only the shared key's spend, and no entry for the personal key", async () => {
    expect(await monthSpendSeenBy("usr_member")).toEqual({
      [SHARED_KEY_ID]: { spentUsd: "1.25", budgetId: null },
    });
  });

  /** @scenario "The virtual key list's month spend leaves out another member's personal key" */
  it("gives the key's owner both keys' spend and the personal key's budget", async () => {
    expect(await monthSpendSeenBy(OWNER)).toEqual(BOTH_KEYS_SPEND);
  });

  /** @scenario "The virtual key list's month spend leaves out another member's personal key" */
  it("gives a holder of the permission at the organization both keys' spend and the budget", async () => {
    expect(await monthSpendSeenBy("usr_auditor")).toEqual(BOTH_KEYS_SPEND);
  });
});

describe("gatewayUsage.summaryForVirtualKey, on another member's personal key", () => {
  /** @scenario "One key's usage answers another member's personal key exactly as a key that does not exist" */
  it("answers another member exactly as for a key that does not exist, reading no usage", async () => {
    const procedures = await proceduresFor({ caller: "usr_member" });

    const hidden = await refusalOf(procedures.summaryFor(PERSONAL_KEY_ID));
    const unknown = await refusalOf(procedures.summaryFor("vk_unknown"));

    expect(hidden).not.toBeNull();
    expect(hidden).toEqual(unknown);
    expect(procedures.reads).toEqual([]);
  });

  /** @scenario "One key's usage answers another member's personal key exactly as a key that does not exist" */
  it("answers the key's owner and a holder of the permission at the organization", async () => {
    for (const caller of [OWNER, "usr_auditor"] as const) {
      const summary = await (await proceduresFor({ caller })).summaryFor(PERSONAL_KEY_ID);

      expect(summary).toMatchObject({ totalUsd: "2.500000", totalRequests: 1 });
    }
  });
});

describe("gatewayUsage.summary, beside another member's personal key", () => {
  /** @scenario "The usage summary leaves out other members' personal keys" */
  it("counts only the shared key for another member", async () => {
    const summary = await (await proceduresFor({ caller: "usr_member" })).summary();

    expect(summary).toMatchObject({ totalUsd: "1.250000", totalRequests: 1 });
    expect(summary.byVirtualKey.map(({ virtualKeyId }) => virtualKeyId)).toEqual([SHARED_KEY_ID]);
  });

  /** @scenario "The usage summary leaves out other members' personal keys" */
  it("counts both keys for the key's owner and a holder of the permission at the organization", async () => {
    for (const caller of [OWNER, "usr_auditor"] as const) {
      const summary = await (await proceduresFor({ caller })).summary();

      expect(summary).toMatchObject({ totalUsd: "3.750000", totalRequests: 2 });
      expect(summary.byVirtualKey.map(({ virtualKeyId }) => virtualKeyId).toSorted()).toEqual([
        PERSONAL_KEY_ID,
        SHARED_KEY_ID,
      ]);
    }
  });
});
