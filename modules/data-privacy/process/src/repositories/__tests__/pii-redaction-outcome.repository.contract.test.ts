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

/** A trace masking tally of `batches` with no sizes, as the outcome rows count it. */
const tally = (row: { day: number; organizationId: string; outcome: string; batches: number }) => ({
  ...row,
  use: "trace_masking",
  texts: 0,
  characters: 0,
  calls: 0,
  heldTexts: 0,
  heldCalls: 0,
  oversizedBatches: 0,
  freeCharacters: 0,
  freeCostNanoUsd: 0,
});

/** A row as staff reports read it: with no figures of the unpriced calls. */
const reported = ({
  freeCharacters: _characters,
  freeCostNanoUsd: _cost,
  ...count
}: ReturnType<typeof tally>) => count;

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
          tally({ day: day(0), organizationId: acme, outcome: "timeout", batches: 3 }),
        ]);

        await repository.addTallies([
          tally({ day: day(0), organizationId: acme, outcome: "timeout", batches: 2 }),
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
          tally({ day: day(3), organizationId: acme, outcome: "ok", batches: 9 }),
          tally({ day: day(4), organizationId: acme, outcome: "ok", batches: 4 }),
          tally({ day: day(4), organizationId: globex, outcome: "busy", batches: 1 }),
          tally({ day: day(5), organizationId: globex, outcome: "ok", batches: 2 }),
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

  describe("given ACME's Strict and evaluator batches with their sizes on one day", () => {
    describe("when two flushes add to the same rows and the usage is read", () => {
      /** @scenario "The usage rows sum sizes per day, organization, use and outcome" */
      it("sums every size per use and outcome, and only trace masking reaches the outcome rows", async () => {
        const repository = backend.repository();
        const acme = backend.organization("acme");
        const strict = {
          ...tally({ day: day(7), organizationId: acme, outcome: "ok", batches: 2 }),
          texts: 6,
          characters: 17_000,
          calls: 5,
          heldTexts: 1,
          heldCalls: 2,
          oversizedBatches: 1,
        };
        const evaluator = {
          ...tally({ day: day(7), organizationId: acme, outcome: "timeout", batches: 1 }),
          use: "evaluator",
          texts: 1,
          characters: 300,
          calls: 1,
        };
        await repository.addTallies([strict, evaluator]);
        await repository.addTallies([strict]);

        const usage = await repository.findUsage({ since: day(7), until: day(8) });
        expect(usage.filter((row) => row.organizationId === acme)).toEqual([
          reported(evaluator),
          {
            ...reported(strict),
            batches: 4,
            texts: 12,
            characters: 34_000,
            calls: 10,
            heldTexts: 2,
            heldCalls: 4,
            oversizedBatches: 2,
          },
        ]);
        const outcomes = await repository.findTallies({ since: day(7), until: day(8) });
        expect(outcomes.filter((row) => row.organizationId === acme)).toEqual([
          { day: day(7), organizationId: acme, outcome: "ok", batches: 4 },
        ]);
      });
    });
  });

  describe("given free and priced model calls of two organizations", () => {
    describe("when one organization's days are read", () => {
      /** @scenario "What free calls cost is summed per organization and month" */
      it("sums what its unpriced calls cost, counts trace characters alone, and reports as before", async () => {
        const repository = backend.repository();
        const [acme, globex] = [backend.organization("acme"), backend.organization("globex")];
        const answered = {
          ...tally({ day: day(10), organizationId: acme, outcome: "ok", batches: 1 }),
          characters: 900,
        };
        const free = {
          ...tally({ day: day(10), organizationId: acme, outcome: "ok", batches: 0 }),
          freeCharacters: 1_000,
          freeCostNanoUsd: 7_000_000_000,
        };
        await repository.addTallies([
          answered,
          { ...free, use: "evaluator", freeCharacters: 50, freeCostNanoUsd: 5 },
          { ...free, day: day(12), freeCharacters: 3, freeCostNanoUsd: 2 },
          { ...free, day: day(9) },
          { ...free, organizationId: globex },
          { ...answered, outcome: "timeout", characters: 40 },
          { ...answered, outcome: "financing_capped", characters: 60 },
          { ...answered, day: day(11), outcome: "financing_capped", characters: 70 },
          { ...answered, outcome: "financing_capped", use: "evaluator", characters: 80 },
        ]);
        await repository.addTallies([free]);
        await repository.addTallies([free]);

        const days = await repository.findModelDays({
          organizationId: acme,
          since: day(10),
          until: day(13),
        });
        expect(days).toEqual([
          { day: day(10), characters: 960, freeCharacters: 2_060, freeCostNanoUsd: 14_000_000_005 },
          { day: day(11), characters: 70, freeCharacters: 70, freeCostNanoUsd: 0 },
          { day: day(12), characters: 0, freeCharacters: 3, freeCostNanoUsd: 2 },
        ]);
        const usage = await repository.findUsage({ since: day(10), until: day(13) });
        const traces = usage.filter(
          (row) => row.organizationId === acme && row.use === answered.use,
        );
        expect(traces.filter(({ outcome }) => outcome !== "financing_capped")).toEqual([
          reported(answered),
          { ...reported(answered), outcome: "timeout", characters: 40 },
        ]);
      });
    });
  });

  describe("when the characters of an organization's checks are summed", () => {
    /** @scenario "Traces do not count and do not pause" */
    it("adds its answered checks of the range, guardrails apart, and no trace", async () => {
      const repository = backend.repository();
      const [acme, globex] = [backend.organization("acme"), backend.organization("globex")];
      const check = {
        ...tally({ day: day(20), organizationId: acme, outcome: "ok", batches: 1 }),
        use: "evaluator",
        characters: 1_000,
      };
      await repository.addTallies([
        check,
        { ...check, use: "guardrail", characters: 200 },
        { ...check, use: "gateway", day: day(21), characters: 30 },
        { ...check, use: "gateway", outcome: "held", characters: 4 },
        { ...check, outcome: "monthly_maximum_reached", characters: 50_000 },
        { ...check, outcome: "timeout", characters: 50_000 },
        { ...check, use: "trace_masking", characters: 50_000 },
        { ...check, organizationId: globex, characters: 50_000 },
        { ...check, day: day(19), characters: 50_000 },
      ]);

      const range = { since: day(20), until: day(22) };
      await expect(
        repository.sumCheckCharacters({ organizationId: acme, ...range }),
      ).resolves.toEqual({
        characters: 1_234,
        evaluatorCharacters: 1_000,
        guardrailCharacters: 200,
      });
      await expect(
        repository.sumCheckCharacters({
          organizationId: backend.organization("initech"),
          ...range,
        }),
      ).resolves.toEqual({ characters: 0, evaluatorCharacters: 0, guardrailCharacters: 0 });
    });
  });

  describe("when an organization is asked whether its checks were used before a day", () => {
    /** @scenario "An organization whose PII checks were refused before the price is known by them" */
    it.each(["ok", "simple_check", "plan_required", "timeout"])(
      "knows an evaluator or a guardrail that ended as %s",
      async (outcome) => {
        const repository = backend.repository();
        for (const use of ["evaluator", "guardrail"]) {
          const organizationId = backend.organization(use);
          await repository.addTallies([
            { ...tally({ day: day(20), organizationId, outcome, batches: 1 }), use },
          ]);

          await expect(repository.hasCheckUse({ organizationId, until: day(21) })).resolves.toBe(
            true,
          );
          await expect(repository.hasCheckUse({ organizationId, until: day(20) })).resolves.toBe(
            false,
          );
        }
      },
    );

    it("does not count traces, calls to the API or another organization", async () => {
      const repository = backend.repository();
      const [acme, globex] = [backend.organization("acme"), backend.organization("globex")];
      const row = tally({ day: day(20), organizationId: acme, outcome: "ok", batches: 1 });
      await repository.addTallies([
        { ...row, use: "trace_masking" },
        { ...row, use: "gateway" },
        { ...row, use: "evaluator", organizationId: globex },
      ]);

      await expect(repository.hasCheckUse({ organizationId: acme, until: day(21) })).resolves.toBe(
        false,
      );
    });
  });

  describe("when the range is empty", () => {
    it("answers no rows", async () => {
      await expect(
        backend.repository().findTallies({ since: day(1), until: day(1) }),
      ).resolves.toEqual([]);
      await expect(
        backend.repository().findUsage({ since: day(1), until: day(1) }),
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
      ["piiRedactionDailyUsage", { organizationId: { in: organizations } }],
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
