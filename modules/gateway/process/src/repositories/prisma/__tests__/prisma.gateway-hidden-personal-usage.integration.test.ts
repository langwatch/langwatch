/**
 * @vitest-environment node
 * Real Postgres: which keys, budgets and members the gateway names for analytics to leave out of
 * each reader's spend, read off stored key and budget rows through the production tenancy guard.
 * @see modules/gateway/specs/gateway-budget-service.feature
 */
import type { AuthzApi } from "@langwatch/authz-contract";
import type { GatewayBudgetReader } from "@langwatch/gateway-contract";
import { createLogger } from "@langwatch/observability";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaTenancyGuardService,
} from "@langwatch/prisma-client";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { nanoid } from "nanoid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createGatewayTestPrismaConnection } from "../../../app/__tests__/gateway-prisma.fixture.ts";
import { MemoryGatewayUserDirectoryChannel } from "../../../channels/memory/memory.gateway-user-directory.channel.ts";
import { GatewayBudgetVisibilityService } from "../../../features/budget/services/gateway-budget-visibility.service.ts";
import { GatewayHiddenPersonalUsageService } from "../../../features/budget/services/gateway-hidden-personal-usage.service.ts";
import { GatewayAuthzScopePermissionsService } from "../../../services/gateway-authz-scope-permissions.service.ts";
import { MemoryGatewayBudgetSpendRepository } from "../../memory/memory.gateway-budget-spend.repository.ts";
import { PrismaGatewayBudgetRepository } from "../prisma.gateway-budget.repository.ts";

const databaseUrl = process.env.LANGWATCH_TEST_DATABASE_URL ?? process.env.DATABASE_URL;
// Seeding and cleanup only: the reads under test go through the production guard below.
const connection = databaseUrl ? createGatewayTestPrismaConnection(databaseUrl) : null;
const prisma = connection?.client as PrismaClient;
const guarded = databaseUrl
  ? PrismaConnectionService.create({
      guard: PrismaTenancyGuardService.create({}),
      logger: createLogger("langwatch:gateway:test:hidden-personal-usage"),
    }).connect(PrismaConfigService.create().resolve({ databaseUrl, log: ["error"] }))
  : null;

const ns = nanoid(8);
const ORG_ID = `org-hpu-${ns}`;
const TENANT_ID = `proj-hpu-${ns}`;
const ADMIN_ID = `usr-hpu-admin-${ns}`;
const OWNER_ID = `usr-hpu-owner-${ns}`;
const MEMBER_ID = `usr-hpu-member-${ns}`;
const ORG_HOLDER_ID = `usr-hpu-org-holder-${ns}`;
const TEAM_HOLDER_ID = `usr-hpu-team-holder-${ns}`;
const USERS = [ADMIN_ID, OWNER_ID, MEMBER_ID, ORG_HOLDER_ID, TEAM_HOLDER_ID];

/** A shared key, a key a project credential made, the owner's marked key, a member's legacy key. */
const KEYS = {
  shared: {
    id: `vk-hpu-shared-${ns}`,
    principalUserId: null,
    mintedAsPersonal: false,
    createdById: ADMIN_ID,
  },
  project: {
    id: `vk-hpu-project-${ns}`,
    principalUserId: null,
    mintedAsPersonal: false,
    createdById: `svc_${TENANT_ID}`,
  },
  marked: {
    id: `vk-hpu-marked-${ns}`,
    principalUserId: OWNER_ID,
    mintedAsPersonal: true,
    createdById: OWNER_ID,
  },
  principalOnly: {
    id: `vk-hpu-principal-${ns}`,
    principalUserId: MEMBER_ID,
    mintedAsPersonal: false,
    createdById: MEMBER_ID,
  },
} as const;

/** A budget on each key, plus the organization's and the owner's own. */
const BUDGETS = {
  shared: { id: `bdg-hpu-shared-${ns}`, scopeType: "VIRTUAL_KEY", scopeId: KEYS.shared.id },
  project: { id: `bdg-hpu-project-${ns}`, scopeType: "VIRTUAL_KEY", scopeId: KEYS.project.id },
  marked: { id: `bdg-hpu-marked-${ns}`, scopeType: "VIRTUAL_KEY", scopeId: KEYS.marked.id },
  principalOnly: {
    id: `bdg-hpu-principal-${ns}`,
    scopeType: "VIRTUAL_KEY",
    scopeId: KEYS.principalOnly.id,
  },
  organization: { id: `bdg-hpu-org-${ns}`, scopeType: "ORGANIZATION", scopeId: ORG_ID },
  owner: { id: `bdg-hpu-owner-${ns}`, scopeType: "PRINCIPAL", scopeId: OWNER_ID },
} as const;

/**
 * `virtualKeys:viewOtherPersonal`, bound at the organization for one holder and on a team for the
 * other: a team binding confers nothing when the organization is asked.
 */
const authz = createApiFixture<AuthzApi>({
  hasPermission: async ({
    userId,
    organizationId,
    teamId,
  }: {
    userId: string;
    organizationId?: string;
    teamId?: string;
  }) =>
    (userId === ORG_HOLDER_ID && organizationId === ORG_ID) ||
    (userId === TEAM_HOLDER_ID && teamId !== undefined),
});

function hiddenUsage(): GatewayHiddenPersonalUsageService {
  const budgets = PrismaGatewayBudgetRepository.create(
    guarded?.client as PrismaClient,
    MemoryGatewayBudgetSpendRepository.create(),
  );
  const visibility = GatewayBudgetVisibilityService.create({
    permissions: GatewayAuthzScopePermissionsService.create(authz),
    users: MemoryGatewayUserDirectoryChannel.create(),
    budgets,
    // Hidden usage reads no budget through the store.
    store: {} as never,
  });
  return GatewayHiddenPersonalUsageService.create({ visibility, budgets });
}

const sorted = (ids: readonly string[]) => ids.toSorted((left, right) => left.localeCompare(right));

async function hiddenFor(userId: string) {
  const reader: GatewayBudgetReader = { kind: "member", userId };
  const hidden = await hiddenUsage().getHiddenUsage({ organizationId: ORG_ID, reader });
  return {
    virtualKeyIds: sorted(hidden.virtualKeyIds),
    budgetIds: sorted(hidden.budgetIds),
    principalUserIds: sorted(hidden.principalUserIds),
  };
}

describe.skipIf(!databaseUrl)("the gateway's hidden personal usage, off stored rows", () => {
  beforeAll(async () => {
    await prisma.organization.create({ data: { id: ORG_ID, name: ORG_ID, slug: ORG_ID } });
    for (const id of USERS) {
      await prisma.user.create({ data: { id, email: `${id}@hpu.local`, name: id } });
    }
    for (const { id, ...owner } of Object.values(KEYS)) {
      await prisma.virtualKey.create({
        data: {
          id,
          organizationId: ORG_ID,
          name: id,
          hashedSecret: `hash-${id}`,
          displayPrefix: "lw_vk_hpu",
          traceProjectId: TENANT_ID,
          ...owner,
        },
      });
    }
    for (const { id, scopeType, scopeId } of Object.values(BUDGETS)) {
      await prisma.gatewayBudget.create({
        data: {
          id,
          organizationId: ORG_ID,
          scopeType,
          scopeId,
          name: id,
          window: "MONTH",
          limitUsd: "10",
          resetsAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
          createdById: ADMIN_ID,
        },
      });
    }
  });

  afterAll(async () => {
    await prisma.gatewayBudget.deleteMany({ where: { organizationId: ORG_ID } });
    await prisma.virtualKey.deleteMany({ where: { organizationId: ORG_ID } });
    await prisma.user.deleteMany({ where: { id: { in: USERS } } });
    await prisma.organization.deleteMany({ where: { id: ORG_ID } });
    await connection?.closeOnce();
    await guarded?.closeOnce();
  });

  describe("given another member of the organization", () => {
    /** @scenario "The gateway names the personal keys and budgets whose spend analytics leaves out for a reader" */
    it("names the owner's marked key, its budget, the owner's own budget and the owner", async () => {
      expect(await hiddenFor(MEMBER_ID)).toEqual({
        virtualKeyIds: [KEYS.marked.id],
        budgetIds: sorted([BUDGETS.marked.id, BUDGETS.owner.id]),
        principalUserIds: [OWNER_ID],
      });
    });
  });

  describe("given the marked key's owner", () => {
    /** @scenario "The gateway names the personal keys and budgets whose spend analytics leaves out for a reader" */
    it("names only the other member's principal-only key, its budget, and that member", async () => {
      expect(await hiddenFor(OWNER_ID)).toEqual({
        virtualKeyIds: [KEYS.principalOnly.id],
        budgetIds: [BUDGETS.principalOnly.id],
        principalUserIds: [MEMBER_ID],
      });
    });
  });

  describe("given a holder of virtualKeys:viewOtherPersonal at the organization", () => {
    /** @scenario "The gateway names the personal keys and budgets whose spend analytics leaves out for a reader" */
    it("names nothing", async () => {
      expect(await hiddenFor(ORG_HOLDER_ID)).toEqual({
        virtualKeyIds: [],
        budgetIds: [],
        principalUserIds: [],
      });
    });
  });

  describe("given a holder of virtualKeys:viewOtherPersonal on one team only", () => {
    /** @scenario "The gateway names the personal keys and budgets whose spend analytics leaves out for a reader" */
    it("is not exempt, and is told every personal key, budget and member", async () => {
      expect(await hiddenFor(TEAM_HOLDER_ID)).toEqual({
        virtualKeyIds: sorted([KEYS.marked.id, KEYS.principalOnly.id]),
        budgetIds: sorted([BUDGETS.marked.id, BUDGETS.principalOnly.id, BUDGETS.owner.id]),
        principalUserIds: sorted([MEMBER_ID, OWNER_ID]),
      });
    });
  });

  describe("given any reader", () => {
    /** @scenario "The gateway names the personal keys and budgets whose spend analytics leaves out for a reader" */
    it("never names the shared key, the project key or their budgets, or the organization's", async () => {
      for (const userId of [MEMBER_ID, OWNER_ID, TEAM_HOLDER_ID]) {
        const hidden = await hiddenFor(userId);
        expect(hidden.virtualKeyIds).not.toContain(KEYS.shared.id);
        expect(hidden.virtualKeyIds).not.toContain(KEYS.project.id);
        for (const budget of [BUDGETS.shared, BUDGETS.project, BUDGETS.organization]) {
          expect(hidden.budgetIds).not.toContain(budget.id);
        }
      }
    });
  });
});
