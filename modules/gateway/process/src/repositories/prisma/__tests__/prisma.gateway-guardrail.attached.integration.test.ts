/**
 * @vitest-environment node
 * Real Postgres: the staff read of guardrails a working key attaches spans projects through the
 * production tenancy guard.
 * @see modules/staff-access/specs/staff-access-functions-platform.feature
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
      logger: createLogger("langwatch:gateway:test:attached-guardrails"),
    }).connect(PrismaConfigService.create().resolve({ databaseUrl, log: ["error"] }))
  : null;

const ns = nanoid(8);
const ORG = `org-attached-${ns}`;
const USER_ID = `usr-attached-${ns}`;
const EVALUATOR = `evaluator-attached-${ns}`;
const project = (name: string) => `project-${name}-${ns}`;
const guardrail = (name: string) => `guardrail-${name}-${ns}`;
const NAMES = [
  "working",
  "labelled",
  "revoked",
  "expired",
  "elsewhere",
  "no-project",
  "unattached",
  "other",
  "archived",
];
const NOW = Temporal.Instant.from("2027-03-10T10:00:00Z");

describe.skipIf(!databaseUrl)("the staff read of attached guardrails", () => {
  beforeAll(async () => {
    await prisma.organization.create({ data: { id: ORG, name: ORG, slug: ORG } });
    await prisma.user.create({ data: { id: USER_ID, email: `${ns}@attached.local` } });
    await prisma.gatewayGuardrail.createMany({
      data: NAMES.map((name) => ({
        id: guardrail(name),
        projectId: project(name),
        name,
        evaluatorId: name === "other" ? `other-${ns}` : EVALUATOR,
        direction: name === "labelled" ? "POST" : "PRE",
        usesMonitor: name !== "labelled",
        evaluatorLabel: name === "labelled" ? "production" : null,
        archivedAt: name === "archived" ? toDate(NOW) : null,
      })),
    });
    const keys = [
      { name: "working", guardrails: ["working", "other", "archived"], traceProjectId: undefined },
      { name: "labelled", guardrails: ["labelled"], expiresAt: NOW.add({ hours: 1 }) },
      { name: "revoked", guardrails: ["revoked"], status: "REVOKED" as const },
      { name: "expired", guardrails: ["expired"], expiresAt: NOW.subtract({ hours: 1 }) },
      { name: "elsewhere", guardrails: ["elsewhere"], traceProjectId: project("other") },
      { name: "no-project", guardrails: ["no-project"], traceProjectId: null },
    ];
    for (const { name, guardrails, expiresAt, status, traceProjectId } of keys) {
      await prisma.virtualKey.create({
        data: {
          id: `vk-${name}-${ns}`,
          organizationId: ORG,
          name,
          traceProjectId: traceProjectId === undefined ? project(name) : traceProjectId,
          status: status ?? "ACTIVE",
          expiresAt: expiresAt ? toDate(expiresAt) : null,
          hashedSecret: `hash-${name}-${ns}`,
          displayPrefix: "lw_vk_live_ops",
          createdById: USER_ID,
          config: {
            guardrailAttachments: [{ direction: "pre", guardrailIds: guardrails.map(guardrail) }],
          },
        },
      });
    }
  });

  afterAll(async () => {
    await prisma.virtualKey.deleteMany({ where: { organizationId: ORG } });
    for (const name of NAMES) {
      await prisma.gatewayGuardrail.deleteMany({ where: { projectId: project(name) } });
    }
    await prisma.user.deleteMany({ where: { id: USER_ID } });
    await prisma.organization.deleteMany({ where: { id: ORG } });
    await connection?.closeOnce();
    await guarded?.closeOnce();
  });

  /** @scenario "What runs by itself on a model is read across every project" */
  it("answers the live guardrails on the evaluator that a working key attaches", async () => {
    const repository = PrismaGatewayGuardrailRepository.create(guarded?.client as PrismaClient);

    const found = await repository.findAttached({ evaluatorIds: [EVALUATOR], now: NOW });

    expect(found).toHaveLength(2);
    expect(found).toEqual(
      expect.arrayContaining([
        {
          projectId: project("working"),
          evaluatorId: EVALUATOR,
          evaluatorLabel: null,
          direction: "PRE",
          usesMonitor: true,
        },
        {
          projectId: project("labelled"),
          evaluatorId: EVALUATOR,
          evaluatorLabel: "production",
          direction: "POST",
          usesMonitor: false,
        },
      ]),
    );
  });
});
