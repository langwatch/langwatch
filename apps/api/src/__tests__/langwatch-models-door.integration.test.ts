/**
 * A LangWatch key on the gateway's key door and models door, on the api booted wholly live over
 * Postgres, Redis and ClickHouse (§7): api-key, authz, feature flags, gateway, judge and data
 * privacy each boot through their own composition, so the real modules refuse or resolve.
 * @vitest-environment node
 * @see specs/ai-gateway/langwatch-models-api-key-door.feature
 */
import { createHash, randomBytes } from "node:crypto";

import { ApiKeyApi } from "@langwatch/api-key-contract";
import { AUTHZ_ENGINE_MIGRATION_NAME } from "@langwatch/authz-contract";
import { generate } from "@langwatch/ksuid";
import { createLogger } from "@langwatch/observability";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaQueryGuard,
  type PrismaQueryContext,
  type PrismaQueryExecutor,
} from "@langwatch/prisma-client";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
import { gatewayInternalSignatureHeaders } from "@langwatch/process/gateway-internal-signature";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";

import {
  bootLiveApi,
  liveDatabaseUrl,
  liveStoresConfigured,
  type LiveApi,
} from "./api-live.fixture.ts";
import { startMigratedClickHouse } from "./monitor-performance.fixture.ts";

class AllowTestQueries extends PrismaQueryGuard {
  execute(context: PrismaQueryContext, next: PrismaQueryExecutor): Promise<unknown> {
    return next(context.args);
  }
}

const stores = liveStoresConfigured;
if (process.env.LANGWATCH_TEST_LIVE_REQUIRED && !stores) {
  throw new Error("this job runs the live models suite: set the LANGWATCH_TEST_* store URLs");
}
const GATEWAY_SECRET = "synthetic-gateway-internal-secret";
const GATEWAY_ENVIRONMENT = {
  LW_GATEWAY_INTERNAL_SECRET: GATEWAY_SECRET,
  LW_GATEWAY_JWT_SECRET: "synthetic-gateway-jwt-secret-synthetic",
};
const MODELS_FLAG = "release_langwatch_models_api";
/** The judge's and data privacy's priced-fact aggregates, as their contracts name them. */
const PRICED_AGGREGATES = ["instant_eval_judge_spend", "pii_redaction_spend"];

const connection = stores
  ? PrismaConnectionService.create({
      logger: createLogger("langwatch:test:langwatch-models-door"),
      guard: new AllowTestQueries(),
    }).connect(
      PrismaConfigService.create().resolve({ databaseUrl: liveDatabaseUrl(), log: ["error"] }),
    )
  : null;
const prisma = connection?.client as PrismaClient;

const ns = generate("test").toString().toLowerCase();

const answerBody = z.looseObject({
  key_id: z.string().optional(),
  jwt: z.string().optional(),
  error: z.looseObject({ code: z.string() }).optional(),
  code: z.string().optional(),
});

let organizationId: string;
let teamId: string;
let projectId: string;

/** A signed POST on the gateway's internal door, as the Go gateway sends it. */
async function signedPost({ api, path, body }: { api: LiveApi; path: string; body: object }) {
  const text = JSON.stringify(body);
  const response = await api.fetch(path, {
    method: "POST",
    body: text,
    headers: {
      "Content-Type": "application/json",
      ...gatewayInternalSignatureHeaders({
        secret: GATEWAY_SECRET,
        method: "POST",
        path,
        body: text,
        nowMs: Date.now(),
      }),
    },
  });

  return { status: response.status, answer: answerBody.parse(await response.json()) };
}

function resolveKey({ api, key }: { api: LiveApi; key: string }) {
  return signedPost({
    api,
    path: "/api/internal/gateway/resolve-key",
    body: { key_presented: key },
  });
}

/** Priced facts the judge and data privacy appended for this tenant, read from the event log. */
async function pricedFactCount(): Promise<number> {
  const clickHouse = await startMigratedClickHouse();
  const result = await clickHouse.query({
    query: `SELECT count() AS n FROM event_log
      WHERE AggregateType IN ({types:Array(String)}) AND TenantId IN ({tenants:Array(String)})`,
    query_params: { types: PRICED_AGGREGATES, tenants: [projectId, organizationId] },
    format: "JSONEachRow",
  });
  const [row] = z.array(z.object({ n: z.coerce.number() })).parse(await result.json());

  return row?.n ?? 0;
}

/** The error code wherever the answer carries it (REST refusal or door refusal). */
function codeOf(answer: z.infer<typeof answerBody>): string | undefined {
  return answer.error?.code ?? answer.code;
}

/** A restricted key with exactly `permissions`, bound to the project unless `scope` says else. */
async function seedKey({
  permissions,
  revoked = false,
  scope = "PROJECT",
}: {
  permissions: string[];
  revoked?: boolean;
  scope?: "PROJECT" | "TEAM";
}): Promise<string> {
  const lookupId = randomBytes(8).toString("hex");
  const secret = randomBytes(24).toString("hex");
  const apiKey = await prisma.apiKey.create({
    data: {
      name: `models ${ns}`,
      lookupId,
      hashedSecret: createHash("sha256").update(secret).digest("hex"),
      permissionMode: "restricted",
      userId: null,
      organizationId,
      ...(revoked ? { revokedAt: new Date(), revocationCause: "user" } : {}),
    },
  });
  const roleId = `apikey:${apiKey.id}`;
  await prisma.role.create({
    data: {
      id: roleId,
      organizationId,
      name: roleId,
      permissions,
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
      scopeType: scope,
      scopeId: scope === "TEAM" ? teamId : projectId,
      occurredAt: new Date(),
    },
  });

  return `sk-lw-${lookupId}_${secret}`;
}

/** The organization, team and project the keys bind to; seeded once the first boot migrated. */
async function seedTenant(): Promise<void> {
  if (organizationId) return;
  const organization = await prisma.organization.create({
    data: { name: `Models ${ns}`, slug: `--test-org-${ns}` },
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
    data: { name: "Platform", slug: `--test-team-${ns}`, organizationId },
  });
  teamId = team.id;
  const project = await prisma.project.create({
    data: {
      name: "models",
      slug: `--test-project-${ns}`,
      apiKey: `--test-key-${randomBytes(8).toString("hex")}-${ns}`,
      teamId,
      language: "python",
      framework: "openai",
    },
  });
  projectId = project.id;
}

describe.skipIf(!stores)("given a LangWatch key on the live api's gateway doors", () => {
  afterAll(async () => {
    if (organizationId) {
      await prisma.virtualKey.deleteMany({ where: { organizationId } });
      await prisma.grant.deleteMany({ where: { organizationId } });
      await prisma.role.deleteMany({ where: { organizationId } });
      await prisma.systemMigrationTenantState.deleteMany({ where: { tenantId: organizationId } });
      await prisma.apiKey.deleteMany({ where: { organizationId } });
      if (teamId) {
        await prisma.project.deleteMany({ where: { teamId } });
        await prisma.team.deleteMany({ where: { id: teamId } });
      }
      await prisma.organization.deleteMany({ where: { id: organizationId } });
    }
    await connection?.closeOnce();
  });

  describe("when the release flag is off", () => {
    let api: LiveApi;
    beforeAll(async () => {
      api = await bootLiveApi({ environment: GATEWAY_ENVIRONMENT });
      await seedTenant();
    }, 240_000);
    afterAll(async () => {
      await api?.close();
    });

    // supports: "With the release flag off a LangWatch key reaches no model"
    it("reads a key granted models:call as an invalid key and makes no managed key", async () => {
      const key = await seedKey({ permissions: ["models:call"] });

      const resolved = await resolveKey({ api, key });

      expect(resolved.status).toBe(401);
      expect(codeOf(resolved.answer)).toBe("invalid_api_key");
      expect(await prisma.virtualKey.count({ where: { organizationId } })).toBe(0);
    });
  });

  describe("when the release flag is on", () => {
    let api: LiveApi;
    beforeAll(async () => {
      api = await bootLiveApi({
        environment: {
          ...GATEWAY_ENVIRONMENT,
          FEATURE_FLAG_FORCE_ENABLE: MODELS_FLAG,
        },
      });
      await seedTenant();
    }, 240_000);
    afterAll(async () => {
      await api?.close();
    });

    // supports: "A restricted key without models:call is refused"
    it("refuses a key whose role lacks models:call as permission_denied", async () => {
      const key = await seedKey({ permissions: ["traces:view"] });

      const resolved = await resolveKey({ api, key });

      expect(resolved.status).toBe(403);
      expect(codeOf(resolved.answer)).toBe("permission_denied");
    });

    // supports: "A revoked LangWatch key stops calling within a minute"
    it("refuses a revoked key as an invalid key", async () => {
      const key = await seedKey({ permissions: ["models:call"], revoked: true });

      const resolved = await resolveKey({ api, key });

      expect(resolved.status).toBe(401);
      expect(codeOf(resolved.answer)).toBe("invalid_api_key");
    });

    // supports: "A restricted key granted models:call is accepted"
    it("resolves a key granted models:call to the project's one managed model key", async () => {
      const key = await seedKey({ permissions: ["models:call"] });

      const first = await resolveKey({ api, key });
      const second = await resolveKey({ api, key });

      expect(first.status).toBe(200);
      expect(first.answer.key_id).toBe(`lwm_${projectId}`);
      expect(second.answer.key_id).toBe(`lwm_${projectId}`);
      const managed = await prisma.virtualKey.findMany({ where: { organizationId } });
      expect(managed).toHaveLength(1);
      expect(managed[0]).toMatchObject({ id: `lwm_${projectId}`, purpose: "LANGWATCH_MODELS" });
    });

    // supports: "A System One call is charged once as an Instant Evals judgement"
    it("lets the real judge answer System One, refusing it by name off LangWatch cloud", async () => {
      const chargedBefore = await pricedFactCount();
      const call = await signedPost({
        api,
        path: "/api/internal/gateway/models/systemone",
        body: {
          virtual_key_id: `lwm_${projectId}`,
          organization_id: organizationId,
          project_id: projectId,
          payload: {
            model: "langwatch/instant-preview",
            text: "Thanks for your help!",
            questions: [{ id: "q1", kind: "yes_no", question: "Is it polite?" }],
          },
        },
      });

      expect(call.status).toBe(503);
      expect(codeOf(call.answer)).toBe("hosted_service_unavailable");
      expect(await pricedFactCount()).toBe(chargedBefore);
    });

    // supports: "A PII call is refused until the price is accepted"
    it("refuses a PII call until an admin accepted the price, and charges nothing", async () => {
      const chargedBefore = await pricedFactCount();
      const call = await signedPost({
        api,
        path: "/api/internal/gateway/models/pii-detect",
        body: {
          virtual_key_id: `lwm_${projectId}`,
          organization_id: organizationId,
          project_id: projectId,
          payload: { text: "Call me on 555-0100" },
        },
      });

      expect(call.status).toBe(403);
      expect(codeOf(call.answer)).toBe("pii_price_not_accepted");
      expect(await pricedFactCount()).toBe(chargedBefore);
    });
    // supports: "A key that reaches more than one project is refused by name"
    it("refuses a key bound to a whole team as project_required", async () => {
      const key = await seedKey({ permissions: ["models:call"], scope: "TEAM" });

      const resolved = await resolveKey({ api, key });

      expect(resolved.status).toBe(403);
      expect(codeOf(resolved.answer)).toBe("project_required");
    });

    // supports: "A LangWatch key a suspension revoked reaches no model"
    it("refuses a working key once a suspension revoked the organization's keys", async () => {
      const key = await seedKey({ permissions: ["models:call"] });
      expect((await resolveKey({ api, key })).status).toBe(200);
      const chargedBefore = await pricedFactCount();

      const suspended = await api.application.service(ApiKeyApi).revokeForSuspension({
        userId: `suspended-${ns}`,
        organizationIds: [organizationId],
      });
      const resolved = await resolveKey({ api, key });

      expect(suspended.revoked).toBeGreaterThan(0);
      expect(resolved.status).toBe(401);
      expect(codeOf(resolved.answer)).toBe("invalid_api_key");
      expect(await prisma.virtualKey.count({ where: { organizationId } })).toBe(1);
      expect(await pricedFactCount()).toBe(chargedBefore);
    }, 90_000);
  });
  describe("when a free organisation that accepted the price has used its free $1.00", () => {
    let api: LiveApi;
    beforeAll(async () => {
      api = await bootLiveApi({
        environment: {
          ...GATEWAY_ENVIRONMENT,
          IS_SAAS: "true",
          FEATURE_FLAG_FORCE_ENABLE: [
            MODELS_FLAG,
            "release_pii_redaction_model_enabled",
            "release_pii_strict_free_allowance",
          ].join(","),
        },
      });
      await seedTenant();
      await prisma.organization.update({
        where: { id: organizationId },
        data: { piiRedactionModelAcceptedAt: new Date() },
      });
      await prisma.piiRedactionSpendTotal.create({
        data: {
          organizationId,
          spentNanoUsd: 1_000_000_000n,
          createdAt: 0,
          updatedAt: 0,
          occurredAt: 0,
          acceptedAt: 0,
          lastEventId: "door-test",
          projectionVersion: "door-test",
        },
      });
    }, 240_000);
    afterAll(async () => {
      await prisma.piiRedactionSpendTotal.deleteMany({ where: { organizationId } });
      await api?.close();
    });

    // supports: "A detect call from a free organisation past its allowance is refused before
    // the model runs"
    it.each(["pii-detect", "pii-redact"])(
      "answers %s with 402 pii_free_allowance_used and charges nothing",
      async (door) => {
        const chargedBefore = await pricedFactCount();
        const call = await signedPost({
          api,
          path: `/api/internal/gateway/models/${door}`,
          body: {
            virtual_key_id: `lwm_${projectId}`,
            organization_id: organizationId,
            project_id: projectId,
            payload: { text: "Call me on 555-0100" },
          },
        });

        expect({ status: call.status, code: codeOf(call.answer) }).toEqual({
          status: 402,
          code: "pii_free_allowance_used",
        });
        expect(await pricedFactCount()).toBe(chargedBefore);
      },
    );
  });
});
