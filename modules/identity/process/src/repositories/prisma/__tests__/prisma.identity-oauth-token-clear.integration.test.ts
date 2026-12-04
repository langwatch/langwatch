/**
 * @vitest-environment node
 * @see modules/identity/specs/oauth-tokens-not-stored.feature
 *
 * The clear-stored-oauth-tokens step's SQL against Postgres.
 */
import { createLogger } from "@langwatch/observability";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaTenancyGuardService,
} from "@langwatch/prisma-client";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
import { nanoid } from "nanoid";
import { afterAll, describe, expect, it } from "vitest";

import { IdentityOAuthTokenClearService } from "../../../services/identity-oauth-token-clear.service.ts";
import { PrismaIdentityMigrationRepository } from "../prisma.identity-migration.repository.ts";

const DB_URL = process.env.LANGWATCH_TEST_DATABASE_URL;
const ns = `oauthclear-${nanoid(8)}`;
const USER = `${ns}-user`;
const UPDATED_AT = new Date("2026-11-01T09:00:00.000Z");

/** Thrown to roll a test's transaction back, so the fleet-wide clear never commits. */
class RolledBack extends Error {}

type Transaction = Parameters<Parameters<PrismaClient["$transaction"]>[0]>[0];

describe.skipIf(!DB_URL)("clearing stored OAuth tokens over Postgres", () => {
  const connection = PrismaConnectionService.create({
    guard: PrismaTenancyGuardService.create(),
    logger: createLogger("langwatch:identity:test:oauth-token-clear"),
  }).connect(PrismaConfigService.create().resolve({ databaseUrl: DB_URL ?? "", log: ["error"] }));
  const prisma = connection.client;
  const ids = {
    google: `${ns}-google`,
    password: `${ns}-password`,
    credential: `${ns}-credential`,
  };

  async function seed(tx: Transaction) {
    await tx.user.create({ data: { id: USER, email: `${USER}@acme.com` } });
    await tx.account.createMany({
      data: [
        {
          id: ids.google,
          userId: USER,
          provider: "google",
          providerAccountId: `${ns}-g-123`,
          scope: "openid email",
          access_token: "ya29.access",
          refresh_token: "1//refresh",
          id_token: "eyJ.id.token",
          updatedAt: UPDATED_AT,
        },
        {
          id: ids.password,
          userId: USER,
          type: "credential",
          provider: "credential",
          providerAccountId: USER,
          password: "$2a$10$hash",
          updatedAt: UPDATED_AT,
        },
      ],
    });
    await tx.accountCredential.create({
      data: {
        id: ids.credential,
        userId: USER,
        provider: "google",
        accessToken: "ya29.access",
        refreshToken: "1//refresh",
        idToken: "eyJ.id.token",
        scope: "openid email",
        updatedAt: UPDATED_AT,
      },
    });
  }

  /**
   * The step clears every row in the database, so each test seeds and runs it inside a
   * transaction that is rolled back: suites sharing the test database never see its writes.
   */
  async function inRolledBackTransaction(body: (tx: Transaction) => Promise<void>) {
    await expect(
      prisma.$transaction(
        async (tx) => {
          await seed(tx);
          await body(tx);
          throw new RolledBack();
        },
        { timeout: 60_000 },
      ),
    ).rejects.toBeInstanceOf(RolledBack);
  }

  const run = (tx: Transaction, dryRun: boolean) =>
    IdentityOAuthTokenClearService.create({
      migration: PrismaIdentityMigrationRepository.create(tx),
    }).clearStoredTokens({
      dryRun,
      signal: new AbortController().signal,
      resumeFrom: { clearedAccountRows: 0, clearedCredentialRows: 0 },
      onPage: async () => undefined,
    });

  afterAll(() => prisma.$disconnect());

  /** @scenario "The background step clears the tokens older releases stored" */
  it("nulls every token and leaves the rest of each row as it was", async () => {
    await inRolledBackTransaction(async (tx) => {
      const report = await run(tx, false);

      const accounts = await tx.account.findMany({
        where: { userId: USER },
        orderBy: { id: "asc" },
      });
      const [credential] = await tx.accountCredential.findMany({ where: { userId: USER } });
      expect(accounts).toHaveLength(2);
      for (const row of accounts) {
        expect([row.access_token, row.refresh_token, row.id_token]).toEqual([null, null, null]);
        expect(row.updatedAt).toEqual(UPDATED_AT);
      }
      expect(accounts.find((row) => row.id === ids.google)).toMatchObject({
        providerAccountId: `${ns}-g-123`,
        scope: "openid email",
      });
      expect(accounts.find((row) => row.id === ids.password)?.password).toBe("$2a$10$hash");
      expect(credential).toMatchObject({
        accessToken: null,
        refreshToken: null,
        idToken: null,
        scope: "openid email",
        updatedAt: UPDATED_AT,
      });
      // The shared test database may hold other suites' rows, so the totals are a floor.
      expect(Object.keys(report).toSorted()).toEqual([
        "clearedAccountRows",
        "clearedCredentialRows",
      ]);
      expect(Math.min(...Object.values(report))).toBeGreaterThanOrEqual(1);
    });
  });

  /** @scenario "A dry run of the step counts the rows and writes nothing" */
  it("counts the rows holding tokens and writes nothing", async () => {
    await inRolledBackTransaction(async (tx) => {
      const report = await run(tx, true);

      expect(Object.keys(report).toSorted()).toEqual([
        "wouldClearAccountRows",
        "wouldClearCredentialRows",
      ]);
      expect(Math.min(...Object.values(report))).toBeGreaterThanOrEqual(1);
      const google = await tx.account.findUnique({ where: { id: ids.google } });
      const credential = await tx.accountCredential.findUnique({
        where: { id: ids.credential },
      });
      expect(google?.access_token).toBe("ya29.access");
      expect(credential?.idToken).toBe("eyJ.id.token");
    });
  });
});
