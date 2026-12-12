/**
 * @vitest-environment node
 * The budgets a draft or an existing key is held to, read over tRPC off the real application on
 * its memory twins: another member's own budgets leave the list and their GROUP spend reads 0.
 * @see modules/gateway/specs/gateway-budget-service.feature
 */
import { bindTrpcMiddlewareContext, createTrpcRuntime } from "@langwatch/api/trpc";
import type { AuthzApi } from "@langwatch/authz-contract";
import {
  groupBucketScopeId,
  type GatewayBudget,
  type VirtualKeyApiApplicableBudgetsInput,
} from "@langwatch/gateway-contract";
import { MemberNotFoundError, type OrganizationApi } from "@langwatch/organization-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { trpcTestMembers } from "@langwatch/test-harness/trpc-members";
import { Temporal } from "@langwatch/time";
import { initTRPC } from "@trpc/server";
import { describe, expect, it } from "vitest";

import {
  memoryBudgetSeed,
  memoryDebitSeed,
  memoryVirtualKeySeed,
} from "../../__tests__/support/gateway-memory-seeds.fixture.ts";
import { MemoryGatewayChannels } from "../../channels/memory/memory.gateway.channels.ts";
import { MemoryGatewayRepositories } from "../../repositories/memory/memory.gateway.repositories.ts";
import { MemoryGatewayStore } from "../../repositories/memory/memory.gateway.store.ts";
import { gatewaySessionContext, virtualKeyTrpcTransport } from "../virtual-key.trpc.ts";
import { memoryGatewayApp } from "./support/gateway-memory-app.fixture.ts";

type TrpcTestContext = { actor: { id: string } };

const ORG_ID = "org_1";
const TEAM_ID = "team_1";
const TENANT_PROJECT_ID = "project_1";
const GROUP_ID = "grp_1";
const OWNER = "usr_owner";
const PERSONAL_KEY_ID = "vk_personal";

/**
 * What each caller holds at the organization and on the team. Only an organization grant answers
 * an organization check; a team check also reaches the organization's, as a cascade does.
 */
const GRANTS = {
  usr_owner: { organization: [], team: ["virtualKeys:view", "virtualKeys:manage"] },
  usr_team_manager: {
    organization: [],
    team: ["virtualKeys:manage", "virtualKeys:viewOtherPersonal"],
  },
  usr_member: { organization: ["virtualKeys:view"], team: [] },
  usr_auditor: { organization: ["virtualKeys:viewOtherPersonal"], team: ["virtualKeys:manage"] },
} as const satisfies Record<string, { organization: readonly string[]; team: readonly string[] }>;
type Caller = keyof typeof GRANTS;

const ORGANIZATION_BUDGET = budgetOn({ id: "bdg_org", scopeType: "ORGANIZATION", scopeId: ORG_ID });
const TEAM_BUDGET = budgetOn({ id: "bdg_team", scopeType: "TEAM", scopeId: TEAM_ID });
const OWNER_BUDGET = budgetOn({ id: "bdg_owner", scopeType: "PRINCIPAL", scopeId: OWNER });
const GROUP_BUDGET = budgetOn({ id: "bdg_group", scopeType: "GROUP", scopeId: GROUP_ID });
const KEY_BUDGET = budgetOn({ id: "bdg_key", scopeType: "VIRTUAL_KEY", scopeId: PERSONAL_KEY_ID });
const END_USER_BUDGET = budgetOn({
  id: "bdg_end_users",
  scopeType: "ATTRIBUTED_USER",
  scopeId: PERSONAL_KEY_ID,
});

function budgetOn(scope: Pick<GatewayBudget, "id" | "scopeType" | "scopeId">): GatewayBudget {
  return memoryBudgetSeed({ ...scope, organizationId: ORG_ID, name: scope.id });
}

/** Builds the ledger at call time, so each debit lands in the month the read is made in. */
function seededDebits() {
  return [
    // The owner's own bucket of the GROUP budget, the spend another reader must not see.
    memoryDebitSeed({
      budget: GROUP_BUDGET,
      amountUsd: "2.5",
      gatewayRequestId: "req_group",
      bucketScopeId: groupBucketScopeId(GROUP_ID, OWNER),
      tenantId: TENANT_PROJECT_ID,
    }),
    memoryDebitSeed({
      budget: ORGANIZATION_BUDGET,
      amountUsd: "1.25",
      gatewayRequestId: "req_org",
      tenantId: TENANT_PROJECT_ID,
    }),
  ];
}

function authzByGrant() {
  return createApiFixture<AuthzApi>({
    hasPermission: async ({
      userId,
      permission,
      organizationId,
      teamId,
    }: {
      userId: string;
      permission: string;
      organizationId?: string;
      teamId?: string;
    }) => {
      if (!(userId in GRANTS)) return false;
      const grants: { organization: readonly string[]; team: readonly string[] } =
        GRANTS[userId as Caller];
      if (organizationId === ORG_ID) return grants.organization.includes(permission);
      if (teamId === TEAM_ID) return [...grants.organization, ...grants.team].includes(permission);
      return false;
    },
  });
}

/** Answers by grant, but fails the moment anything asks for virtualKeys:viewOtherPersonal. */
function authzFailingOnViewOtherPersonal() {
  const byGrant = authzByGrant();
  return createApiFixture<AuthzApi>({
    hasPermission: async (input) => {
      if (input.permission === "virtualKeys:viewOtherPersonal") {
        throw new Error("virtualKeys:viewOtherPersonal was asked");
      }
      return byGrant.hasPermission(input);
    },
  });
}

/** Every caller is a MEMBER on team_1; only the owner is in the group. */
function organizationsOf({ store }: { store: MemoryGatewayStore }) {
  const at = Temporal.Instant.from("2026-01-01T00:00:00Z");
  return createApiFixture<OrganizationApi>({
    getMember: async ({ organizationId, userId }) => {
      if (!(userId in GRANTS)) throw new MemberNotFoundError(userId);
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
    listGroupsForMember: async ({ organizationId, userId }) =>
      store.groups
        .filter(
          (group) =>
            group.organizationId === organizationId &&
            store.groupMemberships.some(
              (membership) => membership.groupId === group.id && membership.userId === userId,
            ),
        )
        .map((group) => ({
          id: group.id,
          organizationId: group.organizationId,
          name: group.name,
          slug: group.slug ?? group.id,
          externalId: null,
          scimSource: null,
          createdAt: new Date("2026-01-01T00:00:00.000Z"),
          updatedAt: new Date("2026-01-01T00:00:00.000Z"),
          memberCount: 1,
          grants: [],
        })),
  });
}

/** The applicable budgets `caller` reads over tRPC, with `budgets` and the owner's key seeded. */
async function applicableBudgetsAs({
  caller,
  budgets,
  input,
  authz = authzByGrant(),
}: {
  caller: Caller;
  budgets: readonly GatewayBudget[];
  input: VirtualKeyApiApplicableBudgetsInput;
  authz?: AuthzApi;
}) {
  const store = MemoryGatewayStore.create({
    teams: [{ id: TEAM_ID, organizationId: ORG_ID, name: "Platform", slug: "platform" }],
    groups: [{ id: GROUP_ID, organizationId: ORG_ID, name: "Engineering", slug: "engineering" }],
    groupMemberships: [{ groupId: GROUP_ID, userId: OWNER }],
  });
  for (const budget of budgets) store.budgets.set(budget.id, budget);
  const { repositories } = new MemoryGatewayRepositories(store);
  await repositories.virtualKeys.create({
    ...memoryVirtualKeySeed({ id: PERSONAL_KEY_ID, name: "personal", organizationId: ORG_ID }),
    principalUserId: OWNER,
    createdById: OWNER,
  });
  for (const debit of seededDebits()) await repositories.budgetSpend.insertDebit([debit]);
  const app = await memoryGatewayApp({
    channels: MemoryGatewayChannels.create(),
    repositories,
    authz,
    projects: createApiFixture<ProjectApi>({
      listIdsByOrganization: async () => [TENANT_PROJECT_ID],
      listNamesByIds: async () => [],
      resolveTraceDestination: async () => ({ outcome: "unknown" }),
    }),
    organizations: organizationsOf({ store }),
  });
  const trpc = initTRPC.context<TrpcTestContext>().create();
  const router = createTrpcRuntime<TrpcTestContext>({
    root: trpc,
    procedure: trpc.procedure,
    members: trpcTestMembers<TrpcTestContext>(),
  }).mount(virtualKeyTrpcTransport, () => app, {
    middlewareContext: [
      bindTrpcMiddlewareContext(gatewaySessionContext, (ctx) => ({ user: { id: ctx.actor.id } })),
    ],
  });

  const answered = await router.createCaller({ actor: { id: caller } }).applicableBudgets(input);
  return {
    ids: answered.map((budget) => budget.id).toSorted((left, right) => left.localeCompare(right)),
    spentById: Object.fromEntries(answered.map((budget) => [budget.id, budget.spentUsd])),
  };
}

describe("virtualKeys.applicableBudgets", () => {
  describe("given a draft key for usr_owner on team_1", () => {
    const draft: { budgets: GatewayBudget[]; input: VirtualKeyApiApplicableBudgetsInput } = {
      budgets: [ORGANIZATION_BUDGET, TEAM_BUDGET, OWNER_BUDGET, GROUP_BUDGET],
      input: {
        organizationId: ORG_ID,
        scopes: [{ scopeType: "TEAM", scopeId: TEAM_ID }],
        principalUserId: OWNER,
      },
    };
    const everyBudget = {
      ids: ["bdg_group", "bdg_org", "bdg_owner", "bdg_team"],
      spentById: { bdg_group: "2.5", bdg_org: "1.25", bdg_owner: "0", bdg_team: "0" },
    };

    /** @scenario "A draft key's applicable budgets leave out another member's own budgets" */
    it("hides the owner's budget and zeroes GROUP spend for a team-only grant", async () => {
      const answered = await applicableBudgetsAs({ ...draft, caller: "usr_team_manager" });

      expect(answered.ids).toEqual(["bdg_group", "bdg_org", "bdg_team"]);
      expect(answered.spentById).toEqual({ bdg_group: "0", bdg_org: "1.25", bdg_team: "0" });
    });

    /** @scenario "A draft key's applicable budgets leave out another member's own budgets" */
    it("returns every budget with the GROUP spend to the member the draft is for", async () => {
      const answered = await applicableBudgetsAs({ ...draft, caller: OWNER });

      expect(answered).toEqual(everyBudget);
    });

    /** @scenario "A draft key's applicable budgets leave out another member's own budgets" */
    it("returns every budget with the GROUP spend to an organization-level holder", async () => {
      const answered = await applicableBudgetsAs({ ...draft, caller: "usr_auditor" });

      expect(answered).toEqual(everyBudget);
    });
  });

  describe("given usr_owner's personal key vk_personal", () => {
    const existing: { budgets: GatewayBudget[]; input: VirtualKeyApiApplicableBudgetsInput } = {
      budgets: [ORGANIZATION_BUDGET, OWNER_BUDGET, KEY_BUDGET, END_USER_BUDGET, GROUP_BUDGET],
      // The scopes are required by the schema; an existing key resolves on its stored ones.
      input: {
        organizationId: ORG_ID,
        virtualKeyId: PERSONAL_KEY_ID,
        scopes: [{ scopeType: "TEAM", scopeId: TEAM_ID }],
      },
    };
    const everyBudget = {
      ids: ["bdg_end_users", "bdg_group", "bdg_key", "bdg_org", "bdg_owner"],
      spentById: {
        bdg_end_users: "0",
        bdg_group: "2.5",
        bdg_key: "0",
        bdg_org: "1.25",
        bdg_owner: "0",
      },
    };

    /** @scenario "An existing key's applicable budgets leave out its owner's own budgets for anyone else" */
    it("hides the owner's and the key's budgets and zeroes GROUP spend for another member", async () => {
      const answered = await applicableBudgetsAs({ ...existing, caller: "usr_member" });

      expect(answered.ids).toEqual(["bdg_group", "bdg_org"]);
      expect(answered.spentById).toEqual({ bdg_group: "0", bdg_org: "1.25" });
    });

    /** @scenario "An existing key's applicable budgets leave out its owner's own budgets for anyone else" */
    it("returns every budget with the GROUP spend to the key's owner", async () => {
      const answered = await applicableBudgetsAs({ ...existing, caller: OWNER });

      expect(answered).toEqual(everyBudget);
    });

    /** @scenario "An existing key's applicable budgets leave out its owner's own budgets for anyone else" */
    it("returns every budget with the GROUP spend to an organization-level holder", async () => {
      const answered = await applicableBudgetsAs({ ...existing, caller: "usr_auditor" });

      expect(answered).toEqual(everyBudget);
    });
  });

  describe("given a draft whose applicable budgets no one person owns", () => {
    const shared = [ORGANIZATION_BUDGET, TEAM_BUDGET, GROUP_BUDGET];
    const draftFor = ({
      principalUserId,
    }: {
      principalUserId: string | null;
    }): VirtualKeyApiApplicableBudgetsInput => ({
      organizationId: ORG_ID,
      scopes: [{ scopeType: "TEAM", scopeId: TEAM_ID }],
      principalUserId,
    });

    /** @scenario "A key's applicable budgets that no one person owns are read with no permission asked" */
    it("returns every budget, GROUP spend in full, to the member the draft is for", async () => {
      const answered = await applicableBudgetsAs({
        caller: OWNER,
        budgets: shared,
        input: draftFor({ principalUserId: OWNER }),
        authz: authzFailingOnViewOtherPersonal(),
      });

      expect(answered).toEqual({
        ids: ["bdg_group", "bdg_org", "bdg_team"],
        spentById: { bdg_group: "2.5", bdg_org: "1.25", bdg_team: "0" },
      });
    });

    /** @scenario "A key's applicable budgets that no one person owns are read with no permission asked" */
    it("returns the organization's and the team's budgets for a draft with no member", async () => {
      const answered = await applicableBudgetsAs({
        caller: "usr_team_manager",
        budgets: shared,
        input: draftFor({ principalUserId: null }),
        authz: authzFailingOnViewOtherPersonal(),
      });

      expect(answered).toEqual({
        ids: ["bdg_org", "bdg_team"],
        spentById: { bdg_org: "1.25", bdg_team: "0" },
      });
    });
  });
});
