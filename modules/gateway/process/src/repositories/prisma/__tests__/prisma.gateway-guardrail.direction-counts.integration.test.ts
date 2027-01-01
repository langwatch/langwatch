/**
 * @vitest-environment node
 * Real Postgres: the staff count of keys by their saved guardrail direction spans organizations
 * through the production tenancy guard.
 * @see modules/staff-access/specs/staff-access-functions-providers.feature
 */
import { createLogger } from "@langwatch/observability";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaTenancyGuardService,
} from "@langwatch/prisma-client";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
import { Temporal, toDate } from "@langwatch/time";
import { nanoid } from "nanoid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createGatewayTestPrismaConnection } from "../../../app/__tests__/gateway-prisma.fixture.ts";
import { PrismaGatewayGuardrailRepository } from "../prisma.gateway-guardrail.repository.ts";

const databaseUrl = process.env.LANGWATCH_TEST_DATABASE_URL ?? process.env.DATABASE_URL;
// Seeding and cleanup only: the read under test goes through the production guard below.
const connection = databaseUrl ? createGatewayTestPrismaConnection(databaseUrl) : null;
const prisma = connection?.client as PrismaClient;
const guarded = databaseUrl
  ? PrismaConnectionService.create({
      guard: PrismaTenancyGuardService.create({}),
      logger: createLogger("langwatch:gateway:test:guardrail-direction-counts"),
    }).connect(PrismaConfigService.create().resolve({ databaseUrl, log: ["error"] }))
  : null;

const ns = nanoid(8);
const USER_ID = `usr-direction-${ns}`;
const PROJECT = `project-direction-${ns}`;
const org = (name: string) => `org-direction-${name}-${ns}`;
const guardrail = (name: string) => `guardrail-direction-${name}-${ns}`;
const NOW = Temporal.Instant.from("2027-03-10T10:00:00Z");
const ORGANIZATIONS = ["same", "other", "both", "inactive", "none"];

const GUARDRAILS = [
  { name: "pre", direction: "PRE" as const },
  { name: "post", direction: "POST" as const },
  { name: "chunk", direction: "STREAM_CHUNK" as const },
  { name: "archived", direction: "POST" as const, archivedAt: toDate(NOW) },
  { name: "elsewhere", direction: "POST" as const, projectId: `${PROJECT}-other` },
];

type Stored = { direction: "pre" | "post" | "stream_chunk"; guardrails: string[] };
const onPre = (...guardrails: string[]): Stored => ({ direction: "pre", guardrails });
const onPost = (...guardrails: string[]): Stored => ({ direction: "post", guardrails });

const KEYS = [
  { name: "same", organization: "same", stored: [onPre("pre"), onPost("post")] },
  { name: "two", organization: "other", stored: [onPre("pre", "post", "chunk")] },
  { name: "chunk", organization: "other", stored: [onPost("chunk")] },
  { name: "matching", organization: "other", stored: [onPost("post")] },
  { name: "both", organization: "both", stored: [onPre("post"), onPost("post")] },
  { name: "off", organization: "other", stored: [onPre("post")], status: "DISABLED" as const },
  { name: "off-same", organization: "other", stored: [onPre("pre")], status: "DISABLED" as const },
  {
    name: "off-only",
    organization: "inactive",
    stored: [onPre("post", "chunk")],
    status: "DISABLED" as const,
  },
  {
    name: "off-expired",
    organization: "inactive",
    stored: [onPre("post")],
    status: "DISABLED" as const,
    expiresAt: NOW.subtract({ hours: 1 }),
  },
  { name: "archived", organization: "none", stored: [onPre("archived")] },
  { name: "elsewhere", organization: "none", stored: [onPre("elsewhere")] },
  { name: "revoked", organization: "none", stored: [onPre("post")], status: "REVOKED" as const },
  {
    name: "expired",
    organization: "inactive",
    stored: [onPre("post")],
    expiresAt: NOW.subtract({ hours: 1 }),
  },
  {
    name: "revoked-expired",
    organization: "none",
    stored: [onPre("post")],
    status: "REVOKED" as const,
    expiresAt: NOW.subtract({ hours: 1 }),
  },
  { name: "no-project", organization: "none", stored: [onPre("post")], traceProjectId: null },
  { name: "empty", organization: "none", stored: [] },
];

function counted(name: string, withGuardrail: number, differ: number, inactiveDiffer: number) {
  return {
    organizationId: org(name),
    keysWithGuardrail: withGuardrail,
    keysThatDiffer: differ,
    inactiveKeysThatDiffer: inactiveDiffer,
  };
}

describe.skipIf(!databaseUrl)("the staff count of keys by saved guardrail direction", () => {
  beforeAll(async () => {
    for (const name of ORGANIZATIONS) {
      await prisma.organization.create({ data: { id: org(name), name, slug: org(name) } });
    }
    await prisma.user.create({ data: { id: USER_ID, email: `${ns}@direction.local` } });
    await prisma.gatewayGuardrail.createMany({
      data: GUARDRAILS.map(({ name, ...row }) => ({
        projectId: PROJECT,
        ...row,
        id: guardrail(name),
        name,
        evaluatorId: `evaluator-${ns}`,
      })),
    });
    for (const { name, organization, stored, expiresAt, status, traceProjectId } of KEYS) {
      await prisma.virtualKey.create({
        data: {
          id: `vk-direction-${name}-${ns}`,
          organizationId: org(organization),
          name,
          traceProjectId: traceProjectId === undefined ? PROJECT : traceProjectId,
          status: status ?? "ACTIVE",
          expiresAt: expiresAt ? toDate(expiresAt) : null,
          hashedSecret: `hash-direction-${name}-${ns}`,
          displayPrefix: "lw_vk_live_ops",
          createdById: USER_ID,
          config: {
            guardrailAttachments: stored.map(({ direction, guardrails }) => ({
              direction,
              guardrailIds: guardrails.map(guardrail),
            })),
          },
        },
      });
    }
  });

  afterAll(async () => {
    for (const name of ORGANIZATIONS) {
      await prisma.virtualKey.deleteMany({ where: { organizationId: org(name) } });
    }
    for (const projectId of [PROJECT, `${PROJECT}-other`]) {
      await prisma.gatewayGuardrail.deleteMany({ where: { projectId } });
    }
    await prisma.user.deleteMany({ where: { id: USER_ID } });
    for (const name of ORGANIZATIONS) {
      await prisma.organization.deleteMany({ where: { id: org(name) } });
    }
    await connection?.closeOnce();
    await guarded?.closeOnce();
  });

  /** @scenario "The gateway counts keys by their saved guardrail direction across organizations" */
  it("counts a key once, as differing only by a missed own direction, and inactive ones apart", async () => {
    const repository = PrismaGatewayGuardrailRepository.create(guarded?.client as PrismaClient);

    const counts = await repository.findDirectionCounts({ now: NOW });

    // The database is shared, so only this run's organizations are read back.
    const own = new Map(counts.map((count) => [count.organizationId, count]));
    expect(ORGANIZATIONS.map((name) => own.get(org(name)))).toEqual([
      counted("same", 1, 0, 0),
      counted("other", 3, 2, 1),
      counted("both", 1, 0, 0),
      counted("inactive", 0, 0, 3),
      undefined,
    ]);
  });
});
