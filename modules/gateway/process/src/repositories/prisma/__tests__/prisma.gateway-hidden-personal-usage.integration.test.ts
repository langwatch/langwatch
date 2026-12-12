/**
 * @vitest-environment node
 * Real Postgres: which keys and budgets the gateway names for analytics to leave out of each
 * reader's spend, read off stored key and budget rows through the production tenancy guard: only
 * the organization asked about, archived budgets and revoked keys included.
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
import { GatewayHiddenPersonalUsageService } from "../../../features/budget/services/gateway-hidden-personal-usage.service.ts";
import { GatewayPersonalKeyReaderService } from "../../../features/budget/services/gateway-personal-key-reader.service.ts";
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
const OTHER_ORG_ID = `org-hpu-other-${ns}`;
const TENANT_ID = `proj-hpu-${ns}`;
const ADMIN_ID = `usr-hpu-admin-${ns}`;
const OWNER_ID = `usr-hpu-owner-${ns}`;
const MEMBER_ID = `usr-hpu-member-${ns}`;
const ORG_HOLDER_ID = `usr-hpu-org-holder-${ns}`;
const TEAM_HOLDER_ID = `usr-hpu-team-holder-${ns}`;
/** A creator the user directory no longer finds: their unmarked key counts as personal. */
const ERASED_ID = `usr-hpu-erased-${ns}`;
const USERS = [ADMIN_ID, OWNER_ID, MEMBER_ID, ORG_HOLDER_ID, TEAM_HOLDER_ID];

/**
 * A shared key, a key a project credential made, the owner's marked key, a member's legacy key,
 * an unmarked key whose creator is gone, and the owner's revoked key.
 */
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
  orphaned: {
    id: `vk-hpu-orphaned-${ns}`,
    principalUserId: null,
    mintedAsPersonal: false,
    createdById: ERASED_ID,
  },
  revoked: {
    id: `vk-hpu-revoked-${ns}`,
    principalUserId: OWNER_ID,
    mintedAsPersonal: true,
    createdById: OWNER_ID,
    status: "REVOKED",
    revokedAt: new Date("2026-06-01T00:00:00.000Z"),
  },
} as const;

/** The owner's marked key and budgets on it and on them, in another organization. */
const OTHER_ORG_KEY = {
  id: `vk-hpu-other-${ns}`,
  principalUserId: OWNER_ID,
  mintedAsPersonal: true,
  createdById: OWNER_ID,
} as const;
const OTHER_ORG_BUDGETS = {
  key: { id: `bdg-hpu-other-key-${ns}`, scopeType: "VIRTUAL_KEY", scopeId: OTHER_ORG_KEY.id },
  owner: { id: `bdg-hpu-other-owner-${ns}`, scopeType: "PRINCIPAL", scopeId: OWNER_ID },
} as const;

/**
 * A budget on each key, one capping each end user of the owner's marked key, the organization's,
 * and the owner's own, live and archived.
 */
const BUDGETS = {
  shared: { id: `bdg-hpu-shared-${ns}`, scopeType: "VIRTUAL_KEY", scopeId: KEYS.shared.id },
  project: { id: `bdg-hpu-project-${ns}`, scopeType: "VIRTUAL_KEY", scopeId: KEYS.project.id },
  marked: { id: `bdg-hpu-marked-${ns}`, scopeType: "VIRTUAL_KEY", scopeId: KEYS.marked.id },
  markedEndUsers: {
    id: `bdg-hpu-marked-end-users-${ns}`,
    scopeType: "ATTRIBUTED_USER",
    scopeId: KEYS.marked.id,
  },
  principalOnly: {
    id: `bdg-hpu-principal-${ns}`,
    scopeType: "VIRTUAL_KEY",
    scopeId: KEYS.principalOnly.id,
  },
  orphaned: { id: `bdg-hpu-orphaned-${ns}`, scopeType: "VIRTUAL_KEY", scopeId: KEYS.orphaned.id },
  revoked: { id: `bdg-hpu-revoked-${ns}`, scopeType: "VIRTUAL_KEY", scopeId: KEYS.revoked.id },
  organization: { id: `bdg-hpu-org-${ns}`, scopeType: "ORGANIZATION", scopeId: ORG_ID },
  owner: { id: `bdg-hpu-owner-${ns}`, scopeType: "PRINCIPAL", scopeId: OWNER_ID },
  ownerArchived: {
    id: `bdg-hpu-owner-archived-${ns}`,
    scopeType: "PRINCIPAL",
    scopeId: OWNER_ID,
    archivedAt: new Date("2026-06-01T00:00:00.000Z"),
  },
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
  const users = MemoryGatewayUserDirectoryChannel.create();
  users.erase({ userId: ERASED_ID });
  const readers = GatewayPersonalKeyReaderService.create({
    permissions: GatewayAuthzScopePermissionsService.create(authz),
    users,
  });
  return GatewayHiddenPersonalUsageService.create({ readers, budgets });
}

const sorted = (ids: readonly string[]) => ids.toSorted((left, right) => left.localeCompare(right));

async function hiddenFor(userId: string) {
  const reader: GatewayBudgetReader = { kind: "member", userId };
  const hidden = await hiddenUsage().getHiddenUsage({ organizationId: ORG_ID, reader });
  return {
    seesOthers: hidden.seesOthers,
    virtualKeyIds: sorted(hidden.virtualKeyIds),
    budgetIds: sorted(hidden.budgetIds),
  };
}

/** A key row as the seeds write it: whose it is, and whether it was revoked. */
type KeySeed = Readonly<{
  id: string;
  principalUserId: string | null;
  mintedAsPersonal: boolean;
  createdById: string;
  status?: "REVOKED";
  revokedAt?: Date;
}>;

/** A budget row as the seeds write it, archived or not. */
type BudgetSeed = Readonly<{
  id: string;
  scopeType: "ORGANIZATION" | "PRINCIPAL" | "VIRTUAL_KEY" | "ATTRIBUTED_USER";
  scopeId: string;
  archivedAt?: Date;
}>;

/** Writes `keys` and `budgets` into `organizationId`. */
async function seed({
  organizationId,
  keys,
  budgets,
}: {
  organizationId: string;
  keys: readonly KeySeed[];
  budgets: readonly BudgetSeed[];
}) {
  await prisma.organization.create({
    data: { id: organizationId, name: organizationId, slug: organizationId },
  });
  for (const { id, ...owner } of keys) {
    await prisma.virtualKey.create({
      data: {
        id,
        organizationId,
        name: id,
        hashedSecret: `hash-${id}`,
        displayPrefix: "lw_vk_hpu",
        traceProjectId: TENANT_ID,
        ...owner,
      },
    });
  }
  for (const budget of budgets) {
    await prisma.gatewayBudget.create({
      data: {
        ...budget,
        organizationId,
        name: budget.id,
        window: "MONTH",
        limitUsd: "10",
        resetsAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
        createdById: ADMIN_ID,
      },
    });
  }
}

describe.skipIf(!databaseUrl)("the gateway's hidden personal usage, off stored rows", () => {
  beforeAll(async () => {
    for (const id of USERS) {
      await prisma.user.create({ data: { id, email: `${id}@hpu.local`, name: id } });
    }
    await seed({
      organizationId: ORG_ID,
      keys: Object.values(KEYS),
      budgets: Object.values(BUDGETS),
    });
    await seed({
      organizationId: OTHER_ORG_ID,
      keys: [OTHER_ORG_KEY],
      budgets: Object.values(OTHER_ORG_BUDGETS),
    });
  });

  afterAll(async () => {
    const organizationIds = [ORG_ID, OTHER_ORG_ID];
    await prisma.gatewayBudget.deleteMany({ where: { organizationId: { in: organizationIds } } });
    await prisma.virtualKey.deleteMany({ where: { organizationId: { in: organizationIds } } });
    await prisma.user.deleteMany({ where: { id: { in: USERS } } });
    await prisma.organization.deleteMany({ where: { id: { in: organizationIds } } });
    await connection?.closeOnce();
    await guarded?.closeOnce();
  });

  describe("given another member of the organization", () => {
    /** @scenario "The gateway names the personal keys and budgets whose spend analytics leaves out for a reader" */
    it("names the owner's keys, revoked too, the orphaned key, and their budgets", async () => {
      expect(await hiddenFor(MEMBER_ID)).toEqual({
        seesOthers: false,
        virtualKeyIds: sorted([KEYS.marked.id, KEYS.orphaned.id, KEYS.revoked.id]),
        budgetIds: sorted([
          BUDGETS.marked.id,
          BUDGETS.markedEndUsers.id,
          BUDGETS.orphaned.id,
          BUDGETS.revoked.id,
          BUDGETS.owner.id,
          BUDGETS.ownerArchived.id,
        ]),
      });
    });

    /** @scenario "The gateway names the personal keys and budgets whose spend analytics leaves out for a reader" */
    it("names the budget capping each end user of the owner's personal key", async () => {
      const { budgetIds } = await hiddenFor(MEMBER_ID);

      expect(budgetIds).toContain(BUDGETS.markedEndUsers.id);
    });

    /** @scenario "The gateway names the personal keys and budgets whose spend analytics leaves out for a reader" */
    it("names nothing of another organization's", async () => {
      const hidden = await hiddenFor(MEMBER_ID);
      const elsewhere = [OTHER_ORG_KEY.id, ...Object.values(OTHER_ORG_BUDGETS).map(({ id }) => id)];

      for (const id of elsewhere) {
        expect([...hidden.virtualKeyIds, ...hidden.budgetIds]).not.toContain(id);
      }
    });
  });

  describe("given the marked key's owner", () => {
    /** @scenario "The gateway names the personal keys and budgets whose spend analytics leaves out for a reader" */
    it("names only the other member's key, the orphaned key, and their budgets", async () => {
      expect(await hiddenFor(OWNER_ID)).toEqual({
        seesOthers: false,
        virtualKeyIds: sorted([KEYS.principalOnly.id, KEYS.orphaned.id]),
        budgetIds: sorted([BUDGETS.principalOnly.id, BUDGETS.orphaned.id]),
      });
    });
  });

  describe("given a holder of virtualKeys:viewOtherPersonal at the organization", () => {
    /** @scenario "The gateway names the personal keys and budgets whose spend analytics leaves out for a reader" */
    it("names nothing", async () => {
      expect(await hiddenFor(ORG_HOLDER_ID)).toEqual({
        seesOthers: true,
        virtualKeyIds: [],
        budgetIds: [],
      });
    });
  });

  describe("given a holder of virtualKeys:viewOtherPersonal on one team only", () => {
    /** @scenario "The gateway names the personal keys and budgets whose spend analytics leaves out for a reader" */
    it("is not exempt, and is told every personal key and budget", async () => {
      expect(await hiddenFor(TEAM_HOLDER_ID)).toEqual({
        seesOthers: false,
        virtualKeyIds: sorted([
          KEYS.marked.id,
          KEYS.principalOnly.id,
          KEYS.orphaned.id,
          KEYS.revoked.id,
        ]),
        budgetIds: sorted([
          BUDGETS.marked.id,
          BUDGETS.markedEndUsers.id,
          BUDGETS.principalOnly.id,
          BUDGETS.orphaned.id,
          BUDGETS.revoked.id,
          BUDGETS.owner.id,
          BUDGETS.ownerArchived.id,
        ]),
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
