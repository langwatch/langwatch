import type { PrismaClient } from "@langwatch/prisma-client/generated";
import { cleanupTestRows } from "@langwatch/test-harness/prisma";
/**
 * Real-Postgres coverage for `ModelProviderCommandService.delete`'s scope-aware lookup: it must
 * resolve org/team/sibling-project credentials, not just the caller's project. Only real
 * Postgres proves the tenancy filter matches and refuses correctly.
 * @vitest-environment node
 * @see specs/model-providers/provider-deletion.feature
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { PrismaModelProviderRepository } from "../repositories/prisma/prisma.model-provider.repository.ts";
import { ModelProviderAuthorizationService } from "../services/model-provider-authorization.service.ts";
import { ModelProviderCommandService } from "../services/model-provider-command.service.ts";
import { ModelProviderScopeService } from "../services/model-provider-scope.service.ts";
import { ModelProviderWriteAuthorizationService } from "../services/model-provider-write-authorization.service.ts";
import {
  DB_URL,
  IdentityModelProviderCredentialCodec,
  createPrismaProjects,
  buildModelProvider,
  cleanupTenancyFixture,
  createTenancyFixture,
  createTestPrismaClient,
  createTestAuthzApi,
  testNamespace,
  type TenancyFixture,
} from "./support/model-provider-integration.support.ts";

const alwaysPermitAuthz = createTestAuthzApi(async () => ({
  permitted: true,
  organizationRole: null,
}));

describe.skipIf(!DB_URL)("ModelProviderCommandService.delete (real Postgres)", () => {
  const prisma: PrismaClient = createTestPrismaClient();
  const repository = PrismaModelProviderRepository.create(
    prisma,
    new IdentityModelProviderCredentialCodec(),
  );
  const scopes = ModelProviderScopeService.create({
    projects: createPrismaProjects(prisma),
    organizations: {} as never,
  });
  const writeAuthorization = ModelProviderWriteAuthorizationService.create(
    ModelProviderAuthorizationService.create(alwaysPermitAuthz),
  );
  const command = ModelProviderCommandService.create({
    privateEndpoints: { bindingsForOrganization: async () => [] },
    repository,
    scopes,
    writeAuthorization,
  } as never);

  const ns = testNamespace("mp-del");
  let fixture: TenancyFixture;
  let siblingProjectId: string;
  let otherFixture: TenancyFixture;

  beforeAll(async () => {
    fixture = await createTenancyFixture(prisma, ns);
    const sibling = await prisma.project.create({
      data: {
        name: `Sibling Project ${ns}`,
        slug: `--test-proj-sib-${ns}`,
        apiKey: `sk-lw-test-sib-${ns}`,
        teamId: fixture.teamId,
        language: "en",
        framework: "test",
      },
    });
    siblingProjectId = sibling.id;
    otherFixture = await createTenancyFixture(prisma, `${ns}-other`);
  });

  afterAll(async () => {
    await cleanupTestRows(prisma, [["project", { id: siblingProjectId }]]);
    await cleanupTenancyFixture(prisma, fixture);
    await cleanupTenancyFixture(prisma, otherFixture);
    await prisma.$disconnect();
  });

  describe("given an ORGANIZATION-scoped provider viewed from a project in that org", () => {
    /** @scenario Delete an organization-scoped provider from a project settings view */
    it("removes the row and its scope grants instead of 404ing", async () => {
      const created = await repository.create(
        buildModelProvider({
          name: `OpenAI Org ${ns}`,
          provider: "openai",
          organizationId: fixture.organizationId,
          customKeys: { OPENAI_API_KEY: `sk-org-${ns}` },
          scopes: [{ scopeType: "ORGANIZATION", scopeId: fixture.organizationId }],
        }),
        { userId: null, apiKeyId: null },
      );

      await command.delete({
        id: created.id,
        projectId: fixture.projectId,
        provider: "openai",
        actorId: fixture.adminUserId,
      } as never);

      const row = await prisma.modelProvider.findUnique({ where: { id: created.id } });
      expect(row).toBeNull();
      const scopeRows = await prisma.modelProviderScope.findMany({
        where: { modelProviderId: created.id },
      });
      expect(scopeRows).toHaveLength(0);
    });
  });

  describe("given a provider scoped only to a sibling project in the same org", () => {
    /** @scenario Delete a provider scoped only to a sibling project in the same org */
    it("removes the row when deleted from a different project's view", async () => {
      const created = await repository.create(
        buildModelProvider({
          name: `Anthropic Sibling ${ns}`,
          provider: "anthropic",
          organizationId: fixture.organizationId,
          customKeys: { ANTHROPIC_API_KEY: `sk-sib-${ns}` },
          scopes: [{ scopeType: "PROJECT", scopeId: siblingProjectId }],
        }),
        { userId: null, apiKeyId: null },
      );

      await command.delete({
        id: created.id,
        projectId: fixture.projectId,
        provider: "anthropic",
        actorId: fixture.adminUserId,
      } as never);

      const row = await prisma.modelProvider.findUnique({ where: { id: created.id } });
      expect(row).toBeNull();
    });
  });

  describe("given a provider that belongs to a different organization", () => {
    /** @scenario Deleting a provider from a different organization is not found */
    it("rejects as not-found and leaves the row intact", async () => {
      const created = await repository.create(
        buildModelProvider({
          name: `OpenAI Other Org ${ns}`,
          provider: "openai",
          organizationId: otherFixture.organizationId,
          customKeys: { OPENAI_API_KEY: `sk-other-${ns}` },
          scopes: [{ scopeType: "ORGANIZATION", scopeId: otherFixture.organizationId }],
        }),
        { userId: null, apiKeyId: null },
      );

      await expect(
        command.delete({
          id: created.id,
          projectId: fixture.projectId,
          provider: "openai",
          actorId: fixture.adminUserId,
        } as never),
      ).rejects.toMatchObject({ code: "model_provider_not_found" });

      const row = await prisma.modelProvider.findUnique({ where: { id: created.id } });
      expect(row).not.toBeNull();

      await prisma.modelProviderScope.deleteMany({ where: { modelProviderId: created.id } });
      await prisma.modelProvider.delete({ where: { id: created.id } });
    });
  });

  describe("given a provider with stored API keys", () => {
    /** @scenario Deleting a provider removes its stored credentials */
    it("leaves no row carrying those credentials", async () => {
      const created = await repository.create(
        buildModelProvider({
          name: `Groq Keyed ${ns}`,
          provider: "groq",
          organizationId: fixture.organizationId,
          customKeys: { GROQ_API_KEY: `sk-groq-${ns}` },
          scopes: [{ scopeType: "PROJECT", scopeId: fixture.projectId }],
        }),
        { userId: null, apiKeyId: null },
      );

      await command.delete({
        id: created.id,
        projectId: fixture.projectId,
        provider: "groq",
        actorId: fixture.adminUserId,
      } as never);

      const row = await prisma.modelProvider.findUnique({ where: { id: created.id } });
      expect(row).toBeNull();
    });
  });
});
