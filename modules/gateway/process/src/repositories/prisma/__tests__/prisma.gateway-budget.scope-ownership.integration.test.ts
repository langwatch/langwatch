/**
 * @vitest-environment node
 * Real Postgres: whose key a budget's scope and its ledger rows name, read through the production
 * tenancy guard, so the opening rule decides on stored columns rather than a twin's.
 * @see modules/gateway/specs/gateway-budget-service.feature
 */
import { GatewayBudgetNotFoundError } from "@langwatch/gateway-contract";
import { createLogger } from "@langwatch/observability";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaTenancyGuardService,
} from "@langwatch/prisma-client";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
import { nowInstant } from "@langwatch/time";
import { nanoid } from "nanoid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createGatewayTestPrismaConnection } from "../../../app/__tests__/gateway-prisma.fixture.ts";
import { MemoryGatewayBudgetSpendRepository } from "../../memory/memory.gateway-budget-spend.repository.ts";
import { PrismaGatewayBudgetRepository } from "../prisma.gateway-budget.repository.ts";

const databaseUrl = process.env.LANGWATCH_TEST_DATABASE_URL ?? process.env.DATABASE_URL;
// Seeding and cleanup only: the reads under test go through the production guard below.
const connection = databaseUrl ? createGatewayTestPrismaConnection(databaseUrl) : null;
const prisma = connection?.client as PrismaClient;
const guarded = databaseUrl
  ? PrismaConnectionService.create({
      guard: PrismaTenancyGuardService.create({}),
      logger: createLogger("langwatch:gateway:test:budget-scope-ownership"),
    }).connect(PrismaConfigService.create().resolve({ databaseUrl, log: ["error"] }))
  : null;

const ns = nanoid(8);
const ORG_ID = `org-bso-${ns}`;
const FOREIGN_ORG_ID = `org-bso-foreign-${ns}`;
const TENANT_ID = `proj-bso-${ns}`;
const OWNER_ID = `usr-bso-owner-${ns}`;
const ADMIN_ID = `usr-bso-admin-${ns}`;
const PERSONAL_KEY = `vk-bso-personal-${ns}`;
const SHARED_KEY = `vk-bso-shared-${ns}`;
const FOREIGN_KEY = `vk-bso-foreign-${ns}`;
const GONE_KEY = `vk-bso-gone-${ns}`;

/** One budget per scope the opening rule reads a key for, plus a member's and a cross-org one. */
const BUDGETS = {
  personalKey: { id: `bdg-bso-key-${ns}`, scopeType: "VIRTUAL_KEY", scopeId: PERSONAL_KEY },
  endUsersOfPersonalKey: {
    id: `bdg-bso-eu-key-${ns}`,
    scopeType: "ATTRIBUTED_USER",
    scopeId: PERSONAL_KEY,
  },
  endUsersOfProject: {
    id: `bdg-bso-eu-project-${ns}`,
    scopeType: "ATTRIBUTED_USER",
    scopeId: TENANT_ID,
  },
  member: { id: `bdg-bso-member-${ns}`, scopeType: "PRINCIPAL", scopeId: OWNER_ID },
  foreignKey: { id: `bdg-bso-foreign-${ns}`, scopeType: "VIRTUAL_KEY", scopeId: FOREIGN_KEY },
} as const;

const PERSONAL_OWNER = { principalUserId: OWNER_ID, mintedAsPersonal: true, createdById: OWNER_ID };
const SHARED_OWNER = { principalUserId: null, mintedAsPersonal: false, createdById: ADMIN_ID };

const spend = MemoryGatewayBudgetSpendRepository.create();

const repository = () =>
  PrismaGatewayBudgetRepository.create(guarded?.client as PrismaClient, spend);

async function seedKey({
  id,
  organizationId,
  owner,
}: {
  id: string;
  organizationId: string;
  owner: typeof PERSONAL_OWNER | typeof SHARED_OWNER;
}): Promise<void> {
  await prisma.virtualKey.create({
    data: {
      id,
      organizationId,
      name: id,
      hashedSecret: `hash-${id}`,
      displayPrefix: "lw_vk_bso",
      traceProjectId: TENANT_ID,
      ...owner,
    },
  });
}

/** One debit on `budgetId` through `virtualKeyId`, as the ClickHouse ledger would hold it. */
async function debit({
  budgetId,
  virtualKeyId,
}: {
  budgetId: string;
  virtualKeyId: string;
}): Promise<void> {
  await spend.insertDebit([
    {
      tenantId: TENANT_ID,
      budgetId,
      scope: "ATTRIBUTED_USER",
      scopeId: PERSONAL_KEY,
      window: "MONTH",
      virtualKeyId,
      gatewayRequestId: `req-${budgetId}-${virtualKeyId}`,
      amountNanoUsd: 1_000_000_000,
      tokensInput: 0,
      tokensOutput: 0,
      tokensCacheRead: 0,
      tokensCacheWrite: 0,
      model: "gpt-5",
      status: "SUCCESS",
      occurredAt: nowInstant(),
    },
  ]);
}

describe.skipIf(!databaseUrl)("the budget repository's scope ownership reads", () => {
  beforeAll(async () => {
    for (const id of [ORG_ID, FOREIGN_ORG_ID]) {
      await prisma.organization.create({ data: { id, name: id, slug: id } });
    }
    for (const id of [OWNER_ID, ADMIN_ID]) {
      await prisma.user.create({ data: { id, email: `${id}@bso.local`, name: id } });
    }
    await seedKey({ id: PERSONAL_KEY, organizationId: ORG_ID, owner: PERSONAL_OWNER });
    await seedKey({ id: SHARED_KEY, organizationId: ORG_ID, owner: SHARED_OWNER });
    await seedKey({ id: FOREIGN_KEY, organizationId: FOREIGN_ORG_ID, owner: PERSONAL_OWNER });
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
    for (const virtualKeyId of [PERSONAL_KEY, SHARED_KEY, GONE_KEY]) {
      await debit({ budgetId: BUDGETS.endUsersOfPersonalKey.id, virtualKeyId });
    }
  });

  afterAll(async () => {
    await prisma.gatewayBudget.deleteMany({ where: { organizationId: ORG_ID } });
    await prisma.virtualKey.deleteMany({
      where: { organizationId: { in: [ORG_ID, FOREIGN_ORG_ID] } },
    });
    await prisma.user.deleteMany({ where: { id: { in: [OWNER_ID, ADMIN_ID] } } });
    await prisma.organization.deleteMany({ where: { id: { in: [ORG_ID, FOREIGN_ORG_ID] } } });
    await connection?.closeOnce();
    await guarded?.closeOnce();
  });

  describe("when reading a budget's scope ownership", () => {
    /** @scenario "A budget scoped to one person or to a personal key opens only for that person and those allowed to see other members' personal keys" */
    it("names the owner of the key a key's budget, or an end-user cap on a key, is scoped to", async () => {
      const onKey = await repository().getScopeOwnership({
        id: BUDGETS.personalKey.id,
        organizationId: ORG_ID,
      });
      const onEndUsers = await repository().getScopeOwnership({
        id: BUDGETS.endUsersOfPersonalKey.id,
        organizationId: ORG_ID,
      });

      expect(onKey).toEqual({
        scopeType: "VIRTUAL_KEY",
        scopeId: PERSONAL_KEY,
        scopeKeyOwner: PERSONAL_OWNER,
      });
      expect(onEndUsers).toEqual({
        scopeType: "ATTRIBUTED_USER",
        scopeId: PERSONAL_KEY,
        scopeKeyOwner: PERSONAL_OWNER,
      });
    });

    /** @scenario "A budget scoped to one person or to a personal key opens only for that person and those allowed to see other members' personal keys" */
    it("names no key owner for a member's budget or an end-user cap on a project", async () => {
      const member = await repository().getScopeOwnership({
        id: BUDGETS.member.id,
        organizationId: ORG_ID,
      });
      const onProject = await repository().getScopeOwnership({
        id: BUDGETS.endUsersOfProject.id,
        organizationId: ORG_ID,
      });

      expect(member).toEqual({ scopeType: "PRINCIPAL", scopeId: OWNER_ID, scopeKeyOwner: null });
      expect(onProject).toEqual({
        scopeType: "ATTRIBUTED_USER",
        scopeId: TENANT_ID,
        scopeKeyOwner: null,
      });
    });

    /** @scenario "A budget scoped to one person or to a personal key opens only for that person and those allowed to see other members' personal keys" */
    it("names no owner for a key in another organization", async () => {
      const ownership = await repository().getScopeOwnership({
        id: BUDGETS.foreignKey.id,
        organizationId: ORG_ID,
      });

      expect(ownership.scopeKeyOwner).toBeNull();
    });

    /** @scenario "A budget scoped to one person or to a personal key opens only for that person and those allowed to see other members' personal keys" */
    it("refuses a budget another organization holds, as for one that does not exist", async () => {
      await expect(
        repository().getScopeOwnership({
          id: BUDGETS.personalKey.id,
          organizationId: FOREIGN_ORG_ID,
        }),
      ).rejects.toBeInstanceOf(GatewayBudgetNotFoundError);
      await expect(
        repository().getScopeOwnership({ id: `bdg-bso-unknown-${ns}`, organizationId: ORG_ID }),
      ).rejects.toBeInstanceOf(GatewayBudgetNotFoundError);
    });
  });

  describe("when reading a key's ownership", () => {
    /** @scenario "A budget on one person or on a personal key is created only by that person and those allowed to see other members' personal keys" */
    it("reads the principal, the personal mark and the creator off the organization's key", async () => {
      const personal = await repository().findScopeKeyOwnership({
        virtualKeyId: PERSONAL_KEY,
        organizationId: ORG_ID,
      });
      const shared = await repository().findScopeKeyOwnership({
        virtualKeyId: SHARED_KEY,
        organizationId: ORG_ID,
      });

      expect(personal).toEqual(PERSONAL_OWNER);
      expect(shared).toEqual(SHARED_OWNER);
    });

    /** @scenario "A budget on one person or on a personal key is created only by that person and those allowed to see other members' personal keys" */
    it("answers null for a key in another organization or an unknown key", async () => {
      const foreign = await repository().findScopeKeyOwnership({
        virtualKeyId: FOREIGN_KEY,
        organizationId: ORG_ID,
      });
      const inItsOwnOrganization = await repository().findScopeKeyOwnership({
        virtualKeyId: FOREIGN_KEY,
        organizationId: FOREIGN_ORG_ID,
      });
      const unknown = await repository().findScopeKeyOwnership({
        virtualKeyId: GONE_KEY,
        organizationId: ORG_ID,
      });

      expect(foreign).toBeNull();
      expect(inItsOwnOrganization).toEqual(PERSONAL_OWNER);
      expect(unknown).toBeNull();
    });
  });

  describe("when reading a budget's detail", () => {
    /** @scenario "A budget scoped to one person or to a personal key opens only for that person and those allowed to see other members' personal keys" */
    it("names each ledger row's key owner, null for a key gone, and the scope key's owner", async () => {
      const detail = await repository().findDetailById({
        id: BUDGETS.endUsersOfPersonalKey.id,
        organizationId: ORG_ID,
        tenantIds: [TENANT_ID],
      });

      const owners = Object.fromEntries(
        (detail?.recentLedger ?? []).map(({ virtualKeyId, keyOwner }) => [virtualKeyId, keyOwner]),
      );
      expect(owners).toEqual({
        [PERSONAL_KEY]: PERSONAL_OWNER,
        [SHARED_KEY]: SHARED_OWNER,
        [GONE_KEY]: null,
      });
      expect(detail?.scopeKeyOwner).toEqual(PERSONAL_OWNER);
    });

    /** @scenario "A budget scoped to one person or to a personal key opens only for that person and those allowed to see other members' personal keys" */
    it("names the scope key's owner for a key's budget, and none for an end-user cap on a project", async () => {
      const onKey = await repository().findDetailById({
        id: BUDGETS.personalKey.id,
        organizationId: ORG_ID,
        tenantIds: [TENANT_ID],
      });
      const onProject = await repository().findDetailById({
        id: BUDGETS.endUsersOfProject.id,
        organizationId: ORG_ID,
        tenantIds: [TENANT_ID],
      });

      expect(onKey?.scopeKeyOwner).toEqual(PERSONAL_OWNER);
      expect(onProject?.scopeKeyOwner).toBeNull();
    });
  });
});
