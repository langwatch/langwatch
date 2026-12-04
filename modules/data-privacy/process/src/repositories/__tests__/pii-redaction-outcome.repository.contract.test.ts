/**
 * @vitest-environment node
 * The PII redaction outcome tally, memory and Postgres backends answering alike. Postgres runs
 * with LANGWATCH_TEST_DATABASE_URL.
 * Spec: modules/data-privacy/specs/pii-redaction-outcome-tally.feature
 */
import { randomBytes } from "node:crypto";

import { createLogger } from "@langwatch/observability";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaTenancyGuardService,
} from "@langwatch/prisma-client";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
import { cleanupTestRows } from "@langwatch/test-harness/prisma";
import { afterAll, describe, expect, it } from "vitest";

import { MemoryPiiRedactionOutcomeRepository } from "../memory/memory.pii-redaction-outcome.repository.ts";
import type { PiiRedactionOutcomeRepository } from "../pii-redaction-outcome.repository.ts";
import { PrismaPiiRedactionOutcomeRepository } from "../prisma/prisma.pii-redaction-outcome.repository.ts";

const DB_URL = process.env.LANGWATCH_TEST_DATABASE_URL;
const DAY_MS = 24 * 60 * 60 * 1000;
const day = (n: number) => Date.UTC(2026, 9, 1) + n * DAY_MS;

type Backend = Readonly<{
  repository: () => PiiRedactionOutcomeRepository;
  organization: (name: string) => string;
}>;

function contractCases(backend: Backend): void {
  describe("given ACME's row for the day holds 3 timeouts", () => {
    describe("when a flush adds 2 timeouts for ACME on the same day", () => {
      /** @scenario "A flush adds to the day's row rather than replacing it" */
      it("holds 5 timeouts", async () => {
        const repository = backend.repository();
        const acme = backend.organization("acme");
        await repository.addTallies([
          { day: day(0), organizationId: acme, outcome: "timeout", batches: 3 },
        ]);

        await repository.addTallies([
          { day: day(0), organizationId: acme, outcome: "timeout", batches: 2 },
        ]);

        const rows = await repository.findTallies({ since: day(0), until: day(1) });
        expect(rows.filter((row) => row.organizationId === acme)).toEqual([
          { day: day(0), organizationId: acme, outcome: "timeout", batches: 5 },
        ]);
      });
    });
  });

  describe("given rows for ACME and Globex on two days and one row before the range", () => {
    describe("when the outcomes are read over the range", () => {
      /** @scenario "The outcomes are read per day across organizations over a range" */
      it("answers both organizations' rows of the two days, oldest first, and not the earlier one", async () => {
        const repository = backend.repository();
        const [acme, globex] = [backend.organization("acme"), backend.organization("globex")];
        await repository.addTallies([
          { day: day(3), organizationId: acme, outcome: "ok", batches: 9 },
          { day: day(4), organizationId: acme, outcome: "ok", batches: 4 },
          { day: day(4), organizationId: globex, outcome: "busy", batches: 1 },
          { day: day(5), organizationId: globex, outcome: "ok", batches: 2 },
        ]);

        // From midday of day 4 to the start of day 6: days 4 and 5, never day 3.
        const rows = await repository.findTallies({ since: day(4) + DAY_MS / 2, until: day(6) });

        expect(rows.filter((row) => [acme, globex].includes(row.organizationId))).toEqual([
          { day: day(4), organizationId: acme, outcome: "ok", batches: 4 },
          { day: day(4), organizationId: globex, outcome: "busy", batches: 1 },
          { day: day(5), organizationId: globex, outcome: "ok", batches: 2 },
        ]);
      });
    });
  });

  describe("when the range is empty", () => {
    it("answers no rows", async () => {
      await expect(
        backend.repository().findTallies({ since: day(1), until: day(1) }),
      ).resolves.toEqual([]);
    });
  });
}

describe("given the memory PII redaction outcome tally", () => {
  let next = 0;
  contractCases({
    repository: () => MemoryPiiRedactionOutcomeRepository.create(),
    organization: (name) => `organization-${name}-${(next += 1)}`,
  });
});

describe.skipIf(!DB_URL)("given the Postgres PII redaction outcome tally", () => {
  const prisma = PrismaConnectionService.create({
    guard: PrismaTenancyGuardService.create(),
    logger: createLogger("pii-redaction-outcome-contract"),
  }).connect(PrismaConfigService.create().resolve({ databaseUrl: DB_URL ?? "", log: ["error"] }))
    .client as PrismaClient;
  const organizations: string[] = [];

  afterAll(async () => {
    await cleanupTestRows(prisma, [
      ["piiRedactionDailyOutcome", { organizationId: { in: organizations } }],
    ]);
    await prisma.$disconnect();
  });

  contractCases({
    repository: () => PrismaPiiRedactionOutcomeRepository.create({ prisma }),
    organization: (name) => {
      const organizationId = `organization-${name}-${randomBytes(5).toString("hex")}`;
      organizations.push(organizationId);
      return organizationId;
    },
  });
});
