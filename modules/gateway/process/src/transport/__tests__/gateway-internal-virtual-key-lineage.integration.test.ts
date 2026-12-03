/**
 * @vitest-environment node
 * Real Postgres and the signed resolve-key route (ADR-210): a virtual key stores its person and API
 * key. Standing comes from an authz double, so those cases are wiring (real in apps/api).
 * Spec: modules/gateway/specs/virtual-key-lineage.feature
 */
import { randomBytes } from "node:crypto";

import { HandledError } from "@langwatch/handled-error";
import { PrismaShutdownService } from "@langwatch/prisma-client";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { nanoid } from "nanoid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  apiKeyPeer,
  credentialStanding,
  membershipOf,
  serviceApiKey,
  standingPeer,
} from "../../__tests__/support/credential-standing.fixture.ts";
import { PostgresVirtualKeyAdapter } from "../../__tests__/testing.ts";
import { createGatewayTestPrismaConnection } from "../../app/__tests__/gateway-prisma.fixture.ts";
import { GatewayJwtService } from "../../services/gateway-jwt.service.ts";
import {
  mountGatewayInternalRest,
  signedGatewayRequest,
} from "./support/gateway-internal-rest.harness.ts";

const databaseUrl = process.env.DATABASE_URL;
const connection = databaseUrl ? createGatewayTestPrismaConnection(databaseUrl) : null;
const prisma = connection?.client as PrismaClient;

const suffix = nanoid(8);
const ORG_ID = `org-vkln-${suffix}`;
const SUSPENDED_ORG_ID = `org-vkln-off-${suffix}`;
const TEAM_ID = `team-vkln-${suffix}`;
const PROJECT_ID = `proj-vkln-${suffix}`;
const ALICE = `usr-vkln-${suffix}`;
const SERVICE_KEY_ID = `key-vkln-${suffix}`;
// The signed route's HMAC key, made fresh per run.
const SECRET = randomBytes(16).toString("hex");

const state = credentialStanding();
state.suspended.add(SUSPENDED_ORG_ID);
const standing = standingPeer({ state });
const apiKeys = apiKeyPeer({
  keys: [serviceApiKey({ id: SERVICE_KEY_ID, organizationId: ORG_ID, lineageUserId: ALICE })],
});
const findTraceDestination: ProjectApi["findTraceDestination"] = async (projectId) =>
  prisma.project.findUnique({
    where: { id: projectId },
    select: { id: true, teamId: true, archivedAt: true, kind: true },
  });
const projects = createApiFixture<ProjectApi>({
  findTraceDestination,
  resolveTraceDestination: async (input) => {
    const projectId = input.traceProjectId ?? input.projectScopeIds[0];
    if (!projectId) return { outcome: "no_destination" };
    const project = await findTraceDestination(projectId);
    return project ? { outcome: "resolved", project } : { outcome: "unknown" };
  },
  listIdsByOrganization: async () => [],
});

function signedResolveKey(keyPresented: string): Request {
  return signedGatewayRequest({
    method: "POST",
    path: "/api/internal/gateway/resolve-key",
    body: { key_presented: keyPresented },
    secret: SECRET,
  });
}

describe.skipIf(!databaseUrl)("a virtual key's lineage on Postgres and resolve-key", () => {
  const service = databaseUrl
    ? PostgresVirtualKeyAdapter.createVirtualKeyServiceForTest(prisma, projects, {
        standing,
        apiKeys,
      })
    : null;
  const app = service
    ? mountGatewayInternalRest(
        {
          virtualKeys: service,
          projects,
          standing,
          jwt: GatewayJwtService.create({ secret: SECRET }),
          budgetSpend: undefined,
        },
        { secret: SECRET },
      )
    : null;

  beforeAll(async () => {
    for (const id of [ORG_ID, SUSPENDED_ORG_ID]) {
      await prisma.organization.create({ data: { id, name: id, slug: id } });
    }
    await prisma.team.create({
      data: { id: TEAM_ID, name: TEAM_ID, slug: TEAM_ID, organizationId: ORG_ID },
    });
    await prisma.project.create({
      data: {
        id: PROJECT_ID,
        name: PROJECT_ID,
        slug: PROJECT_ID,
        teamId: TEAM_ID,
        language: "en",
        framework: "openai",
        apiKey: `vkln-key-${suffix}`,
      },
    });
  }, 120_000);

  afterAll(async () => {
    const organizationIds = [ORG_ID, SUSPENDED_ORG_ID];
    try {
      await prisma.gatewayChangeEvent.deleteMany({
        where: { organizationId: { in: organizationIds } },
      });
      await prisma.auditLog.deleteMany({ where: { organizationId: { in: organizationIds } } });
      await prisma.virtualKeyScope.deleteMany({
        where: { virtualKey: { organizationId: { in: organizationIds } } },
      });
      await prisma.virtualKey.deleteMany({ where: { organizationId: { in: organizationIds } } });
      await prisma.project.deleteMany({ where: { id: PROJECT_ID } });
      await prisma.team.deleteMany({ where: { id: TEAM_ID } });
      await prisma.organization.deleteMany({ where: { id: { in: organizationIds } } });
    } finally {
      if (connection) await PrismaShutdownService.create().shutdown(connection);
    }
  }, 60_000);

  /** @scenario A virtual key made through an API key records that key and its person */
  it("stores the requesting key and its person, and stops resolving once authz answers that person out", async () => {
    const minted = await service!.create({
      organizationId: ORG_ID,
      name: `through-a-key-${suffix}`,
      scopes: [{ scopeType: "PROJECT", scopeId: PROJECT_ID }],
      actorUserId: `svc_${SERVICE_KEY_ID}`,
      requestedBy: { apiKeyId: SERVICE_KEY_ID, userId: null },
    });
    const row = await prisma.virtualKey.findUniqueOrThrow({ where: { id: minted.virtualKey.id } });
    expect(row).toMatchObject({ lineageUserId: ALICE, lineageApiKeyId: SERVICE_KEY_ID });

    expect((await app!.fetch(signedResolveKey(minted.secret))).status).toBe(200);
    let refused: Response;
    try {
      state.outOfStanding.add(membershipOf({ organizationId: SUSPENDED_ORG_ID, userId: ALICE }));
      expect((await app!.fetch(signedResolveKey(minted.secret))).status).toBe(200);
      state.outOfStanding.add(membershipOf({ organizationId: ORG_ID, userId: ALICE }));
      refused = await app!.fetch(signedResolveKey(minted.secret));
    } finally {
      state.outOfStanding.clear();
    }

    expect(refused.status).toBe(403);
    expect(((await refused.json()) as { error: { code: string } }).error.code).toBe(
      "virtual_key_disabled",
    );
  });

  it("refuses a create once authz answers the organisation suspended, and writes no row", async () => {
    const name = `refused-${suffix}`;
    const code = await service!
      .create({
        organizationId: SUSPENDED_ORG_ID,
        name,
        scopes: [{ scopeType: "ORGANIZATION", scopeId: SUSPENDED_ORG_ID }],
        actorUserId: ALICE,
        requestedBy: { apiKeyId: null, userId: ALICE },
      })
      .then(
        () => null,
        (error: unknown) => (HandledError.isHandled(error) ? error.code : error),
      );

    expect(code).toBe("organization_suspended");
    expect(await prisma.virtualKey.count({ where: { organizationId: SUSPENDED_ORG_ID } })).toBe(0);
  });
});
