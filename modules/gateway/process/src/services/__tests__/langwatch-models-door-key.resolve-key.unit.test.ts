/**
 * The internal door's resolve-key for a LangWatch API key: models:call, the release flag and the
 * project's managed model key. Spec: specs/ai-gateway/langwatch-models-api-key-door.feature
 */
import type {
  ApiKeyApi,
  ApiKeyVerification,
  ResolvedApiKeyCredential,
} from "@langwatch/api-key-contract";
import type { AuthzApi } from "@langwatch/authz-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type { GatewayInternalProtocol, GatewayVirtualKeyRecord } from "@langwatch/gateway-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { Temporal } from "@langwatch/time";
import { describe, expect, it, vi } from "vitest";

import { VirtualKeyCryptoService } from "../../features/virtual-key/services/virtual-key-crypto.service.ts";
import { VirtualKeyLangwatchModelsService } from "../../features/virtual-key/services/virtual-key-langwatch-models.service.ts";
import { MemoryGatewayRepositories } from "../../repositories/memory/memory.gateway.repositories.ts";
import { GatewayAuthDecisionService } from "../gateway-auth-decision.service.ts";
import { GatewayInternalKeyResolutionService } from "../gateway-internal-key-resolution.service.ts";
import { GatewayJwtService } from "../gateway-jwt.service.ts";
import {
  type LangwatchModelsManagedKeys,
  LangwatchModelsKeyService,
} from "../langwatch-models-door-key.service.ts";

const AT = Temporal.Instant.from("2026-12-01T00:00:00.000Z");
const RELEASE_FLAG = "release_langwatch_models_api";
const MANAGED_ID = "lwm_project-1";
const TOKEN = "sk-lw-0123456789abcdefghijklmnopqrstuvwxyzABCDEF";
/** Sequential hex, not a credential. */
const HMAC_FIXTURE = "0123456789abcdef".repeat(2);
const PROJECT = {
  id: "project-1",
  name: "Project one",
  slug: "project-one",
  teamId: "team-1",
  organizationId: "org-1",
  isPersonal: false,
  ownerUserId: null,
  kind: "application",
};

const fullAccessKey: ResolvedApiKeyCredential = {
  type: "apiKey",
  apiKeyId: "key-1",
  userId: "user-1",
  organizationId: "org-1",
  ingestSourceType: null,
  ingestionTemplateId: null,
  project: PROJECT,
};

function managedKeyRow({
  id,
  projectId,
}: {
  id: string;
  projectId: string;
}): GatewayVirtualKeyRecord {
  return {
    id,
    organizationId: "org-1",
    name: "LangWatch models",
    description: null,
    status: "ACTIVE",
    purpose: "LANGWATCH_MODELS",
    externalId: null,
    metadata: {},
    disabledAt: null,
    disabledReason: null,
    expiresAt: null,
    hashedSecret: "hashed",
    displayPrefix: "sk-lw-",
    principalUserId: null,
    traceProjectId: projectId,
    config: {},
    revision: 1n,
    previousHashedSecret: null,
    previousSecretValidUntil: null,
    revokedAt: null,
    revokedById: null,
    createdAt: AT,
    updatedAt: AT,
    createdById: "system",
    lastUsedAt: null,
    routingPolicyId: null,
    routingMode: "FALLBACK_ALL",
    scopes: [{ scopeType: "PROJECT", scopeId: projectId }],
    principalUser: null,
    routingPolicy: null,
  };
}

/** The claims of a signed gateway token, read without verifying it. */
function claimsOf(token: string): Record<string, unknown> & { exp: number; iat: number } {
  return JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString()) as Record<
    string,
    unknown
  > & { exp: number; iat: number };
}

/** The `exp` minus `iat` of a signed gateway token, in seconds. */
function lifetimeSeconds(token: string): number {
  const claims = claimsOf(token);
  return claims.exp - claims.iat;
}

/** A team-bound key: it verifies, but resolves to no single project. */
const teamBoundKey: ApiKeyVerification = {
  id: "key-team",
  name: "Team key",
  description: null,
  organizationId: "org-1",
  userId: null,
  createdByUserId: "user-1",
  createdByDeviceLabel: null,
  lookupId: "lookup-team",
  permissionMode: "all",
  expiresAt: null,
  revokedAt: null,
  lastUsedAt: null,
  ingestSourceType: null,
  ingestionTemplateId: null,
  createdAt: new Date("2026-12-01T00:00:00.000Z"),
  updatedAt: new Date("2026-12-01T00:00:00.000Z"),
  grants: [],
  tokenType: "apiKey",
};

function harness({
  credential = fullAccessKey,
  verified = null,
  granted = "every",
  flagOn = true,
  store,
}: {
  credential?: ResolvedApiKeyCredential | null;
  /** What verifying the token answers when it resolves to no single project. */
  verified?: ApiKeyVerification | null;
  granted?: "every" | readonly string[];
  flagOn?: boolean;
  /** The real managed-key store, in place of a double that answers an active key. */
  store?: VirtualKeyLangwatchModelsService;
} = {}) {
  const tokens = new Map<string, ResolvedApiKeyCredential>(credential ? [[TOKEN, credential]] : []);
  const ensure = vi.fn<LangwatchModelsManagedKeys["ensureForProjectInternal"]>(async (input) =>
    store ? store.ensure(input) : managedKeyRow(input),
  );
  const managedKeys = createApiFixture<LangwatchModelsManagedKeys>({
    ensureForProjectInternal: ensure,
  });
  const hasApiKeyPermission = vi.fn<AuthzApi["hasApiKeyPermission"]>(
    async ({ permission }) => granted === "every" || granted.includes(permission),
  );
  const isEnabled = vi.fn<FeatureFlagApi["isEnabled"]>(
    async (flagKey) => flagOn && String(flagKey) === RELEASE_FLAG,
  );
  const jwt = GatewayJwtService.create({ secret: HMAC_FIXTURE });
  const signJwt = vi.fn<GatewayInternalProtocol["signJwt"]>((input) => jwt.sign(input));
  const langwatchModels = LangwatchModelsKeyService.create({
    apiKeys: createApiFixture<ApiKeyApi>({
      findResolvedToken: async ({ token }) => tokens.get(token) ?? null,
      findVerifiedToken: async ({ token }) => (token === TOKEN ? verified : null),
    }),
    authz: createApiFixture<AuthzApi>({ hasApiKeyPermission }),
    featureFlags: createApiFixture<FeatureFlagApi>({ isEnabled }),
    managedKeys,
  });
  const keys = GatewayInternalKeyResolutionService.create({
    protocol: createApiFixture<GatewayInternalProtocol>({
      signJwt,
      findTraceDestination: async (projectId) => ({ id: projectId, teamId: "team-1" }),
      touchVirtualKeyUsage: async () => undefined,
    }),
    authDecisions: GatewayAuthDecisionService.create({}),
    langwatchModels,
  });
  const resolve = () =>
    keys.answerResolveKey({ raw: JSON.stringify({ key_presented: TOKEN }), node: undefined });

  return { tokens, ensure, hasApiKeyPermission, isEnabled, signJwt, resolve };
}

describe("the internal door's resolve-key for a LangWatch API key", () => {
  describe("when the key holds every permission", () => {
    /** @scenario "A full-access LangWatch key is accepted for the LangWatch models" */
    it("resolves to the project's managed model key and signs for it alone", async () => {
      const { ensure, signJwt, resolve } = harness();

      const answered = await resolve();

      expect(answered.status).toBe(200);
      expect(ensure).toHaveBeenCalledWith({
        id: MANAGED_ID,
        organizationId: "org-1",
        projectId: "project-1",
      });
      expect(answered.body).toMatchObject({ key_id: MANAGED_ID, revision: "1" });
      expect(signJwt).toHaveBeenCalledWith(
        expect.objectContaining({ vk_id: MANAGED_ID, org_id: "org-1", project_id: "project-1" }),
      );
      expect(claimsOf((answered.body as { jwt: string }).jwt)).toMatchObject({
        langwatch_models_only: true,
      });
    });
  });

  describe("when the key is restricted to agentCache:manage only", () => {
    /** @scenario "A restricted key without models:call is refused" */
    it("refuses with permission_denied and makes no managed model key", async () => {
      const { ensure, hasApiKeyPermission, resolve } = harness({
        granted: ["agentCache:manage"],
      });

      const answered = await resolve();

      expect(answered.status).toBe(403);
      expect(answered.body).toMatchObject({ error: { code: "permission_denied" } });
      expect(hasApiKeyPermission).toHaveBeenCalledWith(
        expect.objectContaining({ apiKeyId: "key-1", permission: "models:call" }),
      );
      expect(ensure).not.toHaveBeenCalled();
    });
  });

  describe("when the key is restricted to models:call only", () => {
    /** @scenario "A restricted key granted models:call is accepted" */
    it("resolves to the project's managed model key", async () => {
      const { ensure, resolve } = harness({ granted: ["models:call"] });

      const answered = await resolve();

      expect(answered.status).toBe(200);
      expect(answered.body).toMatchObject({ key_id: MANAGED_ID });
      expect(ensure).toHaveBeenCalledWith(expect.objectContaining({ id: MANAGED_ID }));
    });
  });

  describe("when the key is bound to a team rather than one project", () => {
    /** @scenario "A key that reaches more than one project is refused by name" */
    it("refuses with project_required, not as unknown, and makes no managed model key", async () => {
      const { ensure, resolve } = harness({ credential: null, verified: teamBoundKey });

      const answered = await resolve();

      expect(answered.status).toBe(403);
      expect(answered.body).toMatchObject({ error: { code: "project_required" } });
      expect(ensure).not.toHaveBeenCalled();
    });

    /** @scenario "A key that could never call is refused by its own cause, whatever the flag" */
    it("is still told project_required while the release flag is off", async () => {
      const { resolve, isEnabled } = harness({
        credential: null,
        verified: teamBoundKey,
        flagOn: false,
      });

      const answered = await resolve();

      expect(answered.status).toBe(403);
      expect(answered.body).toMatchObject({ error: { code: "project_required" } });
      expect(isEnabled).not.toHaveBeenCalled();
    });
  });

  describe("when the key is a legacy project key", () => {
    /** @scenario "A legacy project key is refused" */
    it("refuses with permission_denied before asking for any permission", async () => {
      const { ensure, hasApiKeyPermission, resolve } = harness({
        credential: { type: "legacyProjectKey", project: PROJECT },
      });

      const answered = await resolve();

      expect(answered.status).toBe(403);
      expect(answered.body).toMatchObject({ error: { code: "permission_denied" } });
      expect(hasApiKeyPermission).not.toHaveBeenCalled();
      expect(ensure).not.toHaveBeenCalled();
    });
  });

  describe("when the key resolved earlier and is then revoked", () => {
    /** @scenario "A revoked LangWatch key stops calling within a minute" */
    it("signs a token that ends within 60 seconds and refuses the next resolve as invalid_api_key", async () => {
      const { tokens, resolve } = harness();
      const first = await resolve();
      expect(first.status).toBe(200);
      const signed = (first.body as { jwt: string }).jwt;

      tokens.delete(TOKEN);
      const next = await resolve();

      expect(lifetimeSeconds(signed)).toBeLessThanOrEqual(60);
      expect(next.status).toBe(401);
      expect(next.body).toMatchObject({ error: { type: "invalid_api_key" } });
    });
  });

  describe("when the key stays in use past the first minute", () => {
    /** @scenario "A key that stays in use keeps working past the first minute" */
    it("caps only the token's life, so the gateway re-resolves instead of reading the key as ended", async () => {
      const { resolve } = harness();

      const first = await resolve();
      const claims = claimsOf((first.body as { jwt: string }).jwt);
      const again = await resolve();

      expect(claims.exp - claims.iat).toBeLessThanOrEqual(60);
      expect(claims).not.toHaveProperty("secret_valid_until");
      expect(claims.vk_expires_at).toBeNull();
      expect(again.status).toBe(200);
    });
  });

  describe("when the same key resolves twice", () => {
    // supports: "Resolving the same key twice reuses one managed model key"
    it("answers both with the managed model key ensured on id lwm_<projectId>", async () => {
      const { ensure, resolve } = harness();

      const first = await resolve();
      const second = await resolve();

      expect(first.status).toBe(200);
      expect(second.status).toBe(200);
      expect((second.body as { key_id: string }).key_id).toBe(
        (first.body as { key_id: string }).key_id,
      );
      expect(ensure.mock.calls.map(([sent]) => sent.id)).toEqual([MANAGED_ID, MANAGED_ID]);
    });
  });

  describe("when the same key resolves twice at once for the first time", () => {
    // supports: "Two first resolves of the same key at once make one managed model key"
    // One row is the store's guarantee: langwatch-models-door-key.store.integration.test.ts.
    it("ensures the managed model key on id lwm_<projectId> for both", async () => {
      const { ensure, resolve } = harness();

      const answers = await Promise.all([resolve(), resolve()]);

      expect(answers.map((answered) => answered.status)).toEqual([200, 200]);
      expect(ensure.mock.calls.map(([sent]) => sent.id)).toEqual([MANAGED_ID, MANAGED_ID]);
    });
  });

  describe("when the project's managed model key was revoked", () => {
    /** The real store over memory repositories, its managed key revoked as a suspension does. */
    async function revokedStore() {
      const repositories = MemoryGatewayRepositories.create();
      const store = VirtualKeyLangwatchModelsService.create({
        transactions: repositories.transactions,
        repository: repositories.virtualKeys,
        changeEvents: repositories.changeEvents,
        auditLog: repositories.audit,
        crypto: VirtualKeyCryptoService.create({ pepper: "test-virtual-key-pepper" }),
      });
      const managed = { id: MANAGED_ID, organizationId: "org-1", projectId: "project-1" };
      await store.ensure(managed);
      await repositories.virtualKeys.revoke({ ...managed, revokedById: "user_operator" });
      return { store, row: () => repositories.virtualKeys.findByIdGlobal(MANAGED_ID) };
    }

    /** @scenario "A revoked managed model key heals while the LangWatch key is valid" */
    it("makes the managed model key active again and resolves to it", async () => {
      const { store, row } = await revokedStore();
      const { resolve } = harness({ granted: ["models:call"], store });

      const answered = await resolve();

      expect(answered.status).toBe(200);
      expect(answered.body).toMatchObject({ key_id: MANAGED_ID });
      expect(await row()).toMatchObject({ status: "ACTIVE", revokedAt: null });
    });

    // The door's half only: suspension revoking the key is the api-key module's, tested in
    // api-key-lifecycle.suspension.unit.test.ts. A revoked key does not resolve: it reads unknown.
    /** @scenario "A LangWatch key a suspension revoked reaches no model" */
    it("refuses the key before the managed model key, which stays revoked", async () => {
      const { store, row } = await revokedStore();
      const { ensure, resolve } = harness({ credential: null, store });

      const answered = await resolve();

      expect(answered.status).toBe(401);
      expect(answered.body).toMatchObject({ error: { type: "invalid_api_key" } });
      expect(ensure).not.toHaveBeenCalled();
      expect(await row()).toMatchObject({ status: "REVOKED" });
    });
  });

  describe("when the release flag is off for the organization", () => {
    /** @scenario "With the release flag off a valid LangWatch key is told models are not enabled" */
    it("refuses with 403 langwatch_models_not_enabled, not as an invalid key, and makes no managed model key", async () => {
      const { ensure, isEnabled, resolve } = harness({ flagOn: false });

      const answered = await resolve();

      expect(answered.status).toBe(403);
      expect(answered.body).toMatchObject({
        error: { type: "langwatch_models_not_enabled", code: "langwatch_models_not_enabled" },
      });
      const { message } = (answered.body as { error: { message: string } }).error;
      expect(message).toContain("LangWatch models are not enabled for this organisation");
      expect(message).not.toContain("org-1");
      expect(message).not.toContain("project-1");
      expect(message).not.toContain(TOKEN);
      expect(message).not.toMatch(/\u2014/);
      expect(isEnabled).toHaveBeenCalledWith(
        RELEASE_FLAG,
        expect.objectContaining({ organizationId: "org-1" }),
      );
      expect(ensure).not.toHaveBeenCalled();
    });

    /** @scenario "A key that could never call is refused by its own cause, whatever the flag" */
    it.each([
      ["a legacy project key", { credential: { type: "legacyProjectKey", project: PROJECT } }],
      ["a key without models:call", { granted: ["traces:view"] }],
    ] as const)(
      "refuses %s with permission_denied, never telling it to contact support",
      async (_, keyIs) => {
        const { ensure, isEnabled, resolve } = harness({
          ...(keyIs as Parameters<typeof harness>[0]),
          flagOn: false,
        });

        const answered = await resolve();

        expect(answered.status).toBe(403);
        expect(answered.body).toMatchObject({ error: { code: "permission_denied" } });
        expect(isEnabled).not.toHaveBeenCalled();
        expect(ensure).not.toHaveBeenCalled();
      },
    );

    /** @scenario "An unknown key is still invalid while the release flag is off" */
    it("still refuses an unknown key as invalid_api_key, without reading any organisation's flag", async () => {
      const { ensure, isEnabled, resolve } = harness({ credential: null, flagOn: false });

      const answered = await resolve();

      expect(answered.status).toBe(401);
      expect(answered.body).toMatchObject({ error: { code: "invalid_api_key" } });
      expect(isEnabled).not.toHaveBeenCalled();
      expect(ensure).not.toHaveBeenCalled();
    });
  });
});
