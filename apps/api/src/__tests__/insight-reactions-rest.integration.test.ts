/**
 * `GET /api/v1/insights/:insightId/reactions` through the real project door, api and worker
 * booted live (§7): a project key with analytics:view reads a team insight's reactions, a key
 * without it is refused at the door, and a person's own insight answers as unknown.
 * @vitest-environment node
 * @see modules/insight/specs/insight-team-feed.feature
 */
import { INGESTION_PERMISSIONS } from "@langwatch/api-key-contract";
import { AUTHZ_ENGINE_MIGRATION_NAME } from "@langwatch/authz-contract";
import { InsightApi } from "@langwatch/insight-contract";
import { generate } from "@langwatch/ksuid";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  bootLiveApi,
  liveStoresConfigured,
  openLivePrisma,
  removeSignedUpRows,
  seedProject,
  seedRestrictedProjectKey,
  type LiveApi,
} from "./api-live.fixture.ts";

const stores = liveStoresConfigured;

const INSIGHT_FLAGS = "release_insights,release_insight_actions";
/** The worker folds what the api files; reads wait for the fold, not a fixed sleep. */
const FOLDED = { timeout: 60_000, interval: 500 } as const;

const ns = generate("test").toString().toLowerCase();

describe.skipIf(!stores)("given a team insight member A opened and member A's own insight", () => {
  let connection: ReturnType<typeof openLivePrisma> | null = null;
  let prisma: PrismaClient;
  let api: LiveApi;
  let organizationId: string;
  let projectId: string;
  let memberId: string;
  let teamInsightId: string;
  let personalInsightId: string;
  let readerKey: string;
  let ingestionKey: string;

  const insights = () => api.application.service(InsightApi);

  async function readReactions({ insightId, key }: { insightId: string; key: string }) {
    const response = await api.fetch(`/api/v1/insights/${insightId}/reactions`, {
      headers: { Authorization: `Bearer ${key}` },
    });

    return { status: response.status, body: (await response.json()) as unknown };
  }

  /** A team insight as a team Langy turn files it, once the worker folded member A's open. */
  async function fileOpenedTeamInsight(): Promise<string> {
    const filed = await insights().fileTeamInsight({
      projectId,
      title: "Latency doubled on checkout",
      body: "p95 went from 1.2 s to 2.5 s since Tuesday.",
      tone: "bad",
      validDays: 7,
      turn: { conversationId: `conversation-${ns}`, turnId: `turn-${ns}` },
    });
    await vi.waitFor(async () => {
      const team = await insights().findTeamInsights({ projectId, userId: memberId });
      expect(team.map(({ id }) => id)).toContain(filed.id);
    }, FOLDED);
    await insights().markInsightsSeen({ projectId, insightIds: [filed.id], userId: memberId });
    await vi.waitFor(async () => {
      const { members } = await insights().getInsightReactions({ projectId, insightId: filed.id });
      expect(members.map(({ userId }) => userId)).toEqual([memberId]);
    }, FOLDED);

    return filed.id;
  }

  /** Member A's own insight, once the worker folded it. */
  async function filePersonalInsight(): Promise<string> {
    const filed = await insights().fileInsight({
      projectId,
      title: "Your evaluations slowed down",
      body: "Faithfulness runs take twice as long this week.",
      tone: "watch",
      validDays: 7,
      userId: memberId,
    });
    await vi.waitFor(
      () => insights().getInsightForAgent({ projectId, insightId: filed.id, userId: memberId }),
      FOLDED,
    );

    return filed.id;
  }

  beforeAll(async () => {
    connection = openLivePrisma({ label: "insight-reactions-rest" });
    prisma = connection.prisma;
    api = await bootLiveApi({
      environment: { FEATURE_FLAG_FORCE_ENABLE: INSIGHT_FLAGS },
      withWorker: true,
    });
    const organization = await prisma.organization.create({
      data: { name: `Insight reactions ${ns}`, slug: `--test-org-insight-reactions-${ns}` },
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
      data: { name: "Platform", slug: `--test-team-insight-reactions-${ns}`, organizationId },
    });
    projectId = (await seedProject({ prisma, teamId: team.id, label: "insight-reactions" })).id;
    const member = await prisma.user.create({
      data: { email: `member-a-${ns}@example.com`, name: "Member A" },
    });
    memberId = member.id;
    await prisma.organizationUser.create({
      data: { organizationId, userId: memberId, role: "MEMBER" },
    });
    readerKey = await seedRestrictedProjectKey({
      prisma,
      organizationId,
      projectId,
      userId: null,
      permissions: ["analytics:view"],
      name: `reactions reader ${ns}`,
    });
    ingestionKey = await seedRestrictedProjectKey({
      prisma,
      organizationId,
      projectId,
      userId: null,
      permissions: [...INGESTION_PERMISSIONS],
      name: `ingestion only ${ns}`,
    });
    teamInsightId = await fileOpenedTeamInsight();
    personalInsightId = await filePersonalInsight();
  }, 240_000);

  afterAll(async () => {
    await api?.close();
    if (projectId) {
      await prisma.insightReaderProjection.deleteMany({ where: { projectId } });
      await prisma.insightProjection.deleteMany({ where: { projectId } });
    }
    if (organizationId) {
      await prisma.auditLog.deleteMany({ where: { organizationId } });
      await prisma.role.deleteMany({ where: { organizationId } });
      await prisma.apiKey.deleteMany({ where: { organizationId } });
      await prisma.systemMigrationTenantState.deleteMany({ where: { tenantId: organizationId } });
    }
    await removeSignedUpRows({
      prisma,
      userIds: memberId ? [memberId] : [],
      organizationIds: organizationId ? [organizationId] : [],
    });
    await connection?.close();
    // 30 s, because closing the api and its worker takes 7 to 10 s by itself.
  }, 30_000);

  describe("when a project key without analytics:view asks for the team insight's reactions", () => {
    /** @scenario "getReactions over REST refuses a key without analytics:view" */
    it("is refused 403 at the door, where the handler would have answered 200", async () => {
      const refused = await readReactions({ insightId: teamInsightId, key: ingestionKey });

      expect(refused.status).toBe(403);
      expect(refused.body).toMatchObject({
        type: "permission_denied",
        code: "api_key_permission_denied",
      });
      expect(refused.body).not.toHaveProperty("members");
    });
  });

  describe("when a project key with analytics:view asks for member A's own insight's reactions", () => {
    it("answers 404 insight_not_found, as for an unknown insight", async () => {
      const unknown = await readReactions({ insightId: personalInsightId, key: readerKey });

      expect(unknown.status).toBe(404);
      expect(unknown.body).toMatchObject({ type: "not_found", code: "insight_not_found" });
    });
  });

  describe("when a project key with analytics:view asks for the team insight's reactions", () => {
    it("answers 200 with member A opened", async () => {
      const answered = await readReactions({ insightId: teamInsightId, key: readerKey });

      expect(answered).toEqual({
        status: 200,
        body: {
          insightId: teamInsightId,
          members: [expect.objectContaining({ userId: memberId, openedAt: expect.any(Number) })],
        },
      });
    });
  });
});
