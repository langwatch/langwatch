// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise

import { randomUUID } from "node:crypto";

/**
 * @vitest-environment node
 * The subscription reads the ops functions stand on, against Postgres: an organization's rows
 * newest first, every row created in a range, and every active row on a set of plans.
 * @see enterprise/modules/billing/specs/billing.feature
 */
import { PrismaDriverAdapterService } from "@langwatch/prisma-client";
import { PrismaClient } from "@langwatch/prisma-client/generated";
import { Temporal } from "@langwatch/time";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { PrismaBillingSubscriptionRepository } from "../prisma.subscription.repository.ts";

const DB_URL = process.env.LANGWATCH_TEST_DATABASE_URL;
const namespace = `ops-reads-${randomUUID().slice(0, 8)}`;

describe.skipIf(!DB_URL)("given two organizations with subscriptions across two months", () => {
  let prisma: PrismaClient;
  let repository: PrismaBillingSubscriptionRepository;
  const organizationIds: string[] = [];
  const ids: Record<string, string> = {};

  beforeAll(async () => {
    prisma = new PrismaClient({
      adapter: PrismaDriverAdapterService.create().create(DB_URL ?? "").adapter,
    });
    repository = PrismaBillingSubscriptionRepository.create(prisma);
    for (const name of ["acme", "globex"]) {
      const organization = await prisma.organization.create({
        data: { name: `${name} ${namespace}`, slug: `${name}-${namespace}` },
      });
      organizationIds.push(organization.id);
    }
    const [acme, globex] = organizationIds as [string, string];
    const rows = [
      { key: "acmeOld", organizationId: acme, status: "CANCELLED", at: "2026-10-05T00:00:00Z" },
      { key: "acmeNew", organizationId: acme, status: "ACTIVE", at: "2026-11-03T00:00:00Z" },
      { key: "globex", organizationId: globex, status: "PENDING", at: "2026-11-04T00:00:00Z" },
    ] as const;
    for (const row of rows) {
      const created = await prisma.subscription.create({
        data: {
          organizationId: row.organizationId,
          plan: "GROWTH_SEAT_EUR_MONTHLY",
          status: row.status,
          createdAt: new Date(row.at),
        },
      });
      ids[row.key] = created.id;
    }
  });

  afterAll(async () => {
    await prisma.subscription.deleteMany({ where: { organizationId: { in: organizationIds } } });
    await prisma.organization.deleteMany({ where: { id: { in: organizationIds } } });
    await prisma.$disconnect();
  });

  describe("when one organization's rows are read", () => {
    /** @scenario "An organization's subscriptions read newest first, cancelled ones included" */
    it("answers all of them, cancelled included, newest first", async () => {
      const rows = await repository.findForOrganization(organizationIds[0] ?? "");

      expect(rows.map((row) => row.id)).toEqual([ids.acmeNew, ids.acmeOld]);
    });
  });

  describe("when the active rows on the Growth plans are read", () => {
    /** @scenario "Active Growth subscriptions are read across organizations" */
    it("answers active seat and tiered Growth rows, no other plan or state", async () => {
      const [acme, globex] = organizationIds as [string, string];
      const create = (organizationId: string, plan: "GROWTH" | "LAUNCH") =>
        prisma.subscription.create({ data: { organizationId, plan, status: "ACTIVE" } });
      const tiered = await create(globex, "GROWTH");
      const launch = await create(acme, "LAUNCH");

      const rows = await repository.findActiveOnPlans({
        plans: ["GROWTH", "GROWTH_SEAT_EUR_MONTHLY"],
      });
      await prisma.subscription.deleteMany({ where: { id: { in: [tiered.id, launch.id] } } });

      const ours = rows.filter((row) => organizationIds.includes(row.organizationId));
      expect(ours.map((row) => row.id)).toEqual([ids.acmeNew, tiered.id]);
    });
  });

  describe("when rows created in November are read", () => {
    /** @scenario "Subscriptions created in a range are read across organizations" */
    it("answers both organizations' November rows and not October's", async () => {
      const rows = await repository.findCreatedBetween({
        since: Temporal.Instant.from("2026-11-01T00:00:00Z"),
        until: Temporal.Instant.from("2026-12-01T00:00:00Z"),
      });
      const ours = rows.filter((row) => organizationIds.includes(row.organizationId));

      expect(ours.map((row) => row.id)).toEqual([ids.acmeNew, ids.globex]);
    });
  });
});
