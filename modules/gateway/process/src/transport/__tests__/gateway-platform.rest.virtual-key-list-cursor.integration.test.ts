/**
 * The virtual-key list's page cursor over the real application on its memory twins.
 * @vitest-environment node
 * @see specs/ai-gateway/public-rest-api.feature
 */
import { randomBytes } from "node:crypto";

import {
  bindMiddlewareContext,
  canonicalErrorResponse,
  createRestRuntime,
  type IdempotentRunner,
} from "@langwatch/api/rest";
import type { AuthzApi } from "@langwatch/authz-contract";
import type { ClickHouseQueryClient } from "@langwatch/clickhouse-client";
import type { GatewayApi } from "@langwatch/gateway-contract";
import { ResourceScope } from "@langwatch/process";
import { aesEncryption, type ProcessEncryption, type RateLimiter } from "@langwatch/process-stores";
import type { ProjectApi } from "@langwatch/project-contract";
import { ScopedSecrets } from "@langwatch/secrets";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { prismaDouble } from "@langwatch/test-harness/client-doubles/prisma";
import { memoryRedisDouble } from "@langwatch/test-harness/client-doubles/redis";
import { restTestAuthorization } from "@langwatch/test-harness/trpc-members";
import { Temporal } from "@langwatch/time";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { memoryVirtualKeySeed } from "../../__tests__/support/gateway-memory-seeds.fixture.ts";
import { GatewayModule } from "../../app/gateway.app.ts";
import { MemoryGatewayChannels } from "../../channels/memory/memory.gateway.channels.ts";
import type { GatewayCipher } from "../../repositories/gateway.repositories.ts";
import { LiveGatewayRepositories } from "../../repositories/live/live.gateway.repositories.ts";
import { MemoryGatewayRepositories } from "../../repositories/memory/memory.gateway.repositories.ts";
import { MemoryGatewayStore } from "../../repositories/memory/memory.gateway.store.ts";
import {
  decodeSealedCursor,
  encodeSealedCursor,
} from "../../rules/gateway-wire-pagination.rules.ts";
import {
  gatewayKeyCaller,
  gatewayPlatformRest,
  gatewayRestCredential,
  gatewayVirtualKeyCaller,
} from "../gateway-platform.rest.ts";

const ORGANIZATION_ID = "org_1";
const PROJECT_ID = "project_1";
const OTHER_PROJECT_ID = "project_2";
/** Seeded oldest first; the list serves them newest first. */
const KEYS = [
  { id: "vk_a_older", projectId: PROJECT_ID, createdAtMs: 1_760_000_111_111 },
  { id: "vk_b_other", projectId: OTHER_PROJECT_ID, createdAtMs: 1_760_000_222_222 },
  { id: "vk_c_newer", projectId: PROJECT_ID, createdAtMs: 1_760_000_333_333 },
] as const;
/** The row a two-row first page ends on, so the first cursor resumes from it. */
const PAGE_BOUNDARY_KEY = KEYS[1];

const secrets = new ScopedSecrets(async (handle, build) =>
  build(handle.id === "LW_VIRTUAL_KEY_PEPPER" ? "test-virtual-key-pepper" : undefined),
);

const wire = z.looseObject({
  code: z.string().optional(),
  data: z.array(z.object({ id: z.string() })).optional(),
  next_cursor: z.string().nullable().optional(),
});

const passthroughIdempotency: IdempotentRunner = async ({ handler }) => {
  const response = await handler();
  return { isReplayed: false, status: response.status, response };
};

/** The cursor as sent and in each text encoding a reader might try. */
function readingsOf(cursor: string): string[] {
  const texts = [cursor, ...cursor.split(".")].flatMap((part) => [
    part,
    Buffer.from(part, "base64url").toString("latin1"),
  ]);
  const hexRuns = texts.flatMap((text) => text.split(/[^0-9a-f]+/i));
  return [...texts, ...hexRuns.map((run) => Buffer.from(run, "hex").toString("latin1"))];
}

/** The page's next cursor; a page without one fails the test here. */
function nextCursorOf(page: { body: z.infer<typeof wire> }): string {
  const cursor = page.body.next_cursor;
  if (!cursor) throw new Error("the page carries no next cursor");
  return cursor;
}

/** A keyset cursor in the plain form the list handed out before sealing. */
function unsealedCursor(key: { id: string; createdAtMs: number }): string {
  return Buffer.from(`${key.createdAtMs}\x00${key.id}`, "utf8").toString("base64url");
}

/** The cursor cipher the live tier builds over the process's cipher; nothing else is read. */
function liveCursorCipher({ encryption }: { encryption: ProcessEncryption }): GatewayCipher {
  return LiveGatewayRepositories.create({
    prisma: prismaDouble(),
    clickhouse: createApiFixture<ClickHouseQueryClient>({}),
    encryption,
    redis: memoryRedisDouble(),
    rateLimiter: createApiFixture<RateLimiter>({}, "not asked: no Playground run"),
    config: { foldCacheTtlSeconds: 300 },
  }).cursorCipher;
}

/** The caller acting in one project is doubled; the page, visibility and sealing are real. */
async function mountedKeyList({ cursorCipher }: { cursorCipher?: GatewayCipher } = {}) {
  const store = MemoryGatewayStore.create();
  const twins = new MemoryGatewayRepositories(store).repositories;
  const repositories = cursorCipher ? { ...twins, cursorCipher } : twins;
  for (const key of KEYS) {
    await repositories.virtualKeys.create({
      ...memoryVirtualKeySeed({ id: key.id, name: key.id, organizationId: ORGANIZATION_ID }),
      scopes: [{ scopeType: "PROJECT", scopeId: key.projectId }],
    });
    const row = store.virtualKeys.get(key.id);
    if (!row) throw new Error(`seeded key ${key.id} is missing`);
    store.virtualKeys.set(key.id, {
      ...row,
      createdAt: Temporal.Instant.fromEpochMilliseconds(key.createdAtMs),
    });
  }
  const real: GatewayApi = await GatewayModule.create({
    channels: MemoryGatewayChannels.create(),
    dependencies: {
      authz: createApiFixture<AuthzApi>({}),
      projects: createApiFixture<ProjectApi>({
        findIdentity: async () => null,
        listTraceDestinations: async () => [],
      }),
      evaluators: createApiFixture({}),
      evaluations: createApiFixture({}),
      monitors: createApiFixture({}),
      organizations: createApiFixture({}),
      featureFlags: createApiFixture({}),
      modelProviders: createApiFixture({}),
      traces: createApiFixture({}),
      oneTimeReveals: createApiFixture({}),
      apiKeys: createApiFixture({}),
      licensing: createApiFixture({}),
      instantEvalJudge: createApiFixture({}),
      dataPrivacy: createApiFixture({}),
      billing: createApiFixture({}),
    },
    repositories,
    config: {
      foldCacheTtlSeconds: 300,
      spendSettlementGraceMs: void 0,
      internalUrl: void 0,
      controlPlaneUrl: void 0,
      publicBaseUrl: "https://app.acme.example",
      baseUrl: void 0,
      publicUrl: void 0,
      isSaas: false,
      nodeEnvironment: void 0,
      allowLoopbackVoiceProviders: false,
      blockLocalHttpCalls: false,
      allowedProxyHosts: [],
      configSealingPublicKey: undefined,
      internalStrict: false,
      modelsOrgRpm: 0,
    },
    resources: new ResourceScope(),
    secrets,
  });
  const app = createApiFixture<GatewayApi>({
    getVirtualKeyCaller: async () => ({
      organizationId: ORGANIZATION_ID,
      actor: { kind: "legacyProjectKey" },
      actorUserId: `svc_${PROJECT_ID}`,
      projectId: PROJECT_ID,
      requestedBy: { apiKeyId: null, userId: null },
    }),
    getVirtualKeyPage: (input) => real.getVirtualKeyPage(input),
    visibleToVirtualKeyCaller: (input) => real.visibleToVirtualKeyCaller(input),
    toVirtualKeySnakeDtos: (input) => real.toVirtualKeySnakeDtos(input),
    sealPageCursor: (input) => real.sealPageCursor(input),
    openPageCursor: (input) => real.openPageCursor(input),
  });
  const door = ({ request }: { request: Request }) => {
    void request;
    return {
      actor: { type: "api_key" as const, id: "gateway-key" },
      scope: { tier: "organization" as const, id: ORGANIZATION_ID },
    };
  };
  const runtime = createRestRuntime({
    authorization: restTestAuthorization(),
    audit: { record: () => {} },
    identity: { authenticate: door, identify: door },
    doors: { api_key: { authenticate: door, identify: door } },
    idempotency: passthroughIdempotency,
  });
  const hono = runtime.mount(gatewayPlatformRest.router(), {
    app: () => app,
    onError: canonicalErrorResponse,
    middlewareContext: [
      bindMiddlewareContext(gatewayRestCredential, () => ({ kind: "legacyProjectKey" as const })),
      bindMiddlewareContext(gatewayKeyCaller, () => ({
        kind: "project" as const,
        projectId: PROJECT_ID,
      })),
      bindMiddlewareContext(gatewayVirtualKeyCaller, () => ({
        kind: "project" as const,
        projectId: PROJECT_ID,
      })),
    ],
  });
  const list = async ({ cursor }: { cursor?: string } = {}) => {
    const query = new URLSearchParams({ limit: "2", ...(cursor === undefined ? {} : { cursor }) });
    const response = await hono.request(`/api/gateway/v1/virtual-keys?${query.toString()}`, {
      method: "GET",
      headers: { Authorization: "Bearer sk-lw-test" },
    });
    return { status: response.status, body: wire.parse(await response.json()) };
  };
  return { list, gateway: real };
}

describe("the virtual-key list's page cursor", () => {
  describe("given a caller with keys in two projects", () => {
    /** @scenario A virtual key list's cursor is sealed and tied to its list */
    it("hands out an opaque cursor", async () => {
      const { list } = await mountedKeyList();

      const first = await list();

      expect(first.status).toBe(200);
      expect(first.body.data?.map((row) => row.id)).toEqual(["vk_c_newer"]);
      const cursor = nextCursorOf(first);
      const boundaryCreatedAt = Temporal.Instant.fromEpochMilliseconds(
        PAGE_BOUNDARY_KEY.createdAtMs,
      );
      const keysetValues = [
        PAGE_BOUNDARY_KEY.id,
        String(PAGE_BOUNDARY_KEY.createdAtMs),
        boundaryCreatedAt.toString(),
      ];
      for (const reading of readingsOf(cursor)) {
        for (const value of keysetValues) expect(reading).not.toContain(value);
      }
    });

    /** @scenario A virtual key list's cursor is sealed and tied to its list */
    it("returns the next page when that cursor is followed", async () => {
      const { list } = await mountedKeyList();
      const first = await list();

      const second = await list({ cursor: nextCursorOf(first) });

      expect(second.status).toBe(200);
      expect(second.body.data?.map((row) => row.id)).toEqual(["vk_a_older"]);
      expect(second.body.next_cursor).toBeNull();
    });

    /** @scenario A virtual key list's cursor is sealed and tied to its list */
    it("refuses that cursor altered by one character as an invalid cursor", async () => {
      const { list } = await mountedKeyList();
      const cursor = nextCursorOf(await list());
      const at = Math.floor(cursor.length / 2);
      const altered = cursor.slice(0, at) + (cursor[at] === "A" ? "B" : "A") + cursor.slice(at + 1);

      const answer = await list({ cursor: altered });

      expect([answer.status, answer.body.code]).toEqual([400, "invalid_cursor"]);
    });

    /** @scenario A virtual key list's cursor is sealed and tied to its list */
    it.each([
      ["at its end", (cursor: string) => `${cursor}!`],
      [
        "in its middle",
        (cursor: string) => {
          const at = Math.floor(cursor.length / 2);
          return `${cursor.slice(0, at)}!${cursor.slice(at)}`;
        },
      ],
    ])("refuses a cursor carrying a character outside base64url %s", async (_where, alter) => {
      const { list } = await mountedKeyList();
      const cursor = nextCursorOf(await list());

      const answer = await list({ cursor: alter(cursor) });

      expect([answer.status, answer.body.code]).toEqual([400, "invalid_cursor"]);
      expect(answer.body.data).toBeUndefined();
    });
  });

  describe("given a cursor sealed under the credentials cipher", () => {
    /** @scenario A virtual key list's cursor is sealed and tied to its list */
    it("refuses it as an invalid cursor", async () => {
      const credentials = aesEncryption(randomBytes(32));
      const cursorCipher = liveCursorCipher({ encryption: credentials });
      const { list } = await mountedKeyList({ cursorCipher });
      const issued = nextCursorOf(await list());
      const plaintext = cursorCipher.decrypt(decodeSealedCursor(issued));

      const answer = await list({ cursor: encodeSealedCursor(credentials.encrypt(plaintext)) });

      expect([answer.status, answer.body.code]).toEqual([400, "invalid_cursor"]);
    });
  });

  describe("given a cursor another list sealed", () => {
    /** @scenario A virtual key list's cursor is sealed and tied to its list */
    it("refuses it as an invalid cursor", async () => {
      const { list, gateway } = await mountedKeyList();
      const issued = nextCursorOf(await list());
      const cursor = gateway.openPageCursor({ list: "virtual-keys", cursor: issued });

      const answer = await list({ cursor: gateway.sealPageCursor({ list: "budgets", cursor }) });

      expect([answer.status, answer.body.code]).toEqual([400, "invalid_cursor"]);
    });
  });

  describe("given a plain keyset cursor a server before sealing handed out", () => {
    /** @scenario A virtual key list's plain cursor from before sealing still resumes its walk */
    it("resumes the walk with only the caller's keys and hands out a sealed cursor", async () => {
      const { list } = await mountedKeyList();

      const answer = await list({ cursor: unsealedCursor(KEYS[2]) });

      expect(answer.status).toBe(200);
      expect(answer.body.data?.map((row) => row.id)).toEqual(["vk_a_older"]);
      expect(nextCursorOf(answer)).toMatch(/^sealed\./);
    });

    /** @scenario A virtual key list's plain cursor from before sealing still resumes its walk */
    it("refuses a plain cursor that names no keyset as an invalid cursor", async () => {
      const { list } = await mountedKeyList();

      const answer = await list({ cursor: Buffer.from("no-keyset").toString("base64url") });

      expect([answer.status, answer.body.code]).toEqual([400, "invalid_cursor"]);
    });
  });
});
