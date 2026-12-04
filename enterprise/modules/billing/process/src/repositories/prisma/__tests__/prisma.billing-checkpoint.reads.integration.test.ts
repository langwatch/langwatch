// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
/**
 * @vitest-environment node
 * The checkpoint reads the meter reconciliation report pages through, on a real Postgres.
 */
import { randomUUID } from "node:crypto";

import { createLogger } from "@langwatch/observability";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaTenancyGuardService,
} from "@langwatch/prisma-client";
import { afterAll, describe, expect, it } from "vitest";

import { PrismaBillingCheckpointRepository } from "../prisma.billing-checkpoint.repository.ts";

const DB_URL = process.env.LANGWATCH_TEST_DATABASE_URL;

describe.skipIf(!DB_URL)("billing checkpoint reads on Postgres", () => {
  const run = `ckpt_${randomUUID().slice(0, 8)}`;
  const connection = PrismaConnectionService.create({
    guard: PrismaTenancyGuardService.create(),
    logger: createLogger("langwatch:billing:test:checkpoint-reads"),
  }).connect(PrismaConfigService.create().resolve({ databaseUrl: DB_URL ?? "", log: ["error"] }));
  const prisma = connection.client;
  const checkpoints = PrismaBillingCheckpointRepository.create(prisma);
  const ofRun = (ids: readonly string[]) => ids.filter((id) => id.startsWith(run));

  afterAll(async () => {
    await prisma.billingMeterCheckpoint.deleteMany({
      where: { organizationId: { startsWith: run } },
    });
    await prisma.$disconnect();
  });

  it("pages the organizations holding a checkpoint once each, in id order", async () => {
    for (const [organizationId, billingMonth] of [
      [`${run}-a`, "2026-10"],
      [`${run}-a`, "2026-11"],
      [`${run}-b`, "2026-11"],
      [`${run}-c`, "2026-11"],
    ] as const) {
      await checkpoints.confirm({
        organizationId,
        billingMonth,
        meter: "langwatch_billable_events",
        lastReportedTotal: 10,
      });
    }

    const first = await checkpoints.listOrganizationIds({ after: run, limit: 2 });
    const second = await checkpoints.listOrganizationIds({ after: first.next ?? "", limit: 2 });

    expect(first).toEqual({ ids: [`${run}-a`, `${run}-b`], next: `${run}-b` });
    expect(ofRun(second.ids)).toEqual([`${run}-c`]);
  });

  it("answers every checkpoint of one organization, oldest month first, with its pending total", async () => {
    const organizationId = `${run}-d`;
    await checkpoints.confirm({
      organizationId,
      billingMonth: "2026-11",
      meter: "langwatch_billable_events",
      lastReportedTotal: 30,
    });
    await checkpoints.writeIntent({
      organizationId,
      billingMonth: "2026-10",
      meter: "langwatch_billable_events",
      lastReportedTotal: 20,
      pendingReportedTotal: 25,
      pendingSinceMs: Date.UTC(2026, 10, 1),
    });

    const rows = await checkpoints.findCheckpointsOfOrganization({ organizationId });

    expect(
      rows.map((row) => [row.billingMonth, row.lastReportedTotal, row.pendingReportedTotal]),
    ).toEqual([
      ["2026-10", 20, 25],
      ["2026-11", 30, null],
    ]);
  });
});
