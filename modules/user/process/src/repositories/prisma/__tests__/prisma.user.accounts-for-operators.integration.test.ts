/**
 * @vitest-environment node
 * An operator's install-wide reads of accounts, against a real Postgres: by company domain
 * (the domain and its subdomains, both spellings) and by creation time.
 * Spec: modules/staff-access/specs/staff-access-lease.feature
 */
import { randomUUID } from "node:crypto";

import { createLogger } from "@langwatch/observability";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaTenancyGuardService,
  type PrismaConnection,
} from "@langwatch/prisma-client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { PrismaUserRepository } from "../prisma.user.repository.ts";

const databaseUrl = process.env.LANGWATCH_TEST_DATABASE_URL ?? process.env.DATABASE_URL;
const RUN = `ops-${randomUUID()}`;
const ACME = `${RUN}.acme.example`;
const IDN_ASCII = `${RUN}.xn--bcher-kva.example`;
const IDN_UNICODE = `${RUN}.bücher.example`;

describe.skipIf(!databaseUrl)("given accounts on several company domains", () => {
  let connection: PrismaConnection | undefined;
  const ids: Record<string, string> = {};

  function openClient() {
    if (!connection) throw new Error("The connection is not open");
    return connection.client;
  }

  async function mint({ key, email, createdAt }: { key: string; email: string; createdAt: Date }) {
    const row = await openClient().user.create({
      data: { name: `${key} ${RUN}`, email, createdAt },
    });
    ids[key] = row.id;
  }

  beforeAll(async () => {
    if (!databaseUrl) throw new Error("Test database URL is required");
    connection = PrismaConnectionService.create({
      guard: PrismaTenancyGuardService.create(),
      logger: createLogger("langwatch:user-operator-reads:test"),
    }).connect(PrismaConfigService.create().resolve({ databaseUrl, log: ["error"] }));
    const at = (minutes: number) => new Date(Date.UTC(2031, 0, 1, 0, minutes));
    await mint({ key: "exact", email: `Ada@${ACME.toUpperCase()}`, createdAt: at(1) });
    await mint({ key: "sub", email: `bo@team.${ACME}`, createdAt: at(2) });
    await mint({ key: "lookalike", email: `cy@not${ACME}`, createdAt: at(3) });
    await mint({ key: "suffixed", email: `di@${ACME}.org`, createdAt: at(4) });
    await mint({ key: "ascii", email: `ed@${IDN_ASCII}`, createdAt: at(5) });
    await mint({ key: "unicode", email: `flo@shop.${IDN_UNICODE}`, createdAt: at(6) });
  });

  afterAll(async () => {
    if (!connection) return;
    try {
      await connection.client.user.deleteMany({ where: { name: { contains: RUN } } });
    } finally {
      await connection.closeOnce();
    }
  });

  describe("when a domain is read", () => {
    it("finds the domain and its subdomains, oldest first, and no look-alike", async () => {
      const users = PrismaUserRepository.create({ prisma: openClient() });

      const found = await users.findAccountsOnDomain({ domains: [ACME], limit: 10 });

      expect(found.map((row) => row.id)).toEqual([ids["exact"], ids["sub"]]);
    });

    it("matches both spellings of an international domain and respects the limit", async () => {
      const users = PrismaUserRepository.create({ prisma: openClient() });
      const domains = [IDN_ASCII, IDN_UNICODE];

      const all = await users.findAccountsOnDomain({ domains, limit: 10 });
      const one = await users.findAccountsOnDomain({ domains, limit: 1 });

      expect(all.map((row) => row.id)).toEqual([ids["ascii"], ids["unicode"]]);
      expect(one.map((row) => row.id)).toEqual([ids["ascii"]]);
    });
  });

  describe("when accounts are read by creation time", () => {
    it("returns those created since, newest first, up to the limit", async () => {
      const users = PrismaUserRepository.create({ prisma: openClient() });
      const since = Date.UTC(2031, 0, 1, 0, 3);
      const mine = new Set(Object.values(ids));

      // The read is install-wide: another run sharing the database may add rows, so only this
      // run's are compared, and the limit is checked on its own.
      const found = await users.findCreatedSince({ since, limit: 500 });
      const one = await users.findCreatedSince({ since, limit: 1 });

      expect(found.map((row) => row.id).filter((id) => mine.has(id))).toEqual([
        ids["unicode"],
        ids["ascii"],
        ids["suffixed"],
        ids["lookalike"],
      ]);
      expect(one).toHaveLength(1);
    });
  });
});
