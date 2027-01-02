/**
 * @vitest-environment node
 * @see specs/auth/sign-up-screening.feature
 * Whose hold a key with no person behind it follows (ADR-223 v27): the organization's founder,
 * kept when they leave, and its earliest member where none was recorded, on memory and Postgres.
 */
import type { AuthzGrantsService } from "@langwatch/authz-contract";
import { createLogger } from "@langwatch/observability";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaTenancyGuardService,
} from "@langwatch/prisma-client";
import { OrganizationUserRole, type PrismaClient } from "@langwatch/prisma-client/generated";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { Temporal } from "@langwatch/time";
import { nanoid } from "nanoid";
import { afterAll, describe, expect, it } from "vitest";

import { MemoryOrganizationMembershipRepository } from "../../memory/memory.organization-membership.repository.ts";
import { MemoryOrganizationDatabase } from "../../memory/memory.organization.database.ts";
import type { OrganizationMembershipRepository } from "../../organization-membership.repository.ts";
import { PrismaOrganizationMembershipRepository } from "../prisma.organization-membership.repository.ts";

const DB_URL = process.env.LANGWATCH_TEST_DATABASE_URL;
const FIRST = Temporal.Instant.from("2026-11-04T12:00:00Z");
const LATER = Temporal.Instant.from("2026-12-04T12:00:00Z");

type Member = { userId: string; joined: typeof FIRST; disabled?: boolean };

/** The store under test, and how its rows are written and taken away. */
type Store = {
  repository: OrganizationMembershipRepository;
  user: (name: string) => Promise<string>;
  /** An organization made before founders were recorded. */
  older: (input: { id: string; members: Member[] }) => Promise<void>;
  leave: (input: { organizationId: string; userId: string }) => Promise<void>;
};

function behavesAsAFounderStore(store: () => Store, namespace: string) {
  /** @scenario "The organization's keys stay held when its held founder leaves" */
  it("keeps who created the organization after they leave it", async () => {
    const { repository, user, leave } = store();
    const founder = await user("founder");
    const organizationId = `org_${namespace}_new`;
    await repository.createAndAssign({
      orgId: organizationId,
      orgName: "Founded Org",
      orgSlug: `--test-${namespace}-new`,
      teamId: `team_${namespace}_new`,
      teamSlug: `--test-${namespace}-new-team`,
      userId: founder,
      pricingModel: "SEAT_EVENT",
    });

    await leave({ organizationId, userId: founder });

    await expect(repository.findFounderUserId({ organizationId })).resolves.toBe(founder);
  });

  /** @scenario "An organization with no founder recorded keeps its earliest member as its founder" */
  it("records the earliest member, disabled or not, and keeps them when they leave", async () => {
    const { repository, user, older, leave } = store();
    const [first, second] = [await user("first"), await user("second")];
    const organizationId = `org_${namespace}_old`;
    await older({
      id: organizationId,
      members: [
        { userId: second, joined: LATER },
        { userId: first, joined: FIRST, disabled: true },
      ],
    });

    await expect(repository.findFounderUserId({ organizationId })).resolves.toBe(first);
    await leave({ organizationId, userId: first });
    await expect(repository.findFounderUserId({ organizationId })).resolves.toBe(first);
    await expect(
      repository.recordMissingFounders({ organizationIds: [organizationId] }),
    ).resolves.toBe(0);
  });

  /** @scenario "The organization's keys stay held when its held founder leaves" */
  it("records the earliest member before they are removed", async () => {
    const { repository, user, older } = store();
    const [first, second] = [await user("removed"), await user("stayed")];
    const organizationId = `org_${namespace}_removed`;
    await older({
      id: organizationId,
      members: [
        { userId: first, joined: FIRST },
        { userId: second, joined: LATER },
      ],
    });

    await repository.deleteMember({ organizationId, userId: first });

    await expect(repository.findMemberUserIds({ organizationId })).resolves.toEqual([second]);
    await expect(repository.findFounderUserId({ organizationId })).resolves.toBe(first);
  });

  /** @scenario "An organization with no founder recorded keeps its earliest member as its founder" */
  it("counts no organization without a member, on a dry run or live", async () => {
    const { repository, older } = store();
    const id = `org_${namespace}_bare`;
    await older({ id, members: [] });

    for (const dryRun of [true, false]) {
      await expect(
        repository.recordFoundersPage({ afterOrganizationId: id.slice(0, -1), limit: 1, dryRun }),
      ).resolves.toEqual({ lastOrganizationId: id, organizations: 1, recorded: 0 });
    }
  });

  /** @scenario "An organization with no founder recorded keeps its earliest member as its founder" */
  it("answers nobody for an organization with no member or one that is not there", async () => {
    const { repository, older } = store();
    await older({ id: `org_${namespace}_empty`, members: [] });

    for (const organizationId of [`org_${namespace}_empty`, `org_${namespace}_missing`]) {
      await expect(repository.findFounderUserId({ organizationId })).resolves.toBeNull();
    }
    await expect(repository.recordMissingFounders({ organizationIds: [] })).resolves.toBe(0);
  });

  /** @scenario "An organization with no founder recorded keeps its earliest member as its founder" */
  it("records a page at a time after the last organization, and nothing on a dry run", async () => {
    const { repository, user, older } = store();
    const member = await user("paged");
    const ids = ["a", "b", "c"].map((name) => `org_${namespace}_page_${name}`);
    for (const id of ids) await older({ id, members: [{ userId: member, joined: FIRST }] });
    const page = { afterOrganizationId: `org_${namespace}_page_`, limit: 2 };

    const dry = await repository.recordFoundersPage({ ...page, dryRun: true });
    const live = await repository.recordFoundersPage({ ...page, dryRun: false });
    const again = await repository.recordFoundersPage({ ...page, dryRun: false });
    const next = await repository.recordFoundersPage({
      afterOrganizationId: live.lastOrganizationId,
      limit: 1,
      dryRun: false,
    });

    const first = { lastOrganizationId: ids[1], organizations: 2 };
    expect(dry).toEqual({ ...first, recorded: 2 });
    expect(live).toEqual({ ...first, recorded: 2 });
    expect(again).toEqual({ ...first, recorded: 0 });
    expect(next).toEqual({ lastOrganizationId: ids[2], organizations: 1, recorded: 1 });
  });
}

describe("MemoryOrganizationMembershipRepository's founders", () => {
  const memory = MemoryOrganizationDatabase.create();
  const store: Store = {
    repository: MemoryOrganizationMembershipRepository.create({ memory }),
    user: async (name) => `user_${name}`,
    older: async ({ id, members }) => {
      memory.organizations.set(id, {
        id,
        name: id,
        slug: id,
        supportContact: null,
        presenceEnabled: false,
        traceSharingEnabled: false,
        primaryIntent: null,
        s3Endpoint: null,
        s3AccessKeyId: null,
        s3SecretAccessKey: null,
        s3Bucket: null,
        stripeCustomerId: null,
        createdAt: FIRST,
        updatedAt: FIRST,
      });
      for (const { userId, joined, disabled } of members) {
        memory.organizationUsers.push({
          userId,
          organizationId: id,
          role: OrganizationUserRole.MEMBER,
          disabledAt: disabled ? LATER : null,
          createdAt: joined,
          updatedAt: joined,
        });
      }
    },
    leave: async ({ organizationId, userId }) => {
      const rows = memory.organizationUsers;
      rows.splice(
        rows.findIndex((row) => row.organizationId === organizationId && row.userId === userId),
        1,
      );
    },
  };
  behavesAsAFounderStore(() => store, "memory");
});

describe.skipIf(!DB_URL)("PrismaOrganizationMembershipRepository's founders", () => {
  const namespace = `founder-${nanoid(8)}`;
  const connection = PrismaConnectionService.create({
    guard: PrismaTenancyGuardService.create(),
    logger: createLogger("langwatch:organization:test:founder"),
  }).connect(PrismaConfigService.create().resolve({ databaseUrl: DB_URL ?? "", log: ["error"] }));
  const prisma = connection.client as PrismaClient;
  const userIds: string[] = [];
  const store: Store = {
    repository: PrismaOrganizationMembershipRepository.create({
      database: prisma,
      cipher: { encrypt: (value: string) => value, decrypt: (value: string) => value },
      grants: createApiFixture<AuthzGrantsService>({
        attachBindings: async () => ({ attached: [], duplicates: [] }),
        revokeBindingsWhere: async () => 0,
      }),
    }),
    user: async (name) => {
      const { id } = await prisma.user.create({
        data: { email: `${name}-${namespace}@test.com`, name },
      });
      userIds.push(id);
      return id;
    },
    older: async ({ id, members }) => {
      await prisma.organization.create({ data: { id, name: id, slug: `--test-${id}` } });
      await prisma.organizationUser.createMany({
        data: members.map(({ userId, joined, disabled }) => ({
          userId,
          organizationId: id,
          role: OrganizationUserRole.MEMBER,
          disabledAt: disabled ? new Date(LATER.epochMilliseconds) : null,
          createdAt: new Date(joined.epochMilliseconds),
        })),
      });
    },
    leave: async ({ organizationId, userId }) => {
      await prisma.organizationUser.deleteMany({ where: { organizationId, userId } });
    },
  };

  afterAll(async () => {
    try {
      const organizations = await prisma.organization.findMany({
        where: { id: { startsWith: `org_${namespace}` } },
        select: { id: true },
      });
      for (const { id } of organizations) {
        // Founding and removing a member each append a seat change, which nothing cascades to.
        await prisma.processManagerOutbox.deleteMany({ where: { projectId: id } });
        await prisma.organizationUser.deleteMany({ where: { organizationId: id } });
        await prisma.team.deleteMany({ where: { organizationId: id } });
        await prisma.organization.delete({ where: { id } });
      }
      await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    } finally {
      await connection.closeOnce();
    }
  });

  behavesAsAFounderStore(() => store, namespace);
});
