/**
 * Links made through `POST /api/trace/{id}/share`, on the api booted wholly live (§7): real keys
 * over HTTP, opened through `sharedTrace.get` with and without a session.
 * @vitest-environment node
 * @see modules/share/specs/share.feature
 * @see specs/ai-gateway/governance/personal-project-readers.feature
 */
import { generateKeyPairSync } from "node:crypto";

import { generate } from "@langwatch/ksuid";
import { skipTenantCheck } from "@langwatch/prisma-client";
import { giveClockBack, moveClockOn } from "@langwatch/test-harness/test-clock";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import {
  bootLiveApi,
  callTrpc,
  type LiveApi,
  type LiveSession,
  liveStoresConfigured,
  openLivePrisma,
  removeSeededTraces,
  seedProject,
  seedRestrictedProjectKey,
  signUpSession,
} from "./api-live.fixture.ts";
import { startMigratedClickHouseEndpoint } from "./monitor-performance.fixture.ts";
import {
  type Answer,
  type LiveKey,
  type LiveProject,
  openDoors,
  openOverseerAccessFor,
  PEOPLE,
  type Person,
  rememberOverseerFlag,
  seedAcmeAndBirch,
  signedEnterpriseLicense,
} from "./personal-projects-doors.fixture.ts";

const database = liveStoresConfigured ? openLivePrisma({ label: "trace-share-link" }) : null;
const prisma = database?.prisma as NonNullable<typeof database>["prisma"];
const ns = generate("test").toString().toLowerCase();

const QUESTION = "how many olives are left";
const ANSWER = "forty-two jars";
const COST = 1.2345;
const NOTHING = { input: false, output: false, cost: false };

const sharedSchema = z.object({ status: z.literal("success"), path: z.string() }).strict();

vi.setConfig({ testTimeout: 90_000 });

const isParams = (key: string) => key === "params";

/** The answer without `params`, the span data as the client sent it: compared on its own below. */
const withoutSentData = (body: string) =>
  JSON.stringify(JSON.parse(body, (key, value) => (isParams(key) ? undefined : value)));

/** Every value an answer holds under `params`, each with where it sits. */
function sentData({ body }: Answer): string[] {
  const found = new Set<string>();
  const walk = (node: unknown, at: string | null): void => {
    if (typeof node === "object" && node !== null) {
      for (const [key, value] of Object.entries(node)) {
        const start = isParams(key) ? key : null;
        walk(value, at === null ? start : `${at}.${key}`);
      }
    } else if (at !== null) found.add(`${at}=${JSON.stringify(node)}`);
  };
  walk(JSON.parse(body), null);
  return [...found].toSorted();
}

/** The page shows span data, and none that a read of the maker's own does not. */
function expectNoMoreSentData(page: Answer, own: Answer) {
  const held = sentData(own);
  expect(sentData(page)).not.toEqual([]);
  expect(sentData(page).filter((value) => !held.includes(value))).toEqual([]);
}

/** Which of these an answer carries: the input, the output, and the cost in its cost fields. */
function seen({ body }: Answer) {
  return {
    input: body.includes(QUESTION),
    output: body.includes(ANSWER),
    cost: withoutSentData(body).includes(String(COST)),
  };
}

async function storedSpans({ projectId, traceId }: { projectId: string; traceId: string }) {
  const { client } = await startMigratedClickHouseEndpoint();
  const answer = await client.query({
    query:
      "SELECT uniqExact(SpanId) AS n FROM stored_spans " +
      "WHERE TenantId = {projectId:String} AND TraceId = {traceId:String}",
    query_params: { projectId, traceId },
    format: "JSONEachRow",
  });
  const [row] = await answer.json<{ n: string }>();
  return Number(row?.n);
}

afterAll(async () => {
  await database?.close();
  giveClockBack();
});

describe.skipIf(!liveStoresConfigured)("given traces shared through the API", () => {
  const signing = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  const traces = { shop: "", quiet: "", olives: "", mias: "" };
  let api: LiveApi;
  let world: Awaited<ReturnType<typeof seedAcmeAndBirch>>;
  let sessions: Record<Person, LiveSession>;
  /** A shared project whose captured input and output are kept to admins. */
  let quiet: LiveProject;
  let shareOnly: LiveKey;
  let shareAndView: LiveKey;
  let putFlagBack: (() => Promise<void>) | undefined;

  const { inApp, change, byKey } = openDoors(() => ({ api, sessions }));

  async function sendTrace(projectId: string): Promise<string> {
    const traceId = generate("trace").toString();
    const startedAt = Date.now() - 60_000;
    const answer = await byKey.ask(world.keys.service, "/api/collector", projectId, {
      trace_id: traceId,
      spans: [
        {
          type: "llm",
          span_id: `span-${traceId}`,
          name: "answer",
          input: { type: "text", value: QUESTION },
          output: { type: "text", value: ANSWER },
          metrics: { cost: COST, prompt_tokens: 3, completion_tokens: 4 },
          timestamps: { started_at: startedAt, finished_at: startedAt + 900 },
        },
      ],
    });
    expect(answer.status, answer.body).toBe(200);
    await vi.waitFor(async () => expect(await storedSpans({ projectId, traceId })).toBe(1), {
      timeout: 60_000,
      interval: 500,
    });
    return traceId;
  }

  /** Until the trace's costs are folded too, a link that hides them proves nothing. */
  const waitUntilAdamSeesAll = (projectId: string, traceId: string) =>
    vi.waitFor(
      async () => {
        const answer = await inApp.trace("adam", projectId, traceId);
        expect(seen(answer), answer.body).toEqual({ input: true, output: true, cost: true });
      },
      { timeout: 60_000, interval: 1_000 },
    );

  const share = (key: LiveKey, projectId: string, traceId: string) =>
    byKey.ask(key, `/api/trace/${traceId}/share`, projectId, {});

  /** Shares and answers the path, which the route must have given. */
  async function pathOf(key: LiveKey, projectId: string, traceId: string): Promise<string> {
    const answer = await share(key, projectId, traceId);
    expect(answer.status, answer.body).toBe(200);
    return sharedSchema.parse(JSON.parse(answer.body)).path;
  }

  /** What the share page is answered for a path; no person is a visitor with no session. */
  const open = (path: string, person?: Person) =>
    callTrpc({
      api,
      path: "sharedTrace.get",
      kind: "query",
      input: { token: path.replace(/^\/share\//, "") },
      ...(person ? { session: sessions[person] } : {}),
      headers: { "x-forwarded-for": `203.0.113.${1 + Math.floor(Math.random() * 250)}` },
    });

  const linksOf = (projectId: string, traceId: string) =>
    prisma.shareLink.findMany({
      where: { projectId, resourceId: traceId },
      orderBy: { createdAt: "asc" },
    });

  /** Holds back every write of a link row, and none of a grant, until `during` is done. */
  const withLinkRowsHeldBack = <T>(during: () => Promise<T>): Promise<T> =>
    prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`
          ${skipTenantCheck({
            // A table lock reads and writes no tenant's data.
            SKIP_TENANT_CHECK: true,
          })}
          LOCK TABLE "ShareLink" IN EXCLUSIVE MODE`;
        return during();
      },
      { timeout: 60_000 },
    );

  /** Until the row of a link being made is really there to be written, and held back. */
  const waitUntilRowIsHeldBack = () =>
    vi.waitFor(
      async () => {
        const [held] = await prisma.$queryRaw<{ writes: number }[]>`
          ${skipTenantCheck({
            // Reads the locks themselves, no tenant's data.
            SKIP_TENANT_CHECK: true,
          })}
          SELECT count(*)::int AS writes FROM pg_locks l JOIN pg_class c ON c.oid = l.relation
          WHERE c.relname = 'ShareLink' AND NOT l.granted`;
        expect(held?.writes).toBeGreaterThan(0);
      },
      { timeout: 30_000, interval: 50 },
    );

  const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  /** Nothing a refused share could have left: a link, a grant or a pin. */
  async function expectNothingWritten(projectId: string, traceId: string) {
    const where = { organizationId: world.acmeId, projectId, scopeId: traceId };
    expect(await linksOf(projectId, traceId)).toEqual([]);
    expect(await prisma.grant.count({ where })).toBe(0);
    expect(await prisma.pinnedTrace.count({ where: { projectId, traceId } })).toBe(0);
  }

  /** Mia looks across Acme and sees no costs; this lets her share as well. */
  async function letMiaShare() {
    const id = `role_sharer_${ns}`;
    const at = new Date();
    const organizationId = world.acmeId;
    await prisma.role.create({
      data: { id, organizationId, name: "Sharer", permissions: ["traces:share"], occurredAt: at },
    });
    await prisma.grant.create({
      data: {
        id: `grant_sharer_${ns}`,
        organizationId,
        principalType: "USER",
        principalId: world.idOf("mia"),
        roleKey: `custom:${id}`,
        source: "grants-service",
        scopeType: "ORGANIZATION",
        scopeId: organizationId,
        occurredAt: at,
      },
    });
  }

  async function restrictedKey(name: string, permissions: readonly string[]): Promise<LiveKey> {
    const token = await seedRestrictedProjectKey({
      prisma,
      organizationId: world.acmeId,
      projectId: world.projects.shop.id,
      userId: world.idOf("adam"),
      permissions,
      name,
    });
    return { id: name, token };
  }

  /** What these tests add to the world, which `world.remove` does not know of. */
  async function removeSharing() {
    const organizationId = world.acmeId;
    const projectId = {
      in: [quiet, ...Object.values(world.projects)].flatMap((p) => p?.id ?? []),
    };
    await prisma.shareLink.deleteMany({ where: { projectId } });
    await prisma.grantUsage.deleteMany({ where: { organizationId, projectId } });
    await prisma.pinnedTrace.deleteMany({ where: { projectId } });
    await prisma.dataPrivacyPolicy.deleteMany({ where: { organizationId } });
    if (quiet) await removeSeededTraces({ tenantIds: [quiet.id] });
  }

  beforeAll(async () => {
    putFlagBack = await rememberOverseerFlag({ prisma });
    await openOverseerAccessFor({ prisma, organizationIds: [] });
    api = await bootLiveApi({
      withWorker: true,
      environment: { LANGWATCH_LICENSE_PUBLIC_KEY: signing.publicKey },
    });
    const signedUp: Partial<Record<Person, LiveSession>> = {};
    for (const person of PEOPLE) signedUp[person] = await signUpSession({ api, label: person });
    sessions = signedUp as Record<Person, LiveSession>;
    world = await seedAcmeAndBirch({
      prisma,
      sessions,
      license: signedEnterpriseLicense({ privateKey: signing.privateKey, label: ns }),
    });
    const { shop, olives, mias } = world.projects;
    await letMiaShare();
    quiet = await seedProject({ prisma, teamId: shop.teamId, label: "quiet" });
    const toAdmins = { disposition: "restrict", audience: { admins: true } };
    await prisma.dataPrivacyPolicy.create({
      data: {
        organizationId: world.acmeId,
        scopeType: "PROJECT",
        scopeId: quiet.id,
        config: { categories: { input: toAdmins, output: toAdmins } },
      },
    });
    shareOnly = await restrictedKey(`share-only-${ns}`, ["traces:share"]);
    shareAndView = await restrictedKey(`share-and-view-${ns}`, ["traces:share", "traces:view"]);
    traces.shop = await sendTrace(shop.id);
    traces.quiet = await sendTrace(quiet.id);
    traces.olives = await sendTrace(olives.id);
    traces.mias = await sendTrace(mias.id);
    await waitUntilAdamSeesAll(quiet.id, traces.quiet);
    await waitUntilAdamSeesAll(shop.id, traces.shop);
  }, 600_000);

  afterAll(async () => {
    try {
      await api?.close();
    } finally {
      try {
        await putFlagBack?.();
      } finally {
        if (world) {
          try {
            await removeSharing();
          } finally {
            await world.remove();
          }
        }
      }
    }
  }, 120_000);

  // In order: a later test counts on what an earlier one left, and Mia loses her access midway.
  describe("when the project is shared", () => {
    /** @scenario "The path the API answers opens the trace" */
    /** @scenario "The API records who made the link" */
    it("answers a path that opens the trace, and records who made the link", async () => {
      const { shop } = world.projects;
      const adams = await pathOf(world.keys.adams, shop.id, traces.shop);
      const nobodys = await pathOf(world.keys.service, shop.id, traces.shop);
      const links = await linksOf(shop.id, traces.shop);

      expect(links.map(({ userId, token }) => ({ userId, path: `/share/${token}` }))).toEqual([
        { userId: world.idOf("adam"), path: adams },
        { userId: null, path: nobodys },
      ]);
      for (const path of [adams, nobodys]) {
        for (const viewer of [undefined, "bea"] as const) {
          const page = await open(path, viewer);
          expect(page.status, page.body).toBe(200);
          expect(seen(page)).toMatchObject({ input: true, output: true });
        }
      }
    });

    /** @scenario "A shared project's old key still makes links" */
    it("still makes links for the project's old key", async () => {
      const { shop } = world.projects;
      const oldKey = { id: "old", token: shop.apiKey };

      const page = await open(await pathOf(oldKey, shop.id, traces.shop));

      expect(page.status, page.body).toBe(200);
    });

    /** @scenario "A key that may share but not view makes no link" */
    it("refuses a key that may share and not view, and makes no link", async () => {
      const { shop } = world.projects;
      const before = await linksOf(shop.id, traces.shop);

      const answer = await share(shareOnly, shop.id, traces.shop);

      expect(answer.status, answer.body).toBe(403);
      expect(JSON.parse(answer.body)).toMatchObject({
        code: "api_key_permission_denied",
        meta: { permission: "traces:view" },
      });
      expect(answer.body).not.toContain("denialReason");
      expect(await linksOf(shop.id, traces.shop)).toEqual(before);
    });

    /** @scenario "Each call through the API makes a link of its own" */
    it("leaves the first person's link as it was when a second person shares", async () => {
      const first = await pathOf(world.keys.adams, quiet.id, traces.quiet);
      const [before] = await linksOf(quiet.id, traces.quiet);

      const second = await pathOf(world.keys.mias, quiet.id, traces.quiet);

      const [after, added] = await linksOf(quiet.id, traces.quiet);
      expect(after).toEqual(before);
      expect(added).toMatchObject({ userId: world.idOf("mia"), visibility: "PUBLIC" });
      expect(second).not.toBe(first);
      expect((await open(first)).status).toBe(200);
      expect((await open(second)).status).toBe(200);
    });

    /** @scenario "A visitor sees no content, cost field or span data the link's maker may not" */
    it("shows no visitor what Mia, who made the link, may not see", async () => {
      const inTheApp = await inApp.trace("mia", quiet.id, traces.quiet);
      const byHerKey = await byKey.ask(world.keys.mias, `/api/trace/${traces.quiet}`, quiet.id);
      const throughTheApi = await pathOf(world.keys.mias, quiet.id, traces.quiet);
      const dialog = await change("mia", "share.createShare", {
        projectId: quiet.id,
        resourceType: "TRACE",
        resourceId: traces.quiet,
        visibility: "PUBLIC",
      });
      const { token } = z.looseObject({ token: z.string() }).parse(dialog.data);

      expect(inTheApp.status, inTheApp.body).toBe(200);
      expect(seen(inTheApp), inTheApp.body).toEqual(NOTHING);
      expect(byHerKey.status, byHerKey.body).toBe(200);
      expect(seen(byHerKey), byHerKey.body).toEqual(NOTHING);
      for (const path of [throughTheApi, `/share/${token}`]) {
        const visitor = await open(path);
        expect(visitor.status, visitor.body).toBe(200);
        expect(seen(visitor), visitor.body).toEqual(NOTHING);
        expectNoMoreSentData(visitor, inTheApp);
        expectNoMoreSentData(visitor, byHerKey);
        // The cost fields are Adam's own right in the project, not something the link gives him.
        expect(seen(await open(path, "adam"))).toEqual({ ...NOTHING, cost: true });
      }
    });

    /** @scenario "A visitor sees no content, cost field or span data the key that made the link may not" */
    it("shows a visitor what the narrow key of a full member reads, and no more", async () => {
      const { shop } = world.projects;
      const read = await byKey.ask(shareAndView, `/api/trace/${traces.shop}`, shop.id);

      const page = await open(await pathOf(shareAndView, shop.id, traces.shop));

      expect(read.status, read.body).toBe(200);
      expect(seen(read), read.body).toEqual({ input: true, output: true, cost: false });
      expect(seen(page), page.body).toEqual(seen(read));
      expectNoMoreSentData(page, read);
    });

    /** @scenario "A link's token stays out of what we record of the call" */
    it("writes no token on the audit rows of these calls", async () => {
      const { shop } = world.projects;
      await pathOf(world.keys.adams, shop.id, traces.shop);
      const links = await linksOf(shop.id, traces.shop);

      const rows = await vi.waitFor(
        async () => {
          const found = await prisma.auditLog.findMany({
            where: { projectId: shop.id, action: "share.createShare" },
          });
          expect(found.length).toBeGreaterThanOrEqual(links.length);
          const text = JSON.stringify(found);
          expect(text).toContain(traces.shop);
          return text;
        },
        { timeout: 30_000, interval: 500 },
      );

      expect(links.length).toBeGreaterThan(0);
      for (const { token } of links) expect(rows).not.toContain(token);
    });

    /** @scenario "A link of a shared project outlives its maker's access" */
    it("still opens Mia's link once she has left the project", async () => {
      const path = await pathOf(world.keys.mias, quiet.id, traces.quiet);

      await prisma.grant.updateMany({
        where: {
          organizationId: world.acmeId,
          principalId: world.idOf("mia"),
          scopeId: world.acmeId,
        },
        data: { revokedAt: new Date() },
      });

      await vi.waitFor(
        async () => expect((await share(world.keys.mias, quiet.id, traces.quiet)).status).toBe(403),
        { timeout: 30_000, interval: 500 },
      );
      expect((await open(path)).status).toBe(200);
    });
  });

  describe("when a link's row lands after its grant", () => {
    const grantsOf = (traceId: string) => ({
      organizationId: world.acmeId,
      projectId: world.projects.shop.id,
      scopeId: traceId,
    });

    /** @scenario "A new share link is answered once its row is there" */
    it("answers a link that opens, through the API and in the app", async () => {
      const { shop } = world.projects;
      const inTheApp = async () => {
        const made = await change("adam", "share.createShare", {
          projectId: shop.id,
          resourceType: "TRACE",
          resourceId: traces.shop,
          visibility: "PUBLIC",
        });
        expect(made.status, made.body).toBe(200);
        return `/share/${z.looseObject({ token: z.string() }).parse(made.data).token}`;
      };

      for (const make of [() => pathOf(world.keys.adams, shop.id, traces.shop), inTheApp]) {
        const links = (await linksOf(shop.id, traces.shop)).length;
        const { making } = await withLinkRowsHeldBack(async () => {
          const answer = make();
          answer.catch(() => null);
          await waitUntilRowIsHeldBack();
          await pause(1_000);
          return { making: answer };
        });

        expect((await open(await making)).status).toBe(200);
        expect(await linksOf(shop.id, traces.shop)).toHaveLength(links + 1);
      }
    });

    /** @scenario "A share link whose row never came is taken back" */
    it("fails and leaves no link when the row does not land in time", async () => {
      const { shop } = world.projects;
      const before = await linksOf(shop.id, traces.shop);
      const live = { ...grantsOf(traces.shop), revokedAt: null };
      const grants = await prisma.grant.count({ where: live });

      const answer = await withLinkRowsHeldBack(async () => {
        const [refused] = await Promise.all([
          share(world.keys.adams, shop.id, traces.shop),
          waitUntilRowIsHeldBack(),
        ]);
        return refused;
      });

      expect(answer.status, answer.body).toBe(500);
      expect(await prisma.grant.count({ where: live })).toBe(grants);
      // The row held back is written now, and the revoke queued behind it takes it away.
      await pause(2_000);
      await vi.waitFor(async () => expect(await linksOf(shop.id, traces.shop)).toEqual(before), {
        timeout: 30_000,
        interval: 500,
      });
    });
  });

  describe("when the project is Olive's own", () => {
    /** @scenario "PP48d Only the owner's own key shares her traces through the API" */
    it("refuses every key that is not hers, and writes nothing", async () => {
      const { olives } = world.projects;
      const { adams, forOlive, service } = world.keys;

      for (const key of [adams, forOlive, service]) {
        const answer = await share(key, olives.id, traces.olives);
        expect(answer.status, answer.body).toBe(403);
        expect(JSON.parse(answer.body)).toMatchObject({ code: "api_key_permission_denied" });
        expect(answer.body).toContain("traces:share");
      }
      const old = await share({ id: "old", token: olives.apiKey }, olives.id, traces.olives);
      expect(old.status, old.body).toBe(403);
      expect(JSON.parse(old.body)).toMatchObject({ code: "legacy_project_key_ingestion_only" });
      await expectNothingWritten(olives.id, traces.olives);
    });

    /** @scenario "PP48d Only the owner's own key shares her traces through the API" */
    it("gives her own key a link that opens for a visitor and for a member", async () => {
      const { olives } = world.projects;

      const path = await pathOf(world.keys.olives, olives.id, traces.olives);

      expect(await linksOf(olives.id, traces.olives)).toEqual([
        expect.objectContaining({ userId: world.idOf("olive") }),
      ]);
      for (const viewer of [undefined, "adam"] as const) {
        const page = await open(path, viewer);
        expect(page.status, page.body).toBe(200);
        expect(seen(page)).toMatchObject({ input: true, output: true });
      }
    });

    /** @scenario "PP48c A link that would open nothing is not made" */
    it("stops opening an owner's link once the project is no longer hers", async () => {
      const { mias } = world.projects;
      const path = await pathOf(world.keys.mias, mias.id, traces.mias);
      expect((await open(path)).status).toBe(200);

      await prisma.project.update({ where: { id: mias.id }, data: { ownerUserId: null } });
      await prisma.team.update({ where: { id: mias.teamId }, data: { ownerUserId: null } });
      await prisma.grant.updateMany({
        where: {
          organizationId: world.acmeId,
          principalId: world.idOf("mia"),
          scopeId: mias.teamId,
        },
        data: { revokedAt: new Date() },
      });

      // Whose a project is, is held for up to a minute.
      moveClockOn({ ms: 60_000 });
      await vi.waitFor(
        async () => {
          const page = await open(path);
          expect(page.status, page.body).toBe(404);
          expect(page.body).toContain("share_link_not_found");
        },
        { timeout: 30_000, interval: 250 },
      );
    }, 150_000);
  });
});
