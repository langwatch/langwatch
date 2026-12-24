/**
 * A Langy team conversation's key, minted through the api's own `ApiKeyApi.createHeld`, reads its
 * project's traces and analytics through the real project door, api and worker booted live (§7).
 * @vitest-environment node
 * @see specs/langy/team-conversation.feature
 */
import { ApiKeyApi, LANGY_TEAM_API_KEY_NAME } from "@langwatch/api-key-contract";
import { AUTHZ_ENGINE_MIGRATION_NAME } from "@langwatch/authz-contract";
import { generate } from "@langwatch/ksuid";
import { LANGY_TEAM_KEY_PERMISSIONS } from "@langwatch/langy-contract";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  bootLiveApi,
  liveStoresConfigured,
  openLivePrisma,
  removeSeededTraces,
  removeSignedUpRows,
  seedProject,
  seedTraceSummary,
  type LiveApi,
} from "./api-live.fixture.ts";

const ns = generate("test").toString().toLowerCase();
const TRACE_ID = `trace-${ns}`;
const HOUR_MS = 60 * 60 * 1000;

describe.skipIf(!liveStoresConfigured)("given the key minted for a Langy team conversation", () => {
  let connection: ReturnType<typeof openLivePrisma> | null = null;
  let prisma: PrismaClient;
  let api: LiveApi;
  let organizationId: string;
  let projectId: string;
  let otherProjectId: string;
  let teamKey: string;

  async function read({
    path,
    body,
    project = projectId,
  }: {
    path: string;
    body?: unknown;
    project?: string;
  }) {
    const response = await api.fetch(path, {
      headers: {
        Authorization: `Bearer ${teamKey}`,
        "X-Project-Id": project,
        "content-type": "application/json",
      },
      ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }),
    });

    return { status: response.status, body: await response.text() };
  }

  const timeseries = () => ({
    path: "/api/analytics/timeseries",
    body: {
      startDate: Date.now() - HOUR_MS,
      endDate: Date.now() + HOUR_MS,
      series: [{ metric: "metadata.trace_id", aggregation: "cardinality" }],
      filters: {},
      timeScale: "full",
      timeZone: "UTC",
    },
  });

  beforeAll(async () => {
    connection = openLivePrisma({ label: "langy-team-key-reads" });
    prisma = connection.prisma;
    api = await bootLiveApi({ withWorker: true });
    const organization = await prisma.organization.create({
      data: { name: `Team key ${ns}`, slug: `--test-org-team-key-${ns}` },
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
      data: { name: "Platform", slug: `--test-team-team-key-${ns}`, organizationId },
    });
    projectId = (await seedProject({ prisma, teamId: team.id, label: "team-key" })).id;
    otherProjectId = (await seedProject({ prisma, teamId: team.id, label: "team-key-other" })).id;
    await seedTraceSummary({ tenantId: projectId, traceId: TRACE_ID });
    // The key LangyCredentialService.mintTeamTurnKey asks for; its unit test pins the same shape.
    const minted = await api.application.service(ApiKeyApi).createHeld({
      holdKey: `langy-team-conversation:${projectId}:${ns}`,
      key: {
        isSystemManaged: true,
        name: LANGY_TEAM_API_KEY_NAME,
        userId: null,
        createdByUserId: null,
        organizationId,
        permissionMode: "restricted",
        permissions: [...LANGY_TEAM_KEY_PERMISSIONS],
        bindings: [{ role: "CUSTOM", scopeType: "PROJECT", scopeId: projectId }],
        expiresAt: new Date(Date.now() + 6 * HOUR_MS),
      },
    });
    teamKey = minted.token;
  }, 240_000);

  afterAll(async () => {
    await api?.close();
    if (projectId) await removeSeededTraces({ tenantIds: [projectId] });
    if (organizationId) {
      await prisma.auditLog.deleteMany({ where: { organizationId } });
      await prisma.role.deleteMany({ where: { organizationId } });
      // The minted key's own binding and role: a binding holds its key by a foreign key.
      await prisma.roleBinding.deleteMany({ where: { organizationId } });
      await prisma.customRole.deleteMany({ where: { organizationId } });
      await prisma.apiKey.deleteMany({ where: { organizationId } });
      await prisma.systemMigrationTenantState.deleteMany({ where: { tenantId: organizationId } });
    }
    await removeSignedUpRows({
      prisma,
      userIds: [],
      organizationIds: organizationId ? [organizationId] : [],
    });
    await connection?.close();
    // 30 s, because closing the api and its worker takes 7 to 10 s by itself.
  }, 30_000);

  describe("when the turn reads its project", () => {
    /** @scenario "A team turn's key reads its project's traces and analytics" */
    it("answers a trace read from that project", async () => {
      const trace = await read({ path: `/api/traces/${TRACE_ID}` });

      expect(trace.status, trace.body).toBe(200);
      expect(trace.body).toContain(TRACE_ID);
    });

    /** @scenario "A team turn's key reads its project's traces and analytics" */
    it("answers an analytics timeseries", async () => {
      const answer = await read(timeseries());

      expect(answer.status, answer.body).toBe(200);
      expect(answer.body).toContain("currentPeriod");
    });
  });

  describe("when the key names another project of the organization", () => {
    /** @scenario "A team turn's key reads its project's traces and analytics" */
    it("is refused", async () => {
      const trace = await read({ path: `/api/traces/${TRACE_ID}`, project: otherProjectId });

      expect([401, 403], trace.body).toContain(trace.status);
      expect(trace.body).not.toContain("trace_id");
    });
  });
});
