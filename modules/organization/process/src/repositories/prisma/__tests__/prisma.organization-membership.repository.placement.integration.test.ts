/**
 * The placement a sign-up's organization starts on, stored in Postgres by the transaction that
 * creates the organization.
 * @vitest-environment node
 * @see modules/organization/specs/organization-placement.feature
 */
import type { AuthzGrantsService } from "@langwatch/authz-contract";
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

import { PrismaOrganizationMembershipRepository } from "../prisma.organization-membership.repository.ts";
import { PrismaOrganizationRepository } from "../prisma.organization.repository.ts";

const DB_URL = process.env.LANGWATCH_TEST_DATABASE_URL;
const PLACEMENT = "placement_free1";
const cipher = { encrypt: (value: string) => value, decrypt: (value: string) => value };

describe.skipIf(!DB_URL)("PrismaOrganizationMembershipRepository.createAndAssign placement", () => {
  const namespace = `placement-${nanoid(8)}`;
  const userId = `user-${namespace}`;
  const organizationIds: string[] = [];

  const connection = PrismaConnectionService.create({
    guard: PrismaTenancyGuardService.create(),
    logger: createLogger("langwatch:organization:test:placement"),
  }).connect(PrismaConfigService.create().resolve({ databaseUrl: DB_URL ?? "", log: ["error"] }));
  const prisma = connection.client as PrismaClient;

  function repositoryWith(attachBindings: AuthzGrantsService["attachBindings"]) {
    return PrismaOrganizationMembershipRepository.create({
      database: prisma,
      cipher,
      grants: createApiFixture<AuthzGrantsService>({
        attachBindings,
        revokeBindingsWhere: async () => 0,
      }),
    });
  }

  function creationInput() {
    const id = `${namespace}-${nanoid(6).toLowerCase()}`;
    organizationIds.push(`org-${id}`);
    return {
      userId,
      orgId: `org-${id}`,
      orgName: "ACME",
      orgSlug: `org-${id}`,
      teamId: `team-${id}`,
      teamSlug: `team-${id}`,
      pricingModel: "SEAT_EVENT" as const,
    };
  }

  /** The label, and whether the organization's row is as the team's own transaction left it. */
  async function storedPlacement({ orgId }: { orgId: string }) {
    const [row] = await prisma.$queryRaw<{ label: string | null; sameTransaction: boolean }[]>`
      SELECT o."privateClickHouseLabel" AS "label", o.xmin = t.xmin AS "sameTransaction"
      FROM "Organization" o JOIN "Team" t ON t."organizationId" = o."id"
      WHERE t."organizationId" = ${orgId}
    `;
    return row;
  }

  const attached: AuthzGrantsService["attachBindings"] = async ({ bindings }) => ({
    attached: bindings.map(({ bindingId }) => bindingId),
    duplicates: [],
  });

  beforeAll(async () => {
    await prisma.user.create({ data: { id: userId, email: `${namespace}@example.com` } });
  });

  afterAll(async () => {
    const organizationId = { in: organizationIds };
    await prisma.team.deleteMany({ where: { organizationId } });
    await prisma.organizationUser.deleteMany({ where: { organizationId } });
    await prisma.organization.deleteMany({ where: { id: organizationId } });
    await prisma.user.deleteMany({ where: { id: userId } });
    await connection.closeOnce();
  });

  describe("when an organization is created on a placement", () => {
    /** @scenario "The placement is stored with the organization" */
    it("has the placement as soon as its row can be seen, from the creating transaction", async () => {
      const input = creationInput();
      const seenAtTheGrants: unknown[] = [];
      const repository = repositoryWith(async (grants) => {
        seenAtTheGrants.push(await storedPlacement(input));
        return attached(grants);
      });

      await repository.createAndAssign({ ...input, privateClickHouseLabel: PLACEMENT });

      expect(seenAtTheGrants).toEqual([{ label: PLACEMENT, sameTransaction: true }]);
    });
  });

  describe("when an organization is created with no placement", () => {
    it("stores no label", async () => {
      const input = creationInput();

      await repositoryWith(attached).createAndAssign(input);

      expect(await storedPlacement(input)).toMatchObject({ label: null });
    });
  });

  describe("when the creation fails", () => {
    /** @scenario "A sign-up that fails leaves no organization on the placement" */
    it("stores nothing where the transaction itself fails", async () => {
      const taken = creationInput();
      await repositoryWith(attached).createAndAssign(taken);
      const input = { ...creationInput(), teamId: taken.teamId };

      await expect(
        repositoryWith(attached).createAndAssign({ ...input, privateClickHouseLabel: PLACEMENT }),
      ).rejects.toThrow("Unique constraint failed");

      expect(await prisma.organization.count({ where: { id: input.orgId } })).toBe(0);
    });

    /** @scenario "A sign-up that fails leaves no organization on the placement" */
    it("removes the organization where the founder's grants are refused", async () => {
      const input = creationInput();
      const repository = repositoryWith(async () => {
        throw new Error("append unavailable");
      });

      await expect(
        repository.createAndAssign({ ...input, privateClickHouseLabel: PLACEMENT }),
      ).rejects.toThrow("append unavailable");

      expect(await prisma.organization.count({ where: { id: input.orgId } })).toBe(0);
    });
  });

  describe("when private routes of an organization on a placement are recorded", () => {
    /** @scenario "Recording a private route keeps the placement of an organization" */
    it("keeps the placement and stores the S3 label", async () => {
      const input = creationInput();
      await repositoryWith(attached).createAndAssign({
        ...input,
        privateClickHouseLabel: PLACEMENT,
      });

      await PrismaOrganizationRepository.create({
        database: prisma,
        cipher,
      }).recordPrivateDataplaneSeen({
        organizationId: input.orgId,
        clickhouseLabel: "own",
        s3Label: "own",
      });

      expect(
        await prisma.organization.findUnique({
          where: { id: input.orgId },
          select: { privateClickHouseLabel: true, privateS3Label: true },
        }),
      ).toEqual({ privateClickHouseLabel: PLACEMENT, privateS3Label: "own" });
    });
  });
});
