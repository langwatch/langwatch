/**
 * @vitest-environment node
 * The PII model financing records, memory and Postgres backends answering alike. Postgres runs
 * with LANGWATCH_TEST_DATABASE_URL. Spec: modules/data-privacy/specs/pii-model-financing.feature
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

import { MemoryPiiModelFinancingRepository } from "../memory/memory.pii-model-financing.repository.ts";
import type { PiiModelFinancingRepository } from "../pii-model-financing.repository.ts";
import { PrismaPiiModelFinancingRepository } from "../prisma/prisma.pii-model-financing.repository.ts";

const DB_URL = process.env.LANGWATCH_TEST_DATABASE_URL;
const FREE_AT_100_USD = { maximumNanoUsd: 100_000_000_000, charged: false };
const DECEMBER = Date.UTC(2026, 11, 1);
const JANUARY = Date.UTC(2027, 0, 1);
const DAY_MS = 24 * 60 * 60 * 1000;

type Backend = Readonly<{
  repository: () => PiiModelFinancingRepository;
  organization: (name: string) => string;
}>;

function contractCases(backend: Backend): void {
  describe("given several processes that see one organization pass the cap", () => {
    /** @scenario "Many processes send one cap notice" */
    it("gives the month's notice to one of them, and the next month's again", async () => {
      const repository = backend.repository();
      const organizationId = backend.organization("acme");
      const december = { organizationId, noticeDay: DECEMBER };

      const claims = await Promise.all(
        Array.from({ length: 8 }, () => repository.claimCapNotice(december)),
      );

      expect(claims.filter(Boolean)).toHaveLength(1);
      await expect(repository.claimCapNotice({ organizationId, noticeDay: JANUARY })).resolves.toBe(
        true,
      );
      await expect(repository.claimCapNotice(december)).resolves.toBe(false);
    });

    it("lets a notice that was given back be taken again", async () => {
      const repository = backend.repository();
      const december = { organizationId: backend.organization("acme"), noticeDay: DECEMBER };
      await repository.claimCapNotice(december);

      await repository.releaseCapNotice(december);

      await expect(repository.claimCapNotice(december)).resolves.toBe(true);
      await expect(repository.claimCapNotice(december)).resolves.toBe(false);
    });
  });

  describe("when an admin's acceptance is recorded", () => {
    it("ends that organization's financing alone, noticed before or not", async () => {
      const repository = backend.repository();
      const [acme, globex] = [backend.organization("acme"), backend.organization("globex")];
      await repository.claimCapNotice({ organizationId: acme, noticeDay: DECEMBER });
      await repository.claimCapNotice({ organizationId: globex, noticeDay: DECEMBER });

      await repository.recordEnded({ organizationId: acme, userId: "user-1", endedAt: DECEMBER });
      await repository.recordEnded({ organizationId: acme, userId: "user-2", endedAt: JANUARY });

      await expect(repository.getTerms({ organizationId: acme })).resolves.toEqual({
        ended: true,
        keptFree: false,
      });
      await expect(repository.getTerms({ organizationId: globex })).resolves.toEqual({
        ended: false,
        keptFree: false,
      });
    });
  });

  describe("when staff set what an organization's checks may use", () => {
    it("keeps the last marks of that organization alone, and its other terms", async () => {
      const repository = backend.repository();
      const [acme, globex] = [backend.organization("acme"), backend.organization("globex")];
      const none = { freeMonthlyNanoUsd: null, maximumNanoUsd: null };
      await repository.setKeptFree({ organizationId: acme, keptFree: true });
      await expect(repository.getCheckMarks({ organizationId: acme })).resolves.toEqual(none);

      const keptFree = { freeMonthlyNanoUsd: 2_350_000_000, maximumNanoUsd: null };
      await repository.setCheckMarks({ organizationId: globex, marks: keptFree });
      await repository.setCheckMarks({ organizationId: acme, marks: keptFree });
      const maximum = { freeMonthlyNanoUsd: null, maximumNanoUsd: 250_000_000_000 };
      await repository.setCheckMarks({ organizationId: acme, marks: maximum });

      await expect(repository.getCheckMarks({ organizationId: acme })).resolves.toEqual(maximum);
      await expect(repository.getCheckMarks({ organizationId: globex })).resolves.toEqual(keptFree);
      await expect(repository.getTerms({ organizationId: acme })).resolves.toMatchObject({
        keptFree: true,
      });
      await repository.setCheckMarks({ organizationId: globex, marks: none });
      await expect(repository.getCheckMarks({ organizationId: globex })).resolves.toEqual(none);
    });
  });

  describe("given several processes that see an organization's checks near their maximum", () => {
    /** @scenario "One warning at 80 percent and one message at the maximum" */
    it("gives the month's notice to one of them, apart from the traces' cap notice", async () => {
      const repository = backend.repository();
      const organizationId = backend.organization("acme");
      const december = { organizationId, noticeDay: DECEMBER, ...FREE_AT_100_USD };
      await repository.claimCapNotice(december);

      const claims = await Promise.all(
        Array.from({ length: 8 }, () => repository.claimChecksNotice(december)),
      );

      expect(claims.filter(Boolean)).toHaveLength(1);
      await expect(
        repository.claimChecksNotice({ ...december, noticeDay: DECEMBER + DAY_MS }),
      ).resolves.toBe(true);
      await expect(repository.claimChecksNotice(december)).resolves.toBe(false);
    });

    /** @scenario "A notice that could not be sent is tried again" */
    it("lets a notice that was given back be taken again, and gives back no other", async () => {
      const repository = backend.repository();
      const organizationId = backend.organization("acme");
      const december = { organizationId, noticeDay: DECEMBER, ...FREE_AT_100_USD };
      await repository.claimChecksNotice(december);

      await repository.releaseChecksNotice({ ...december, charged: true });
      await expect(repository.claimChecksNotice(december)).resolves.toBe(false);

      await repository.releaseChecksNotice(december);
      await expect(repository.claimChecksNotice(december)).resolves.toBe(true);
    });

    /** @scenario "A new maximum has warnings of its own" */
    it("gives another maximum, or checks now paid for, a notice of its own", async () => {
      const repository = backend.repository();
      const organizationId = backend.organization("acme");
      const paused = { organizationId, noticeDay: DECEMBER + DAY_MS, ...FREE_AT_100_USD };
      const charged = { ...paused, noticeDay: DECEMBER, charged: true };
      const raised = { ...charged, maximumNanoUsd: 250_000_000_000 };
      await repository.claimChecksNotice(paused);

      for (const claim of [charged, raised]) {
        await expect(repository.claimChecksNotice(claim)).resolves.toBe(true);
        await expect(repository.claimChecksNotice(claim)).resolves.toBe(false);
      }
    });
  });

  describe("when staff keep an organization free, then stop", () => {
    it("changes that mark alone, with a record before or not", async () => {
      const repository = backend.repository();
      const [acme, globex] = [backend.organization("acme"), backend.organization("globex")];
      await repository.recordEnded({ organizationId: acme, userId: "user-1", endedAt: DECEMBER });

      await repository.setKeptFree({ organizationId: acme, keptFree: true });
      await repository.setKeptFree({ organizationId: globex, keptFree: true });
      await repository.setKeptFree({ organizationId: globex, keptFree: false });

      await expect(repository.getTerms({ organizationId: acme })).resolves.toEqual({
        ended: true,
        keptFree: true,
      });
      await expect(repository.getTerms({ organizationId: globex })).resolves.toEqual({
        ended: false,
        keptFree: false,
      });
    });
  });
}

describe("given the memory PII model financing records", () => {
  contractCases({
    repository: () => MemoryPiiModelFinancingRepository.create(),
    organization: (name) => `organization-${name}`,
  });
});

describe.skipIf(!DB_URL)("given the Postgres PII model financing records", () => {
  const connection = PrismaConnectionService.create({
    guard: PrismaTenancyGuardService.create(),
    logger: createLogger("pii-model-financing-contract"),
  }).connect(PrismaConfigService.create().resolve({ databaseUrl: DB_URL ?? "", log: ["error"] }));
  const prisma = connection.client as PrismaClient;
  const organizations: string[] = [];

  afterAll(async () => {
    try {
      await cleanupTestRows(
        prisma,
        organizations.map((organizationId) => ["piiModelFinancing", { organizationId }]),
      );
    } finally {
      await connection.closeOnce();
    }
  });

  contractCases({
    repository: () => PrismaPiiModelFinancingRepository.create({ prisma }),
    organization: (name) => {
      const organizationId = `organization-${name}-${randomBytes(5).toString("hex")}`;
      organizations.push(organizationId);
      return organizationId;
    },
  });
});
