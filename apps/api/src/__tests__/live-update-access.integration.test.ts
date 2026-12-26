/**
 * Who a live update is sent to, asked over HTTP on the api booted wholly live over Postgres,
 * Redis and ClickHouse, for every subscription the installed modules declare.
 * @vitest-environment node
 * @see specs/security/live-update-access.feature
 */
import { generate } from "@langwatch/ksuid";
import { RedisConnectionService, type RedisConnection } from "@langwatch/redis-client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  bootLiveApi,
  callTrpc,
  liveStoresConfigured,
  openLivePrisma,
  removeSignedUpRows,
  seedProject,
  signUpSession,
  type LiveApi,
  type LiveSession,
} from "./api-live.fixture.ts";
import {
  broadcastUpdates,
  declaredLiveStreams,
  letReadTurn,
  LIVE_DOORS,
  makePlatformOperator,
  movingConnectionHistory,
  OpenLiveStream,
  recordSubscriptions,
  tenantsOf,
  wellFormedInput,
  type LiveDoor,
  type LiveUpdateSubject,
} from "./live-updates.fixture.ts";

const streams = declaredLiveStreams();
const doors = Object.keys(LIVE_DOORS) as LiveDoor[];
/** Longer than the slowest update: a connection's history is read every four seconds. */
const UPDATE_WITHIN = { timeout: 20_000, interval: 50 };

/** All a refused caller is sent on each door: the greeting, then the refusal. */
const SIGNED_OUT = {
  "/api/sse/": [{ type: "connected" }, { type: "error", message: "UNAUTHORIZED" }],
  "/api/trpc/": [{}, { data: { code: "UNAUTHORIZED" } }],
} as const satisfies Record<LiveDoor, unknown>;
const NOT_PERMITTED = {
  "/api/sse/": [{ type: "connected" }, { type: "error", error: { code: "permission_denied" } }],
  "/api/trpc/": [{}, { data: { code: "FORBIDDEN", error: { code: "permission_denied" } } }],
} as const satisfies Record<LiveDoor, unknown>;

const database = liveStoresConfigured ? openLivePrisma({ label: "live-update-access" }) : null;
const prisma = database?.prisma as NonNullable<typeof database>["prisma"];
const userIds: string[] = [];
const organizationIds: string[] = [];

describe.skipIf(!liveStoresConfigured)("the live updates the api serves", () => {
  let api: LiveApi;
  let redis: RedisConnection;
  let member: LiveSession;
  let outsider: LiveSession;
  let subject: LiveUpdateSubject;
  let operator: Awaited<ReturnType<typeof makePlatformOperator>>;
  let updates: ReturnType<typeof broadcastUpdates>;

  /** A person who founded an organization with one project in it. */
  async function founderOf(label: string) {
    const session = await signUpSession({ api, label });
    userIds.push(session.userId);
    const created = await callTrpc({
      api,
      path: "organization.createAndAssign",
      kind: "mutation",
      input: { orgName: label },
      session,
    });
    const { organization, team } = created.data as {
      organization: { id: string };
      team: { id: string };
    };
    organizationIds.push(organization.id);
    const project = await seedProject({ prisma, teamId: team.id, label });
    return { session, organizationId: organization.id, projectId: project.id };
  }

  const inputFor = (stream: (typeof streams)[number]) =>
    wellFormedInput({
      stream,
      known: { ...subject, sessionId: "reader", connectionId: subject.marker },
    });

  beforeAll(async () => {
    api = await bootLiveApi({
      withWorker: true,
      environment: { FEATURE_FLAG_FORCE_ENABLE: "release_langy_enabled" },
    });
    redis = new RedisConnectionService().connect({
      url: process.env.LANGWATCH_TEST_REDIS_URL,
      clusterEndpoints: undefined,
      dbIndex: process.env.REDIS_DB_INDEX ? Number(process.env.REDIS_DB_INDEX) : undefined,
    })!;
    const founder = await founderOf("live-member");
    member = founder.session;
    outsider = (await founderOf("live-outsider")).session;
    operator = await makePlatformOperator({ api, userId: member.userId });

    const marker = generate("test").toString();
    subject = {
      marker,
      projectId: founder.projectId,
      organizationId: founder.organizationId,
      userId: member.userId,
      exportId: `export-${marker}`,
      conversationId: `conversation-${marker}`,
      turnId: `turn-${marker}`,
      anchor: "trace-list",
    };
    await letReadTurn({ redis, subject });
    movingConnectionHistory(api);
    updates = broadcastUpdates({ api, redis, subject });
  }, 180_000);

  afterAll(async () => {
    const stopped = await Promise.allSettled([operator?.remove(), (async () => updates?.stop())()]);
    vi.restoreAllMocks();
    redis?.disconnect();
    await api?.close();
    await removeSignedUpRows({ prisma, userIds, organizationIds });
    await database?.close();
    const failures = stopped.flatMap((step) => (step.status === "rejected" ? [step.reason] : []));
    if (failures.length > 0) throw new AggregateError(failures, "the live update cleanup failed");
  }, 60_000);

  it("are read from every module that declares one", () => {
    expect(streams.length).toBeGreaterThan(10);
  });

  describe.each(doors)("given updates are flowing and a stream is opened at %s", (door) => {
    describe("when the caller is signed out", () => {
      /** @scenario "A signed-out caller receives no live update while a member receives it" */
      it.each(streams)(
        "sends $path to the member and only a refusal to the caller",
        async (stream) => {
          const { path } = stream;
          const input = inputFor(stream);
          const subscriptions = recordSubscriptions({ api, tenantIds: tenantsOf(subject) });
          const received = await OpenLiveStream.open({ api, door, path, input, session: member });
          try {
            await vi.waitFor(
              () => expect(received.updates(), "broadcastUpdates sends it nothing").not.toEqual([]),
              UPDATE_WITHIN,
            );
            subscriptions.taken();
            const before = received.updates().length;

            const refused = await OpenLiveStream.open({ api, door, path, input });
            await refused.ended;

            expect(refused.payloads()).toMatchObject(SIGNED_OUT[door]);
            expect(subscriptions.taken()).toEqual([]);
            await vi.waitFor(
              () => expect(received.updates().length).toBeGreaterThan(before),
              UPDATE_WITHIN,
            );
          } finally {
            subscriptions.stop();
            await received.close();
          }
        },
        60_000,
      );
    });

    describe("when the caller belongs to another organization", () => {
      /** @scenario "A member of another organization receives no live update" */
      it.each(streams)("sends only a refusal for $path", async (stream) => {
        const { path } = stream;
        const subscriptions = recordSubscriptions({ api, tenantIds: tenantsOf(subject) });
        try {
          const refused = await OpenLiveStream.open({
            api,
            door,
            path,
            input: inputFor(stream),
            session: outsider,
          });
          await refused.ended;

          expect(refused.payloads()).toMatchObject(NOT_PERMITTED[door]);
          expect(subscriptions.taken()).toEqual([]);
        } finally {
          subscriptions.stop();
        }
      });
    });
  });
});
