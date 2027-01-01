/**
 * Staff set a Growth subscription active in the back office of the live api, with the worker
 * beside it: the browser door, ops, billing and data-retention run as deployed.
 * @vitest-environment node
 * @see modules/ops/specs/admin.feature
 */
import {
  GROWTH_INCLUDED_RETENTION_DAYS,
  retentionCategories,
} from "@langwatch/data-retention-contract";
import type { PrismaClient, PlanTypes } from "@langwatch/prisma-client/generated";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  bootLiveApi,
  liveStoresConfigured,
  openLivePrisma,
  removeSignedUpRows,
  seedOrganization,
  signUpSession,
  type LiveApi,
  type LiveSession,
} from "./api-live.fixture.ts";
import { makePlatformOperator } from "./live-updates.fixture.ts";
import { startMigratedClickHouseEndpoint } from "./monitor-performance.fixture.ts";

const GROWTH_PLAN = "GROWTH_SEAT_EUR_MONTHLY";
const RETENTION_EXTENDED = "lw.data_retention.retention_extended";

describe.skipIf(!liveStoresConfigured)("given staff in the back office of the live api", () => {
  let api: LiveApi;
  let prisma: PrismaClient;
  let closePrisma: () => Promise<void>;
  let operator: LiveSession;
  let grant: Awaited<ReturnType<typeof makePlatformOperator>>;
  const organizationIds: string[] = [];

  async function organizationWith({
    plan,
    status = "PENDING",
  }: {
    plan: PlanTypes;
    status?: "PENDING" | "ACTIVE";
  }) {
    const { organization } = await seedOrganization({ prisma, label: "growth-by-hand" });
    organizationIds.push(organization.id);
    const subscription = await prisma.subscription.create({
      data: { organizationId: organization.id, plan, status },
    });
    return { organizationId: organization.id, subscriptionId: subscription.id };
  }

  async function saveInBackOffice(
    method: "create" | "update",
    params: { id?: string; data: Record<string, unknown> },
  ): Promise<void> {
    const response = await api.fetch("/api/admin/subscription", {
      method: "POST",
      headers: { ...operator.headers, "content-type": "application/json" },
      body: JSON.stringify({ method, params }),
    });
    expect({ status: response.status, body: await response.text() }).toMatchObject({ status: 200 });
  }

  async function savedRetention(organizationId: string): Promise<Record<string, number>> {
    const rows = await prisma.retentionPolicy.findMany({ where: { organizationId } });
    return Object.fromEntries(rows.map((row) => [row.category, row.retentionDays]));
  }

  async function recordedEventTypes(organizationId: string): Promise<string[]> {
    const { client } = await startMigratedClickHouseEndpoint();
    const result = await client.query({
      query: "SELECT EventType AS type FROM event_log WHERE TenantId = {tenantId:String}",
      query_params: { tenantId: organizationId },
      format: "JSONEachRow",
    });
    return (await result.json<{ type: string }>()).map(({ type }) => type);
  }

  const setRule = (input: { organizationId: string; category: string; retentionDays: number }) =>
    prisma.retentionPolicy.create({
      data: { ...input, scopeType: "ORGANIZATION", scopeId: input.organizationId },
    });

  const everyCategory = (days: number) =>
    Object.fromEntries(retentionCategories.map((category) => [category, days]));

  beforeAll(async () => {
    // Development is where the back office edits subscriptions without the release's private key.
    api = await bootLiveApi({ environment: { NODE_ENV: "development" }, withWorker: true });
    ({ prisma, close: closePrisma } = openLivePrisma({ label: "growth-by-hand" }));
    operator = await signUpSession({ api, label: "growth-by-hand" });
    grant = await makePlatformOperator({ api, userId: operator.userId });
  }, 600_000);

  afterAll(async () => {
    await grant?.remove();
    if (prisma) {
      await prisma.retentionPolicy.deleteMany({
        where: { organizationId: { in: organizationIds } },
      });
      await prisma.subscription.deleteMany({ where: { organizationId: { in: organizationIds } } });
      await removeSignedUpRows({
        prisma,
        userIds: operator ? [operator.userId] : [],
        organizationIds,
      });
    }
    await closePrisma?.();
    await api?.close();
  });

  describe("when they set a pending Growth subscription active", () => {
    /** @scenario "Growth set active by hand keeps data as a paid start does" */
    /** @scenario "Growth set active by hand sends nothing" */
    it("saves 91 days for every category and records nothing but the longer retention", async () => {
      const { organizationId, subscriptionId } = await organizationWith({ plan: GROWTH_PLAN });

      await saveInBackOffice("update", { id: subscriptionId, data: { status: "ACTIVE" } });

      expect(await savedRetention(organizationId)).toEqual(
        everyCategory(GROWTH_INCLUDED_RETENTION_DAYS),
      );
      await vi.waitFor(
        async () => expect(await recordedEventTypes(organizationId)).toEqual([RETENTION_EXTENDED]),
        { timeout: 60_000, interval: 250 },
      );
      const row = await prisma.subscription.findUniqueOrThrow({ where: { id: subscriptionId } });
      expect(row.status).toBe("ACTIVE");
    });
  });

  describe("when they create a Growth subscription as active", () => {
    /** @scenario "Growth set active by hand keeps data as a paid start does" */
    it("saves 91 days for every category", async () => {
      const { organizationId } = await organizationWith({ plan: "LAUNCH" });

      await saveInBackOffice("create", {
        data: { organizationId, plan: GROWTH_PLAN, status: "ACTIVE" },
      });

      expect(await savedRetention(organizationId)).toEqual(
        everyCategory(GROWTH_INCLUDED_RETENTION_DAYS),
      );
    });
  });

  describe("when the organization chose its own retention first", () => {
    /** @scenario "Growth set active by hand keeps the retention the organization chose" */
    it("keeps its 63 days and fills the categories that had no rule", async () => {
      const { organizationId, subscriptionId } = await organizationWith({ plan: GROWTH_PLAN });
      await setRule({ organizationId, category: "traces", retentionDays: 63 });

      await saveInBackOffice("update", { id: subscriptionId, data: { status: "ACTIVE" } });

      expect(await savedRetention(organizationId)).toEqual({
        ...everyCategory(GROWTH_INCLUDED_RETENTION_DAYS),
        traces: 63,
      });
    });
  });

  describe("when they edit a live Growth subscription or set another plan active", () => {
    /** @scenario "Other subscription edits by hand set no retention" */
    it("adds and changes no rule", async () => {
      const live = await organizationWith({ plan: GROWTH_PLAN, status: "ACTIVE" });
      await setRule({ organizationId: live.organizationId, category: "traces", retentionDays: 49 });
      const launch = await organizationWith({ plan: "LAUNCH" });

      await saveInBackOffice("update", {
        id: live.subscriptionId,
        data: { status: "ACTIVE", maxMembers: 9 },
      });
      await saveInBackOffice("update", { id: launch.subscriptionId, data: { status: "ACTIVE" } });

      expect(await savedRetention(live.organizationId)).toEqual({ traces: 49 });
      expect(await savedRetention(launch.organizationId)).toEqual({});
    });
  });
});
