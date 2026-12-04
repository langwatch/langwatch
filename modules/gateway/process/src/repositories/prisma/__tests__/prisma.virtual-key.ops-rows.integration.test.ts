/**
 * @vitest-environment node
 * Real Postgres: the staff read of virtual keys by id spans organizations through the production
 * tenancy guard and answers owner, state, times and scopes, never key material.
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
import { PrismaGatewayVirtualKeyRepository } from "../prisma.virtual-key.repository.ts";

const databaseUrl = process.env.LANGWATCH_TEST_DATABASE_URL ?? process.env.DATABASE_URL;
// Seeding and cleanup only: the read under test goes through the production guard below.
const connection = databaseUrl ? createGatewayTestPrismaConnection(databaseUrl) : null;
const prisma = connection?.client as PrismaClient;
const guarded = databaseUrl
  ? PrismaConnectionService.create({
      guard: PrismaTenancyGuardService.create({}),
      logger: createLogger("langwatch:gateway:test:ops-rows"),
    }).connect(PrismaConfigService.create().resolve({ databaseUrl, log: ["error"] }))
  : null;

const ns = nanoid(8);
const ORG_A = `org-ops-a-${ns}`;
const ORG_B = `org-ops-b-${ns}`;
const USER_ID = `usr-ops-${ns}`;
const LIVE = `vk-ops-live-${ns}`;
const REVOKED = `vk-ops-revoked-${ns}`;
const DISABLED = `vk-ops-disabled-${ns}`;
const MISSING = `vk-ops-missing-${ns}`;
const T0 = Temporal.Instant.from("2026-10-01T00:00:00Z");
const at = (hours: number) => T0.add({ hours });

describe.skipIf(!databaseUrl)("the staff read of virtual keys by id", () => {
  beforeAll(async () => {
    for (const id of [ORG_A, ORG_B]) {
      await prisma.organization.create({ data: { id, name: id, slug: id } });
    }
    await prisma.user.create({ data: { id: USER_ID, email: `${ns}@ops.local`, name: "Ops" } });
    await prisma.virtualKey.create({
      data: {
        id: LIVE,
        organizationId: ORG_A,
        name: "live key",
        hashedSecret: `hash-${LIVE}`,
        displayPrefix: "lw_vk_live_ops",
        principalUserId: USER_ID,
        createdById: USER_ID,
        traceProjectId: `proj-${ns}`,
        config: { providersAllowed: ["mp-x"] },
        createdAt: toDate(at(0)),
        scopes: {
          create: [
            { scopeType: "PROJECT", scopeId: `proj-${ns}` },
            { scopeType: "ORGANIZATION", scopeId: ORG_A },
          ],
        },
      },
    });
    await prisma.virtualKey.create({
      data: {
        id: REVOKED,
        organizationId: ORG_B,
        name: "langy key",
        purpose: "LANGY",
        status: "REVOKED",
        revokedAt: toDate(at(5)),
        hashedSecret: `hash-${REVOKED}`,
        displayPrefix: "lw_vk_live_ops",
        createdById: USER_ID,
        createdAt: toDate(at(1)),
      },
    });
    await prisma.virtualKey.create({
      data: {
        id: DISABLED,
        organizationId: ORG_A,
        name: "disabled key",
        status: "DISABLED",
        disabledAt: toDate(at(6)),
        hashedSecret: `hash-${DISABLED}`,
        displayPrefix: "lw_vk_live_ops",
        createdById: USER_ID,
        createdAt: toDate(at(2)),
        scopes: { create: [{ scopeType: "TEAM", scopeId: `team-${ns}` }] },
      },
    });
  });

  afterAll(async () => {
    await prisma.virtualKey.deleteMany({ where: { organizationId: { in: [ORG_A, ORG_B] } } });
    await prisma.user.deleteMany({ where: { id: USER_ID } });
    await prisma.organization.deleteMany({ where: { id: { in: [ORG_A, ORG_B] } } });
    await connection?.closeOnce();
    await guarded?.closeOnce();
  });

  /** @scenario "The gateway reads virtual keys by id across organizations from Postgres" */
  it("answers each key's owner, state, times and scopes oldest first, leaving out an unknown id", async () => {
    const repository = PrismaGatewayVirtualKeyRepository.create(guarded?.client as PrismaClient);

    const read = await repository.findOpsRowsByIds({ ids: [DISABLED, MISSING, REVOKED, LIVE] });
    const rows = read.map((row) => ({
      ...row,
      createdAt: row.createdAt.toString(),
      revokedAt: row.revokedAt?.toString() ?? null,
      disabledAt: row.disabledAt?.toString() ?? null,
    }));

    expect(rows).toEqual([
      {
        id: LIVE,
        organizationId: ORG_A,
        name: "live key",
        status: "ACTIVE",
        purpose: "USER",
        createdAt: at(0).toString(),
        revokedAt: null,
        disabledAt: null,
        principalUserId: USER_ID,
        traceProjectId: `proj-${ns}`,
        scopes: [
          { scopeType: "ORGANIZATION", scopeId: ORG_A },
          { scopeType: "PROJECT", scopeId: `proj-${ns}` },
        ],
      },
      {
        id: REVOKED,
        organizationId: ORG_B,
        name: "langy key",
        status: "REVOKED",
        purpose: "LANGY",
        createdAt: at(1).toString(),
        revokedAt: at(5).toString(),
        disabledAt: null,
        principalUserId: null,
        traceProjectId: null,
        scopes: [],
      },
      {
        id: DISABLED,
        organizationId: ORG_A,
        name: "disabled key",
        status: "DISABLED",
        purpose: "USER",
        createdAt: at(2).toString(),
        revokedAt: null,
        disabledAt: at(6).toString(),
        principalUserId: null,
        traceProjectId: null,
        scopes: [{ scopeType: "TEAM", scopeId: `team-${ns}` }],
      },
    ]);
    const text = JSON.stringify(rows);
    expect(text).not.toContain("hash-");
    expect(text).not.toContain("lw_vk_live_ops");
    expect(text).not.toContain("providersAllowed");
    expect(text).not.toContain("@ops.local");
  });

  it("answers nothing for no ids", async () => {
    const repository = PrismaGatewayVirtualKeyRepository.create(guarded?.client as PrismaClient);

    await expect(repository.findOpsRowsByIds({ ids: [] })).resolves.toEqual([]);
  });
});
