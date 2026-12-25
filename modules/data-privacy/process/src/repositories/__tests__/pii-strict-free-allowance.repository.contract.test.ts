/**
 * @vitest-environment node
 * The Strict free allowance's two folds, memory and Postgres backends answering alike. Postgres
 * runs with LANGWATCH_TEST_DATABASE_URL.
 * Spec: modules/data-privacy/specs/pii-strict-free-allowance.feature
 */
import { randomBytes } from "node:crypto";

import { createTenantId } from "@langwatch/eventing";
import { createLogger } from "@langwatch/observability";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaShutdownService,
  PrismaTenancyGuardService,
} from "@langwatch/prisma-client";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
import { cleanupTestRows } from "@langwatch/test-harness/prisma";
import { afterAll, describe, expect, it } from "vitest";

import { MemoryPiiRedactionSpendTotalRepository } from "../memory/memory.pii-redaction-spend-total.repository.ts";
import { MemoryPiiRedactionUsageBillingRepository } from "../memory/memory.pii-redaction-usage-billing.repository.ts";
import type { PiiRedactionSpendTotalRepository } from "../pii-redaction-spend-total.repository.ts";
import type { PiiRedactionUsageBillingRepository } from "../pii-redaction-usage-billing.repository.ts";
import { PrismaPiiRedactionSpendTotalRepository } from "../prisma/prisma.pii-redaction-spend-total.repository.ts";
import { PrismaPiiRedactionUsageBillingRepository } from "../prisma/prisma.pii-redaction-usage-billing.repository.ts";

const DB_URL = process.env.LANGWATCH_TEST_DATABASE_URL;
/** More than a JavaScript 32-bit integer holds, so the BigInt column is exercised. */
const SPENT = 4_321_000_000_123;

type Backend = Readonly<{
  usageBilling: () => PiiRedactionUsageBillingRepository;
  spendTotals: () => PiiRedactionSpendTotalRepository;
  organization: (name: string) => string;
}>;

function contractCases(backend: Backend): void {
  describe("given no usage-billed fact for the organization", () => {
    it("answers never folded", async () => {
      const organizationId = backend.organization("unfolded");
      await expect(backend.usageBilling().getUsageBilling({ organizationId })).resolves.toEqual({
        outcome: "never_folded",
      });
    });
  });

  describe("given a fact folded at t=10", () => {
    it("keeps a newer fact and drops an older one", async () => {
      const repository = backend.usageBilling();
      const organizationId = backend.organization("newest");
      const fact = { organizationId, paidPlan: false, fromCatchUp: false };
      await repository.upsert({ ...fact, usageBilled: false, occurredAtMs: 10 });

      await repository.upsert({ ...fact, usageBilled: true, paidPlan: true, occurredAtMs: 5 });
      await expect(repository.getUsageBilling({ organizationId })).resolves.toEqual({
        outcome: "folded",
        usageBilled: false,
        paidPlan: false,
      });

      await repository.upsert({ ...fact, usageBilled: true, paidPlan: true, occurredAtMs: 20 });
      await expect(repository.getUsageBilling({ organizationId })).resolves.toEqual({
        outcome: "folded",
        usageBilled: true,
        paidPlan: true,
      });
    });

    it("lets a real fact win a tie over a catch-up, and never the other way", async () => {
      const repository = backend.usageBilling();
      const organizationId = backend.organization("tie");
      const at = { organizationId, paidPlan: false, occurredAtMs: 10 };
      await repository.upsert({ ...at, usageBilled: false, fromCatchUp: true });

      await repository.upsert({ ...at, usageBilled: true, fromCatchUp: false });
      await repository.upsert({ ...at, usageBilled: false, fromCatchUp: true });

      await expect(repository.getUsageBilling({ organizationId })).resolves.toEqual({
        outcome: "folded",
        usageBilled: true,
        paidPlan: false,
      });
    });
  });

  describe("given a spend total stored past 32 bits", () => {
    it("answers the same total and request ids back", async () => {
      const repository = backend.spendTotals();
      const organizationId = backend.organization("spend");
      const state = { organizationId, spentNanoUsd: SPENT, recentRequestIds: ["r1", "r2"] };
      const context = {
        aggregateId: organizationId,
        tenantId: createTenantId(organizationId),
        key: organizationId,
      };
      await repository.store(
        {
          state,
          cursor: { acceptedAt: 7, eventId: "evt-7" },
          occurredAt: 6,
          createdAt: 5,
          updatedAt: 7,
          version: "v1",
        },
        context,
      );

      await expect(repository.findTotal({ organizationId })).resolves.toEqual({
        spentNanoUsd: SPENT,
      });
      const read = await repository.get(organizationId, context);
      expect(read.kind === "folded" && read.projection.state).toEqual(state);
    });

    it("answers zero for an organization with no total", async () => {
      const organizationId = backend.organization("none");
      await expect(backend.spendTotals().findTotal({ organizationId })).resolves.toEqual({
        spentNanoUsd: 0,
      });
    });
  });
}

describe("given the memory Strict free allowance folds", () => {
  let next = 0;
  contractCases({
    usageBilling: () => MemoryPiiRedactionUsageBillingRepository.create(),
    spendTotals: () => MemoryPiiRedactionSpendTotalRepository.create(),
    organization: (name) => `organization-${name}-${(next += 1)}`,
  });
});

describe.skipIf(!DB_URL)("given the Postgres Strict free allowance folds", () => {
  const connection = PrismaConnectionService.create({
    guard: PrismaTenancyGuardService.create(),
    logger: createLogger("pii-strict-free-allowance-contract"),
  }).connect(PrismaConfigService.create().resolve({ databaseUrl: DB_URL ?? "", log: ["error"] }));
  const prisma = connection.client as PrismaClient;
  const organizations: string[] = [];
  afterAll(async () => {
    try {
      await cleanupTestRows(prisma, [
        ["piiRedactionUsageBilling", { organizationId: { in: organizations } }],
        ["piiRedactionSpendTotal", { organizationId: { in: organizations } }],
      ]);
    } finally {
      await PrismaShutdownService.create().shutdown(connection);
    }
  });
  contractCases({
    usageBilling: () => PrismaPiiRedactionUsageBillingRepository.create({ prisma }),
    spendTotals: () => PrismaPiiRedactionSpendTotalRepository.create({ prisma }),
    organization: (name) => {
      const organizationId = `organization-${name}-${randomBytes(5).toString("hex")}`;
      organizations.push(organizationId);
      return organizationId;
    },
  });
});
