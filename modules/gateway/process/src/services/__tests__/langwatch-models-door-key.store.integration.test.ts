/**
 * @vitest-environment node
 * The project's managed model key on real Postgres: one row keyed `lwm_<projectId>`, made by an
 * upsert, however often or concurrently it is ensured. Spec: langwatch-models-api-key-door.feature
 */
import type { PrismaClient } from "@langwatch/prisma-client/generated";
import { nanoid } from "nanoid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createTraceDestinationProjects } from "../../__tests__/support/trace-destination-project-service.ts";
import { PostgresVirtualKeyAdapter } from "../../__tests__/testing.ts";
import { createGatewayTestPrismaConnection } from "../../app/__tests__/gateway-prisma.fixture.ts";
import type { VirtualKeyService } from "../../features/virtual-key/services/virtual-key.service.ts";
import { PrismaGatewayVirtualKeyRepository } from "../../repositories/prisma/prisma.virtual-key.repository.ts";

const databaseUrl = process.env.LANGWATCH_TEST_DATABASE_URL ?? process.env.DATABASE_URL;
const connection = databaseUrl ? createGatewayTestPrismaConnection(databaseUrl) : null;
const prisma = connection?.client as PrismaClient;

const suffix = nanoid(8);
const ORG_ID = `org-lwm-${suffix}`;
const TEAM_ID = `team-lwm-${suffix}`;
const PROJECTS = [`project-lwm-a-${suffix}`, `project-lwm-b-${suffix}`] as const;

describe.skipIf(!databaseUrl)("the managed model key store (real PG)", () => {
  let repository: VirtualKeyService;

  beforeAll(async () => {
    repository = PostgresVirtualKeyAdapter.createVirtualKeyServiceForTest(
      prisma,
      createTraceDestinationProjects(prisma),
    );
    await prisma.organization.create({ data: { id: ORG_ID, name: "LWM", slug: `lwm-${suffix}` } });
    await prisma.team.create({
      data: { id: TEAM_ID, name: `LWM ${suffix}`, slug: `lwm-${suffix}`, organizationId: ORG_ID },
    });
    for (const id of PROJECTS) {
      await prisma.project.create({
        data: {
          id,
          name: id,
          slug: id,
          teamId: TEAM_ID,
          language: "en",
          framework: "openai",
          apiKey: `${id}-key`,
        },
      });
    }
  }, 120_000);

  afterAll(async () => {
    await prisma.virtualKeyScope.deleteMany({ where: { virtualKey: { organizationId: ORG_ID } } });
    await prisma.virtualKey.deleteMany({ where: { organizationId: ORG_ID } });
    await prisma.project.deleteMany({ where: { id: { in: [...PROJECTS] } } });
    await prisma.team.deleteMany({ where: { id: TEAM_ID } });
    await prisma.organization.deleteMany({ where: { id: ORG_ID } });
  });

  describe("when the same project's key is ensured twice", () => {
    /** @scenario "Resolving the same key twice reuses one managed model key" */
    it("answers the one row keyed lwm_<projectId> both times", async () => {
      const input = { id: `lwm_${PROJECTS[0]}`, organizationId: ORG_ID, projectId: PROJECTS[0] };

      const first = await repository.ensureLangwatchModelsKeyInternal(input);
      const second = await repository.ensureLangwatchModelsKeyInternal(input);

      expect(first.id).toBe(input.id);
      expect(second.id).toBe(input.id);
      expect(await prisma.virtualKey.count({ where: { id: input.id } })).toBe(1);
    });
  });

  describe("when the organization's keys are listed", () => {
    it("never lists the managed model key, which carries its own purpose", async () => {
      const input = { id: `lwm_${PROJECTS[0]}`, organizationId: ORG_ID, projectId: PROJECTS[0] };
      await repository.ensureLangwatchModelsKeyInternal(input);

      const listed = await repository.getAll(ORG_ID);
      const stored = await prisma.virtualKey.findUnique({ where: { id: input.id } });

      expect(stored?.purpose).toBe("LANGWATCH_MODELS");
      expect(listed.map((key) => key.id)).not.toContain(input.id);
    });
  });

  describe("when two first ensures of one project race", () => {
    /** @scenario "Two first resolves of the same key at once make one managed model key" */
    it("makes one row keyed lwm_<projectId>", async () => {
      const input = { id: `lwm_${PROJECTS[1]}`, organizationId: ORG_ID, projectId: PROJECTS[1] };

      const answers = await Promise.all([
        repository.ensureLangwatchModelsKeyInternal(input),
        repository.ensureLangwatchModelsKeyInternal(input),
      ]);

      expect(answers.map((answered) => answered.id)).toEqual([input.id, input.id]);
      expect(await prisma.virtualKey.count({ where: { id: input.id } })).toBe(1);
    });
  });

  describe("when the managed model key was revoked and is ensured again", () => {
    // supports: "A revoked managed model key heals while the LangWatch key is valid"
    it("writes the row back to ACTIVE with its revocation cleared and a new revision", async () => {
      const input = { id: `lwm_${PROJECTS[0]}`, organizationId: ORG_ID, projectId: PROJECTS[0] };
      await repository.ensureLangwatchModelsKeyInternal(input);
      const revoked = await prisma.virtualKey.update({
        where: { id: input.id },
        data: { status: "REVOKED", revokedAt: new Date(), revokedById: "user_operator" },
      });

      await repository.ensureLangwatchModelsKeyInternal(input);

      const stored = await prisma.virtualKey.findUnique({ where: { id: input.id } });
      expect(stored).toMatchObject({ status: "ACTIVE", revokedAt: null, revokedById: null });
      expect(stored?.revision).toBeGreaterThan(revoked.revision);
    });
  });

  describe("when a customer's revoked key is asked to reactivate as a managed one", () => {
    // supports: "A revoked managed model key heals while the LangWatch key is valid"
    it("matches no row, and the customer's key stays revoked", async () => {
      const id = `vk-customer-${suffix}`;
      await prisma.virtualKey.create({
        data: {
          id,
          organizationId: ORG_ID,
          name: "Customer key",
          hashedSecret: `hashed-${suffix}`,
          displayPrefix: "lw_vk_",
          config: {},
          createdById: "user_1",
          status: "REVOKED",
          revokedAt: new Date(),
          purpose: "USER",
        },
      });

      await expect(
        PrismaGatewayVirtualKeyRepository.create(prisma).reactivateManaged({
          id,
          organizationId: ORG_ID,
        }),
      ).rejects.toThrow("No record was found for an update");
      const stored = await prisma.virtualKey.findUnique({ where: { id } });
      expect(stored).toMatchObject({ status: "REVOKED", purpose: "USER" });
    });
  });
});
