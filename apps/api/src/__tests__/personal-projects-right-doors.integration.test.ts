/**
 * Personal projects at the doors of the api booted wholly live (§7): who reads inside one, by
 * session and by key, and who is given and loses the right to look.
 * @vitest-environment node
 * @see specs/ai-gateway/governance/personal-project-privacy.feature
 */
import { createSign, generateKeyPairSync } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { AUTHZ_ENGINE_MIGRATION_NAME } from "@langwatch/authz-contract";
import type { LicenseData } from "@langwatch/enterprise-licensing-contract";
import { generate } from "@langwatch/ksuid";
import { Prisma } from "@langwatch/prisma-client/generated";
import { DATASET_ATTACHMENT_PURPOSE } from "@langwatch/stored-object-contract";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import {
  bootLiveApi,
  callTrpc,
  type LiveApi,
  type LiveSession,
  liveStoresConfigured,
  openLivePrisma,
  removeSignedUpRows,
  seedOrganization,
  signUpSession,
} from "./api-live.fixture.ts";
import { langWatchQLEnvironment, provisionLangWatchQL } from "./live-langwatch-ql.fixture.ts";
import { startMigratedClickHouseEndpoint } from "./monitor-performance.fixture.ts";
import {
  type LiveKey,
  openOverseerAccessFor,
  OVERSEER_FLAG,
  PEOPLE,
  type Person,
  rememberOverseerFlag,
  seedAcmeAndBirch,
} from "./personal-projects-doors.fixture.ts";

const database = liveStoresConfigured
  ? openLivePrisma({ label: "personal-projects-right-doors" })
  : null;
const prisma = database?.prisma as NonNullable<typeof database>["prisma"];

const ns = generate("test").toString().toLowerCase();
const STATES = ["never opened", "opened"] as const;
type State = (typeof STATES)[number];

const dashboardSchema = z.looseObject({ id: z.string(), name: z.string() });
const mintedKeySchema = z.object({ token: z.string(), apiKey: z.object({ id: z.string() }) });
const identifiedSchema = z.object({ id: z.string() });

vi.setConfig({ testTimeout: 90_000 });

afterAll(() => database?.close());

/** The licence an Enterprise organization holds: signed by a key pair only this suite knows. */
function signedEnterpriseLicense({ privateKey }: { privateKey: string }): string {
  const data: LicenseData = {
    licenseId: `lic-${ns}`,
    version: 1,
    organizationName: `Acme ${ns}`,
    email: "admin@acme.example",
    issuedAt: "2024-01-01T00:00:00Z",
    expiresAt: "2099-12-31T23:59:59Z",
    plan: {
      type: "ENTERPRISE",
      name: "Enterprise",
      maxMembers: 100,
      maxProjects: 500,
      maxMessagesPerMonth: 10_000_000,
      maxWorkflows: 1000,
      maxPrompts: 1000,
      maxEvaluators: 1000,
      maxScenarios: 1000,
      canPublish: true,
    },
  };
  const signature = createSign("SHA256").update(JSON.stringify(data)).sign(privateKey, "base64");

  return Buffer.from(JSON.stringify({ data, signature }), "utf-8").toString("base64");
}

describe.skipIf(!liveStoresConfigured)("given Adam, an admin who does not hold the right", () => {
  const keys = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  const organizationIds: Partial<Record<State, string>> = {};
  const userIds: string[] = [];
  let api: LiveApi;
  let adam: LiveSession;
  /** Undefined until setup reads the row; null when it read and there was none. */
  let flagBefore: Awaited<ReturnType<typeof prisma.featureFlag.findUnique>> | undefined;

  function organizationIn(state: State): string {
    const id = organizationIds[state];
    if (!id) throw new Error(`no organization was seeded that is ${state}`);
    return id;
  }
  const connectionIn = (state: State) => `sso-${organizationIn(state)}`;

  /** An Enterprise organization with a directory connection a token can be made for. */
  async function seedEnterprise(state: State) {
    const { organization } = await seedOrganization({
      prisma,
      label: state === "opened" ? "right-opened" : "right-never-opened",
    });
    const organizationId = organization.id;
    organizationIds[state] = organizationId;
    await prisma.organization.update({
      where: { id: organizationId },
      data: { license: signedEnterpriseLicense({ privateKey: keys.privateKey }) },
    });
    const now = new Date();
    await prisma.systemMigrationTenantState.create({
      data: {
        migrationName: AUTHZ_ENGINE_MIGRATION_NAME,
        tenantId: organizationId,
        status: "finalized",
        occurredAt: now,
      },
    });
    await prisma.ssoConnection.create({
      data: {
        id: connectionIn(state),
        organizationId,
        type: "oidc",
        state: "ACTIVE",
        claimedDomains: [],
        approvedDomains: [],
        verifiedDomains: [],
        lapsedDomains: [],
        idpMetadata: {},
        source: "test",
        occurredAt: now,
        lastEventId: `event-${organizationId}`,
        acceptedAt: now,
        projectionVersion: "1",
        createdAt: now,
        updatedAt: now,
      },
    });
  }

  async function seatAdam(organizationId: string) {
    await prisma.organizationUser.create({
      data: { userId: adam.userId, organizationId, role: "ADMIN" },
    });
    await prisma.grant.create({
      data: {
        id: `grant-adam-${organizationId}`,
        organizationId,
        principalType: "USER",
        principalId: adam.userId,
        roleKey: "admin",
        source: "grants-service",
        scopeType: "ORGANIZATION",
        scopeId: organizationId,
        occurredAt: new Date(),
      },
    });
  }

  const asAdam = (path: string, input: unknown) =>
    callTrpc({ api, path, kind: "mutation", input, session: adam });

  /** What one of Adam's requests answered, or the refusal in full. */
  async function answered<T>(path: string, input: unknown, schema: z.ZodType<T>): Promise<T> {
    const answer = await asAdam(path, input);
    expect(answer.status, answer.body).toBe(200);
    return schema.parse(answer.data);
  }

  const keyWithEverything = (state: State, keyType: "personal" | "service", name: string) =>
    answered(
      "apiKey.create",
      {
        organizationId: organizationIn(state),
        name,
        keyType,
        permissionMode: "all",
        bindings: [{ role: "ADMIN", scopeType: "ORGANIZATION", scopeId: organizationIn(state) }],
      },
      mintedKeySchema,
    );

  const isOpen = async (state: State) => {
    const answer = await callTrpc({
      api,
      path: "authz.arePersonalProjectsOpen",
      kind: "query",
      input: { organizationId: organizationIn(state) },
      session: adam,
    });
    return answer.data;
  };

  /** The flag's row is one for the whole database, so it is left as it was found. */
  async function putFlagBack() {
    if (flagBefore === undefined) return;
    const where = { key: OVERSEER_FLAG };
    if (flagBefore === null) {
      await prisma.featureFlag.deleteMany({ where });
      return;
    }
    const { enabled, rules } = flagBefore;
    await prisma.featureFlag.update({
      where,
      data: { enabled, rules: rules === null ? Prisma.DbNull : (rules as Prisma.InputJsonValue) },
    });
  }

  beforeAll(async () => {
    for (const state of STATES) await seedEnterprise(state);
    flagBefore = await prisma.featureFlag.findUnique({ where: { key: OVERSEER_FLAG } });
    const opened = {
      enabled: false,
      rules: [{ match: { organizationId: organizationIn("opened") }, enabled: true }],
    };
    await prisma.featureFlag.upsert({
      where: { key: OVERSEER_FLAG },
      create: { key: OVERSEER_FLAG, ...opened },
      update: opened,
    });
    api = await bootLiveApi({
      withWorker: true,
      environment: { LANGWATCH_LICENSE_PUBLIC_KEY: keys.publicKey },
    });
    adam = await signUpSession({ api, label: "adam" });
    userIds.push(adam.userId);
    for (const state of STATES) await seatAdam(organizationIn(state));
  }, 300_000);

  async function removeSeededRows() {
    const seeded = Object.values(organizationIds);
    if (seeded.length > 0) {
      const where = { organizationId: { in: seeded } };
      await prisma.auditLog.deleteMany({ where });
      await prisma.scimToken.deleteMany({ where });
      await prisma.ssoConnection.deleteMany({ where });
      await prisma.roleBinding.deleteMany({ where });
      await prisma.apiKey.deleteMany({ where });
      await prisma.customRole.deleteMany({ where });
      await prisma.role.deleteMany({ where });
      for (const tenantId of seeded) {
        await prisma.systemMigrationTenantState.deleteMany({ where: { tenantId } });
      }
    }
    await removeSignedUpRows({ prisma, userIds, organizationIds: seeded });
  }

  afterAll(async () => {
    try {
      await api?.close();
    } finally {
      await putFlagBack();
      await removeSeededRows();
    }
  });

  describe.each(STATES)("when the organisation is %s", (state) => {
    /** @scenario PP28h An admin without the right still makes a directory token and an "all" key */
    it("gives him a directory token and a key with every permission", async () => {
      expect(await isOpen(state)).toEqual({ isOpen: state === "opened" });

      const directoryToken = await answered(
        "scimToken.generate",
        { organizationId: organizationIn(state), connectionId: connectionIn(state) },
        z.object({ token: z.string() }),
      );
      const key = await keyWithEverything(state, "personal", "Everything");

      expect(directoryToken.token).not.toBe("");
      expect(key.token).toMatch(/^sk-lw-/);
    });
  });

  describe("when an organisation key with no user takes the right from Vera over REST", () => {
    /** @scenario PP30 Giving and taking the right each leave a row */
    it("writes a row naming the key, whose right it was and the role", async () => {
      const organizationId = organizationIn("opened");
      const vera = await prisma.user.create({
        data: { name: "Vera", email: `vera-${ns}@example.com` },
      });
      userIds.push(vera.id);
      await prisma.organizationUser.create({
        data: { userId: vera.id, organizationId, role: "MEMBER" },
      });
      const key = await keyWithEverything("opened", "service", "Directory cleanup");
      const stored = await prisma.apiKey.findFirst({
        where: { id: key.apiKey.id, organizationId },
      });
      const role = await answered(
        "role.create",
        { organizationId, name: "Overseer", permissions: ["personalProjects:view"] },
        identifiedSchema,
      );
      const grant = await answered(
        "authz.createGrant",
        {
          organizationId,
          grant: {
            principal: { type: "user", id: vera.id },
            roleId: role.id,
            scope: { type: "organization", id: organizationId },
          },
        },
        identifiedSchema,
      );

      const revoked = await api.fetch(`/api/grants/${grant.id}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${key.token}` },
      });

      expect(revoked.status, await revoked.text()).toBe(200);
      expect(stored?.userId).toBeNull();
      const row = await vi.waitFor(
        () =>
          prisma.auditLog.findFirstOrThrow({
            where: { organizationId, action: "personal_project.right_taken" },
          }),
        { timeout: 30_000, interval: 200 },
      );
      expect(row).toMatchObject({
        userId: `apikey:${key.apiKey.id}`,
        targetKind: "user",
        targetId: vera.id,
        metadata: {
          by: "API key",
          apiKeyId: key.apiKey.id,
          apiKeyName: "Directory cleanup",
          grantId: grant.id,
          roleId: role.id,
          roleName: "Overseer",
        },
      });
    });
  });
});

const HERON = "the heron lands at noon";
const PRIVATE = '"denialReason":"personal-project-private"';
const DAY_MS = 24 * 60 * 60 * 1000;
const LWQL = langWatchQLEnvironment({ suite: "personal_projects" });

type Answer = Readonly<{ status: number; body: string }>;
type World = Awaited<ReturnType<typeof seedAcmeAndBirch>>;

describe.skipIf(!liveStoresConfigured)("given Acme and Birch, with a personal project each", () => {
  const signing = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  const traces = { olives: "", mias: "", shop: "", beas: "" };
  let api: LiveApi;
  let world: World;
  let sessions: Record<Person, LiveSession>;
  let olivesFile: string;
  let storage: string | undefined;
  let putFlagBack: (() => Promise<void>) | undefined;

  const window = () => ({ startDate: Date.now() - DAY_MS, endDate: Date.now() + DAY_MS });

  async function sent(request: Promise<Response>): Promise<Answer> {
    const response = await request;
    return { status: response.status, body: await response.text() };
  }

  /** What a person's app asks of a project, each with the session's own cookie. */
  const inApp = {
    query: (person: Person, procedure: string, input: unknown): Promise<Answer> =>
      callTrpc({ api, path: procedure, kind: "query", input, session: sessions[person] }),
    list: (person: Person, projectId: string, query?: string) =>
      inApp.query(person, "traces.list", {
        projectId,
        timeRange: { from: window().startDate, to: window().endDate },
        sort: { columnId: "time", direction: "desc" },
        ...(query ? { query } : {}),
      }),
    trace: (person: Person, projectId: string, traceId: string) =>
      inApp.query(person, "traces.getById", { projectId, traceId }),
    export: (person: Person, projectId: string) =>
      sent(
        api.fetch("/api/export/traces/download", {
          method: "POST",
          headers: { ...sessions[person].headers, "content-type": "application/json" },
          body: JSON.stringify({
            projectId,
            mode: "full",
            format: "json",
            filters: {},
            ...window(),
          }),
        }),
      ),
    file: (person: Person, projectId: string, storedObjectId: string) =>
      inApp.query(person, "storedObjects.getReadUrl", { projectId, storedObjectId }),
    langWatchQL: (person: Person, projectId: string): Promise<Answer> =>
      callTrpc({
        api,
        path: "analytics.lwql.query",
        kind: "mutation",
        input: { projectId, sql: "SELECT TraceId FROM traces LIMIT 100" },
        session: sessions[person],
      }),
  };

  const change = (person: Person, procedure: string, input: unknown) =>
    callTrpc({ api, path: procedure, kind: "mutation", input, session: sessions[person] });

  /** What one of Adam's changes answered, or the refusal in full. */
  async function adamChanges<T>(path: string, input: unknown, schema: z.ZodType<T>): Promise<T> {
    const answer = await change("adam", path, input);
    expect(answer.status, answer.body).toBe(200);
    return schema.parse(answer.data);
  }

  /** The same reads by a key, over REST. */
  const byKey = {
    ask: (key: LiveKey, route: string, projectId?: string, body?: unknown) =>
      sent(
        api.fetch(route, {
          method: body === undefined ? "GET" : "POST",
          headers: {
            Authorization: `Bearer ${key.token}`,
            ...(projectId ? { "X-Project-Id": projectId } : {}),
            ...(body === undefined ? {} : { "content-type": "application/json" }),
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        }),
      ),
    list: (key: LiveKey, projectId: string) =>
      byKey.ask(key, "/api/traces/search", projectId, window()),
    trace: (key: LiveKey, projectId: string, traceId: string) =>
      byKey.ask(key, `/api/traces/${traceId}`, projectId),
    file: (key: LiveKey, projectId: string, storedObjectId: string) =>
      byKey.ask(key, `/api/files/${projectId}/${storedObjectId}`, projectId),
    langWatchQL: (key: LiveKey, projects: string[] | "all") =>
      byKey.ask(key, "/api/v1/query", undefined, {
        sql: "SELECT TraceId FROM traces LIMIT 100",
        projects,
      }),
  };

  /** Sends one trace with the organization's own key, as a collector does. */
  async function sendTrace({
    projectId,
    text,
    userId = "customer",
    key = world.keys.service,
  }: {
    projectId: string;
    text: string;
    userId?: string;
    key?: LiveKey;
  }): Promise<string> {
    const traceId = generate("trace").toString();
    const startedAt = Date.now() - 60_000;
    const answer = await byKey.ask(key, "/api/collector", projectId, {
      trace_id: traceId,
      metadata: { user_id: userId },
      spans: [
        {
          type: "span",
          span_id: `span-${traceId}`,
          name: "answer",
          input: { type: "text", value: text },
          output: { type: "text", value: "Noted." },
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

  /** Puts a file holding the heron's words in Olive's project with her own key. */
  async function uploadOlivesFile(): Promise<string> {
    const { olives } = world.keys;
    const projectId = world.projects.olives.id;
    const created = await byKey.ask(olives, "/api/stored-objects/uploads", projectId, {
      projectId,
      purpose: DATASET_ATTACHMENT_PURPOSE,
      filename: "heron.txt",
      mediaType: "text/plain",
      byteLength: Buffer.byteLength(HERON),
    });
    expect(created.status, created.body).toBeLessThan(300);
    const upload = z
      .object({
        objectId: z.string(),
        uploadUrl: z.string(),
        headers: z.record(z.string(), z.string()).optional(),
      })
      .parse(JSON.parse(created.body));
    const put = await sent(
      fetch(upload.uploadUrl, { method: "PUT", headers: upload.headers ?? {}, body: HERON }),
    );
    expect(put.status, put.body).toBeLessThan(300);
    const confirmed = await byKey.ask(
      olives,
      `/api/stored-objects/uploads/${upload.objectId}/confirmation`,
      projectId,
      { projectId },
    );
    expect(confirmed.status, confirmed.body).toBeLessThan(300);
    return upload.objectId;
  }

  const adamReadsOlives = () => inApp.trace("adam", world.projects.olives.id, traces.olives);

  /** The operators turn Acme's switch, and the api answers by it within the 15 seconds it has. */
  async function turnAcme(state: "open" | "closed") {
    await openOverseerAccessFor({
      prisma,
      organizationIds: state === "open" ? [world.acmeId] : [],
    });
    await vi.waitFor(
      async () => expect((await adamReadsOlives()).status).toBe(state === "open" ? 200 : 403),
      { timeout: 15_000, interval: 500 },
    );
  }

  /** A key is told what it lacks, and never that the project is somebody's own. */
  function expectKeyRefused({ status, body }: Answer) {
    expect(status, body).toBe(403);
    expect(JSON.parse(body)).toMatchObject({ code: "api_key_permission_denied" });
    expect(body).not.toContain("denialReason");
    expect(body).not.toContain("personal-project-private");
  }

  const looksIn = async (organizationId: string) =>
    (
      await prisma.auditLog.findMany({
        where: { organizationId, action: "personal_project.view" },
        select: { userId: true, metadata: true },
      })
    ).map(({ userId, metadata }) => {
      const { because, apiKeyId } = z
        .looseObject({ because: z.string(), apiKeyId: z.string().optional() })
        .parse(metadata);
      return { userId, because, apiKeyId };
    });

  beforeAll(async () => {
    putFlagBack = await rememberOverseerFlag({ prisma });
    await openOverseerAccessFor({ prisma, organizationIds: [] });
    storage = await mkdtemp(path.join(tmpdir(), "personal-projects-doors-"));
    await provisionLangWatchQL({ environment: LWQL });
    api = await bootLiveApi({
      withWorker: true,
      environment: {
        ...LWQL,
        LANGWATCH_LICENSE_PUBLIC_KEY: signing.publicKey,
        LANGWATCH_LOCAL_STORAGE_PATH: storage,
      },
    });
    const signedUp: Partial<Record<Person, LiveSession>> = {};
    for (const person of PEOPLE) signedUp[person] = await signUpSession({ api, label: person });
    sessions = signedUp as Record<Person, LiveSession>;
    world = await seedAcmeAndBirch({
      prisma,
      sessions,
      license: signedEnterpriseLicense({ privateKey: signing.privateKey }),
    });
    const { olives, mias, shop, beas } = world.projects;
    traces.olives = await sendTrace({ projectId: olives.id, text: HERON });
    traces.mias = await sendTrace({ projectId: mias.id, text: "Mia's own notes" });
    traces.shop = await sendTrace({ projectId: shop.id, text: "Where is my order?" });
    traces.beas = await sendTrace({
      projectId: beas.id,
      text: "Bea's own notes",
      key: world.keys.birchService,
    });
    olivesFile = await uploadOlivesFile();
    // LangWatchQL reads its own tables, which follow the stores a moment later.
    await vi.waitFor(
      async () => {
        const own = await byKey.langWatchQL(world.keys.olives, [olives.id]);
        const shared = await byKey.langWatchQL(world.keys.adams, [shop.id]);
        expect(own.body).toContain(traces.olives);
        expect(shared.body).toContain(traces.shop);
      },
      { timeout: 120_000, interval: 2_000 },
    );
  }, 600_000);

  afterAll(async () => {
    try {
      await api?.close();
    } finally {
      await putFlagBack?.();
      await world?.remove();
      if (storage) await rm(storage, { recursive: true, force: true });
    }
  }, 120_000);

  describe("when Acme is closed", () => {
    beforeAll(() => turnAcme("closed"), 30_000);

    /** @scenario "PP03 The owner reads everything, in the app and with her own key" */
    it("answers the owner, in the app and by her own key", async () => {
      const { id } = world.projects.olives;
      const answers = {
        list: await inApp.list("olive", id),
        trace: await inApp.trace("olive", id, traces.olives),
        search: await inApp.list("olive", id, "heron"),
        export: await inApp.export("olive", id),
        file: await inApp.file("olive", id, olivesFile),
        langWatchQL: await inApp.langWatchQL("olive", id),
        listByKey: await byKey.list(world.keys.olives, id),
        traceByKey: await byKey.trace(world.keys.olives, id, traces.olives),
        fileByKey: await byKey.file(world.keys.olives, id, olivesFile),
        langWatchQLByKey: await byKey.langWatchQL(world.keys.olives, [id]),
      };

      for (const [read, { status, body }] of Object.entries(answers)) {
        expect(status, `${read}: ${body}`).toBe(200);
      }
      for (const { body } of [
        answers.list,
        answers.search,
        answers.langWatchQL,
        answers.listByKey,
        answers.langWatchQLByKey,
      ]) {
        expect(body).toContain(traces.olives);
      }
      for (const { body } of [
        answers.trace,
        answers.export,
        answers.traceByKey,
        answers.fileByKey,
      ]) {
        expect(body).toContain(HERON);
      }
    });

    /** @scenario "PP01 Nobody but the owner sees inside a closed personal project" */
    it.each(["adam", "gwen", "dina", "mia", "vera", "ada"] as const)(
      "refuses %s the trace list, the trace, a search and an export",
      async (person) => {
        const { id } = world.projects.olives;
        const answers = {
          list: await inApp.list(person, id),
          trace: await inApp.trace(person, id, traces.olives),
          search: await inApp.list(person, id, "heron"),
          export: await inApp.export(person, id),
        };

        for (const [read, { status, body }] of Object.entries(answers)) {
          expect(status, `${read}: ${body}`).toBe(403);
          expect(body.includes(PRIVATE), `${read}: ${body}`).toBe(person !== "vera");
          expect(body).not.toContain(HERON);
        }
      },
    );

    /** @scenario "PP02 A key that is not the owner's own is refused" */
    it.each(["adams", "service", "forOlive", "forAda"] as const)(
      "refuses the key %s the trace, the file and a query naming the project",
      async (name) => {
        const key = world.keys[name];
        const { id } = world.projects.olives;
        const refusalOf = ({ status, body }: Answer) => {
          const { code, message, meta } = z
            .looseObject({ code: z.string(), message: z.string(), meta: z.unknown() })
            .parse(JSON.parse(body));
          return { status, code, message, meta };
        };

        const trace = await byKey.trace(key, id, traces.olives);
        const file = await byKey.file(key, id, olivesFile);
        const named = await byKey.langWatchQL(key, [id]);
        const missing = await byKey.langWatchQL(key, ["no-such-project"]);
        const all = await byKey.langWatchQL(key, "all");

        expect(trace.status, trace.body).toBe(403);
        expect(file.status, file.body).toBe(403);
        expect(refusalOf(named)).toEqual(refusalOf(missing));
        expect(refusalOf(named)).toMatchObject({ status: 404, code: "project_not_found" });
        expect(all.body).not.toContain(traces.olives);
        for (const { body } of [trace, file, named, all]) expect(body).not.toContain(HERON);
      },
    );

    /** @scenario "PP02 A key that is not the owner's own is refused" */
    it('still runs the "all" of an admin\'s key over the shared project', async () => {
      const all = await byKey.langWatchQL(world.keys.adams, "all");

      expect(all.status, all.body).toBe(200);
      expect(all.body).toContain(traces.shop);
    });

    it("lists another member's personal project to no person's key", async () => {
      const listed = async (key: LiveKey) =>
        z
          .object({ data: z.array(identifiedSchema) })
          .parse(JSON.parse((await byKey.ask(key, "/api/projects?limit=100")).body))
          .data.map(({ id }) => id);

      expect(await listed(world.keys.adams)).not.toContain(world.projects.olives.id);
      expect(await listed(world.keys.olives)).toContain(world.projects.olives.id);
    });

    /** @scenario "PP24b Someone refused in a closed organisation is told the project is private" */
    it.each(["mia", "adam"] as const)(
      "tells the page %s opens at Olive's address that the project is private",
      async (person) => {
        const told = await inApp.query(person, "project.personalPrivacy", {
          organizationId: world.acmeId,
          projectSlug: world.projects.olives.slug,
        });

        expect(told.status, told.body).toBe(200);
        expect(told.body).toContain('"isClosed":true');
      },
    );

    /** @scenario "PP04b Traces are still sent into a closed personal project" */
    it("stores a trace an organisation key sends into Olive's project", async () => {
      const projectId = world.projects.olives.id;

      const traceId = await sendTrace({ projectId, text: "one more", key: world.keys.service });

      expect(await storedSpans({ projectId, traceId })).toBe(1);
      const read = await inApp.trace("olive", projectId, traceId);
      expect(read.status, read.body).toBe(200);
    });

    /** @scenario "PP04c An erasure request still reaches a closed personal project" */
    it("counts and erases a user's traces for Adam, and shows him none of them", async () => {
      const projectId = world.projects.olives.id;
      const userId = `cust_${generate("test").toString().slice(-8)}`;
      const traceId = await sendTrace({ projectId, text: HERON, userId });
      const person = { organizationId: world.acmeId, userId };
      const found = await inApp.query("adam", "traceRemoval.listTracesByUser", person);
      const filed = await callTrpc({
        api,
        path: "traceRemoval.requestUserErasure",
        kind: "mutation",
        input: person,
        session: sessions.adam,
      });
      expect(filed.status, filed.body).toBe(200);
      const { requestId, traceCount } = z
        .looseObject({ requestId: z.string(), traceCount: z.number() })
        .parse(filed.data);
      const request = await vi.waitFor(
        async () => {
          const answer = await inApp.query("adam", "traceRemoval.getErasureRequest", {
            organizationId: world.acmeId,
            requestId,
          });
          expect(answer.body).toContain('"status":"done"');
          return answer;
        },
        { timeout: 240_000, interval: 1_000 },
      );

      expect(traceCount).toBe(1);
      expect(await storedSpans({ projectId, traceId })).toBe(0);
      for (const { body } of [found, filed, request]) expect(body).not.toContain(HERON);
    }, 360_000);
  });

  describe.each(["open", "closed"] as const)("when Acme is %s and members read", (state) => {
    beforeAll(() => turnAcme(state), 30_000);

    /** @scenario "PP23 A member with a wide role is refused, closed or open" */
    it("refuses Mia and her own key the list, the trace, the file and LangWatchQL", async () => {
      const { id } = world.projects.olives;
      const { mias } = world.keys;
      const inTheApp = [
        await inApp.list("mia", id),
        await inApp.trace("mia", id, traces.olives),
        await inApp.file("mia", id, olivesFile),
        await inApp.langWatchQL("mia", id),
      ];
      const overRest = [
        await byKey.list(mias, id),
        await byKey.trace(mias, id, traces.olives),
        await byKey.file(mias, id, olivesFile),
      ];
      const named = await byKey.langWatchQL(mias, [id]);

      expect(inTheApp.map(({ status }) => status)).toEqual([403, 403, 403, 403]);
      expect(overRest.map(({ status }) => status)).toEqual([403, 403, 403]);
      expect(named.status, named.body).toBe(404);
      for (const { body } of [...inTheApp, ...overRest, named]) expect(body).not.toContain(HERON);
    });

    /** @scenario "PP24 Everything else a member reads stays the same" */
    it("answers Mia and her key in Shop and her own project, and Adam in Shop", async () => {
      const { shop, mias } = world.projects;
      const answers = [
        await inApp.trace("mia", shop.id, traces.shop),
        await inApp.trace("mia", mias.id, traces.mias),
        await byKey.trace(world.keys.mias, shop.id, traces.shop),
        await byKey.trace(world.keys.mias, mias.id, traces.mias),
        await inApp.trace("adam", shop.id, traces.shop),
      ];

      for (const { status, body } of answers) expect(status, body).toBe(200);
    });
  });

  describe("when Acme is open and Birch is closed", () => {
    beforeAll(() => turnAcme("open"), 30_000);

    /** @scenario "PP17b Overseer access in one organisation leaves the others closed" */
    it("lets Acme's admins and an admin's own key in, with a row each", async () => {
      const { adams } = world.keys;
      const { id } = world.projects.olives;
      const answers = [
        await adamReadsOlives(),
        await inApp.trace("gwen", id, traces.olives),
        await byKey.trace(adams, id, traces.olives),
      ];

      for (const { status, body } of answers) expect(status, body).toBe(200);
      const looks = await looksIn(world.acmeId);
      const adam = world.idOf("adam");
      for (const look of [
        { userId: adam, because: "admin", apiKeyId: undefined },
        { userId: world.idOf("gwen"), because: "admin", apiKeyId: undefined },
        { userId: adam, because: "admin", apiKeyId: adams.id },
      ]) {
        expect(looks).toContainEqual(look);
      }
    });

    /** @scenario "PP17b Overseer access in one organisation leaves the others closed" */
    it("refuses Mia and a key with no user there, and writes no row for them", async () => {
      const { service } = world.keys;
      const { id } = world.projects.olives;
      const mia = await inApp.trace("mia", id, traces.olives);
      const key = await byKey.trace(service, id, traces.olives);

      expect(mia.status, mia.body).toBe(403);
      expect(mia.body).toContain(PRIVATE);
      expectKeyRefused(key);
      const lookers = (await looksIn(world.acmeId)).map(({ userId }) => userId);
      expect(lookers).not.toContain(world.idOf("mia"));
      expect(lookers).not.toContain(`apikey:${service.id}`);
    });

    /** @scenario "PP17b Overseer access in one organisation leaves the others closed" */
    it("shows Birch's admin the private page, refuses its keys, and writes no row", async () => {
      const { brunos, birchService } = world.keys;
      const { id, slug } = world.projects.beas;
      const admin = await inApp.trace("bruno", id, traces.beas);
      const page = await inApp.query("bruno", "project.personalPrivacy", {
        organizationId: world.birchId,
        projectSlug: slug,
      });

      expect(admin.status, admin.body).toBe(403);
      expect(admin.body).toContain(PRIVATE);
      expect(page.status, page.body).toBe(200);
      expect(page.body).toContain('"isClosed":true');
      for (const key of [brunos, birchService]) {
        expectKeyRefused(await byKey.trace(key, id, traces.beas));
      }
      expect(await looksIn(world.birchId)).toEqual([]);
    });

    describe("and Olive saved a dashboard in her project", () => {
      let dashboardId: string;

      beforeAll(async () => {
        const saved = await change("olive", "dashboards.create", {
          projectId: world.projects.olives.id,
          name: "Herons",
        });
        expect(saved.status, saved.body).toBe(200);
        dashboardId = dashboardSchema.parse(saved.data).id;
      });

      /** @scenario "PP14e With overseer access on, an overseer reads what is inside and changes nothing" */
      it.each(["adam", "vera"] as const)(
        "answers %s the list, the trace, the dashboard and LangWatchQL",
        async (person) => {
          const projectId = world.projects.olives.id;
          const answers = {
            list: await inApp.list(person, projectId),
            trace: await inApp.trace(person, projectId, traces.olives),
            dashboard: await inApp.query(person, "dashboards.getById", { projectId, dashboardId }),
            langWatchQL: await inApp.langWatchQL(person, projectId),
          };

          for (const [read, { status, body }] of Object.entries(answers)) {
            expect(status, `${read}: ${body}`).toBe(200);
          }
          expect(answers.list.body).toContain(traces.olives);
          expect(answers.trace.body).toContain(traces.olives);
          expect(answers.dashboard.body).toContain("Herons");
          expect(answers.langWatchQL.body).toContain(traces.olives);
        },
      );

      /** @scenario "PP14e With overseer access on, an overseer reads what is inside and changes nothing" */
      it.each(["adam", "vera"] as const)(
        "refuses %s to create, rename or delete one, and leaves hers as it was",
        async (person) => {
          const projectId = world.projects.olives.id;
          const refused = [
            await change(person, "dashboards.create", { projectId, name: "Not hers" }),
            await change(person, "dashboards.rename", { projectId, dashboardId, name: "Renamed" }),
            await change(person, "dashboards.delete", { projectId, dashboardId }),
          ];

          for (const { status, body } of refused) expect(status, body).toBe(403);
          const kept = await prisma.dashboard.findMany({
            where: { projectId },
            select: { id: true, name: true },
          });
          expect(kept).toEqual([{ id: dashboardId, name: "Herons" }]);
        },
      );
    });

    /** @scenario "PP25b Gaining or losing the way in takes effect within 30 seconds" */
    it.each([
      ["organization:manage", "Stand-in manager"],
      ["personalProjects:view", "Stand-in overseer"],
    ] as const)(
      "lets Mia look within 30 seconds of being given %s, and no longer once it is taken",
      async (permission, name) => {
        const { acmeId: organizationId } = world;
        const projectId = world.projects.olives.id;
        const answersMia = (status: number) =>
          vi.waitFor(
            async () => {
              const answer = await inApp.trace("mia", projectId, traces.olives);
              expect(answer.status, answer.body).toBe(status);
            },
            { timeout: 30_000, interval: 500 },
          );
        expect((await inApp.trace("mia", projectId, traces.olives)).status).toBe(403);

        const role = await adamChanges(
          "role.create",
          { organizationId, name, permissions: [permission] },
          identifiedSchema,
        );
        const given = await adamChanges(
          "authz.createGrant",
          {
            organizationId,
            grant: {
              principal: { type: "user", id: world.idOf("mia") },
              roleId: role.id,
              scope: { type: "organization", id: organizationId },
            },
          },
          identifiedSchema,
        );
        await answersMia(200);
        const changed = await change("mia", "dashboards.create", { projectId, name: "Not hers" });
        expect(changed.status, changed.body).toBe(403);

        await adamChanges("authz.revokeGrant", { organizationId, grantId: given.id }, z.unknown());
        await answersMia(403);
      },
      120_000,
    );

    /** @scenario "PP17b Overseer access in one organisation leaves the others closed" */
    /** @scenario "PP17 The switch takes effect in seconds" */
    it("refuses Vera and Adam within 15 seconds of closing, and lets both back in", async () => {
      const { id } = world.projects.olives;
      const answersBoth = (status: number) =>
        vi.waitFor(
          async () => {
            const both = [await adamReadsOlives(), await inApp.trace("vera", id, traces.olives)];
            expect(both.map((answer) => answer.status)).toEqual([status, status]);
          },
          { timeout: 15_000, interval: 500 },
        );
      await answersBoth(200);

      await openOverseerAccessFor({ prisma, organizationIds: [] });
      await answersBoth(403);
      expect((await inApp.trace("olive", id, traces.olives)).status).toBe(200);

      await openOverseerAccessFor({ prisma, organizationIds: [world.acmeId] });
      await answersBoth(200);
    });
  });

  // Last: it takes Olive out of the organization.
  describe("when Adam runs Olive's closed project from outside", () => {
    beforeAll(() => turnAcme("closed"), 30_000);

    /** @scenario "PP04 An admin still runs a closed personal project from outside" */
    it("changes how long it keeps data", async () => {
      const { id } = world.projects.olives;
      const changed = await callTrpc({
        api,
        path: "dataRetention.setForScope",
        kind: "mutation",
        input: {
          projectId: id,
          scope: { scopeType: "PROJECT", scopeId: id },
          category: "traces",
          retentionDays: 63,
        },
        session: sessions.adam,
      });

      expect(changed.status, changed.body).toBe(200);
      expect(changed.data).toMatchObject({ scopeId: id, retentionDays: 63 });
    });

    /** @scenario "PP04 An admin still runs a closed personal project from outside" */
    it("filters the audit log by it", async () => {
      const { olives, shop } = world.projects;
      const row = { organizationId: world.acmeId, userId: world.idOf("olive") };
      await prisma.auditLog.createMany({
        data: [olives, shop].map(({ id }) => ({ ...row, projectId: id, action: "test.saved" })),
      });

      const answer = await inApp.query("adam", "organization.getAuditLogs", {
        organizationId: world.acmeId,
        projectId: olives.id,
        action: "test.saved",
      });

      expect(answer.status, answer.body).toBe(200);
      expect(answer.body).toContain(olives.id);
      expect(answer.body).not.toContain(shop.id);
    });

    /** @scenario "PP04 An admin still runs a closed personal project from outside" */
    it("removes Olive from the organisation", async () => {
      const member = { organizationId: world.acmeId, userId: world.idOf("olive") };
      const removed = await callTrpc({
        api,
        path: "organization.deleteMember",
        kind: "mutation",
        input: member,
        session: sessions.adam,
      });

      expect(removed.status, removed.body).toBe(200);
      expect(await prisma.organizationUser.findFirst({ where: member })).toBeNull();
    });
  });
});
