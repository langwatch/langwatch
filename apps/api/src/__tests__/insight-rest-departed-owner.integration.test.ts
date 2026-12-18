/**
 * `/api/v1/insights` through the real project door, api and worker booted live (§7): a member's
 * personal key reads until they are removed from the organisation, then it reads nothing.
 * @vitest-environment node
 * @see modules/insight/specs/insight-feed-card-actions.feature
 */
import { createHash, randomBytes } from "node:crypto";

import { API_KEY_PREFIX } from "@langwatch/api-key-contract";
import { AUTHZ_ENGINE_MIGRATION_NAME } from "@langwatch/authz-contract";
import { generate } from "@langwatch/ksuid";
import { OrganizationApi } from "@langwatch/organization-contract";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  bootLiveApi,
  liveStoresConfigured,
  openLivePrisma,
  removeSignedUpRows,
  seedProject,
  type LiveApi,
} from "./api-live.fixture.ts";

const stores = liveStoresConfigured;

const INSIGHT_FLAGS = "release_insights,release_insight_actions";
/** Past the 5 s a verified key's answer is held (ADR-210), so the door asks Postgres again. */
const HELD_ANSWER_LAPSE_MS = 6_000;

const ns = generate("test").toString().toLowerCase();

describe.skipIf(!stores)("given a member's personal API key with analytics:view", () => {
  let connection: ReturnType<typeof openLivePrisma> | null = null;
  let prisma: PrismaClient;
  let api: LiveApi;
  let organizationId: string;
  let projectId: string;
  let memberId: string;
  let administratorId: string;
  let memberKey: string;

  /** A person in the organisation as admission leaves one: the seat and an organisation grant. */
  async function seedPerson({ label }: { label: string }): Promise<string> {
    const user = await prisma.user.create({
      data: { email: `${label}-${ns}@example.com`, name: label },
    });
    await prisma.organizationUser.create({
      data: { organizationId, userId: user.id, role: "ADMIN" },
    });
    await prisma.grant.create({
      data: {
        id: `grant-user-${label}-${ns}`,
        organizationId,
        principalType: "USER",
        principalId: user.id,
        roleKey: "admin",
        source: "grants-service",
        scopeType: "ORGANIZATION",
        scopeId: organizationId,
        occurredAt: new Date(),
      },
    });

    return user.id;
  }

  /** The member's own key, holding only analytics:view on the project, as the mint writes it. */
  async function seedPersonalKey({ userId }: { userId: string }): Promise<string> {
    const lookupId = randomBytes(8).toString("hex");
    const secret = randomBytes(24).toString("hex");
    const apiKey = await prisma.apiKey.create({
      data: {
        name: `insights reader ${ns}`,
        lookupId,
        hashedSecret: createHash("sha256").update(secret).digest("hex"),
        permissionMode: "restricted",
        userId,
        createdByUserId: userId,
        organizationId,
      },
    });
    const roleId = `apikey:${apiKey.id}`;
    await prisma.role.create({
      data: {
        id: roleId,
        organizationId,
        name: roleId,
        permissions: ["analytics:view"],
        kind: "system_api_key",
        occurredAt: new Date(),
      },
    });
    await prisma.grant.create({
      data: {
        id: `grant-${apiKey.id}`,
        organizationId,
        principalType: "API_KEY",
        principalId: apiKey.id,
        roleKey: `custom:${roleId}`,
        source: "grants-service",
        scopeType: "PROJECT",
        scopeId: projectId,
        occurredAt: new Date(),
      },
    });

    return `${API_KEY_PREFIX}${lookupId}_${secret}`;
  }

  async function read(path: string) {
    const response = await api.fetch(path, {
      headers: { Authorization: `Bearer ${memberKey}` },
    });

    return { status: response.status, body: (await response.json()) as unknown };
  }

  const missingInsight = `/api/v1/insights/insight-missing-${ns}`;

  beforeAll(async () => {
    connection = openLivePrisma({ label: "insight-rest-departed-owner" });
    prisma = connection.prisma;
    api = await bootLiveApi({
      environment: { FEATURE_FLAG_FORCE_ENABLE: INSIGHT_FLAGS },
      withWorker: true,
    });
    const organization = await prisma.organization.create({
      data: { name: `Insights ${ns}`, slug: `--test-org-insights-${ns}` },
    });
    organizationId = organization.id;
    await prisma.systemMigrationTenantState.create({
      data: {
        migrationName: AUTHZ_ENGINE_MIGRATION_NAME,
        tenantId: organizationId,
        status: "finalized",
        occurredAt: new Date(),
      },
    });
    const team = await prisma.team.create({
      data: { name: "Platform", slug: `--test-team-insights-${ns}`, organizationId },
    });
    projectId = (await seedProject({ prisma, teamId: team.id, label: "insights" })).id;
    administratorId = await seedPerson({ label: "administrator" });
    memberId = await seedPerson({ label: "member" });
    memberKey = await seedPersonalKey({ userId: memberId });
  }, 240_000);

  afterAll(async () => {
    await api?.close();
    if (organizationId) {
      await prisma.auditLog.deleteMany({ where: { organizationId } });
      await prisma.role.deleteMany({ where: { organizationId } });
      await prisma.apiKey.deleteMany({ where: { organizationId } });
      await prisma.systemMigrationTenantState.deleteMany({ where: { tenantId: organizationId } });
    }
    await removeSignedUpRows({
      prisma,
      userIds: [memberId, administratorId].filter(Boolean),
      organizationIds: organizationId ? [organizationId] : [],
    });
    await connection?.close();
  });

  describe("when an administrator removes the member from the organisation", () => {
    /** @scenario "A key whose owner left the organisation reads no insights" */
    it("answers both reads while they are a member and refuses both once they left", async () => {
      const listed = await read("/api/v1/insights");
      const missing = await read(missingInsight);

      await api.application
        .service(OrganizationApi)
        .deleteMember({ organizationId, userId: memberId }, { id: administratorId });
      await new Promise((resolve) => setTimeout(resolve, HELD_ANSWER_LAPSE_MS));
      const listedAfter = await read("/api/v1/insights");
      const missingAfter = await read(missingInsight);

      expect(listed).toEqual({ status: 200, body: [] });
      expect(missing.status).toBe(404);
      expect(missing.body).toMatchObject({ code: "insight_not_found" });
      for (const refused of [listedAfter, missingAfter]) {
        expect(refused.status).toBe(401);
        expect(refused.body).toMatchObject({ code: "invalid_credentials" });
      }
    }, 60_000);
  });
});
