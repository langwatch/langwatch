/**
 * @vitest-environment node
 * @see modules/auth/specs/sign-up.feature
 * An opening parked on another opening's row lock re-reads the spent row and loses.
 */
import { randomUUID } from "node:crypto";

import { createLogger } from "@langwatch/observability";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaTenancyGuardService,
} from "@langwatch/prisma-client";
import type { Prisma } from "@langwatch/prisma-client/generated";
import { raceOnOneRow } from "@langwatch/test-harness/row-lock-race";
import { nowInstant } from "@langwatch/time";
import { afterAll, describe, expect, it } from "vitest";

import { PrismaSignUpVerificationTokenRepository } from "../prisma.signup-verification-token.repository.ts";

const databaseUrl = process.env.LANGWATCH_TEST_DATABASE_URL;

describe.skipIf(!databaseUrl)("sign-up confirmation tokens on Postgres", () => {
  const token = `token-${randomUUID()}`;
  const connection = PrismaConnectionService.create({
    guard: PrismaTenancyGuardService.create(),
    logger: createLogger("langwatch:auth:test:signup-token-race"),
  }).connect(
    PrismaConfigService.create().resolve({ databaseUrl: databaseUrl ?? "", log: ["error"] }),
  );
  const prisma = connection.client;

  afterAll(async () => {
    await prisma.verificationToken.deleteMany({ where: { token } });
    await connection.closeOnce();
  });

  /** @scenario "A confirmation link opened twice at the same moment is spent once" */
  it("spends the token for one opening and refuses the one that waited on it", async () => {
    const now = nowInstant();
    const identifier = "identity-signup:sam@acme.test";
    const tokens = PrismaSignUpVerificationTokenRepository.create({ prisma });
    await tokens.issue({ identifier, token, expires: now.add({ hours: 1 }) });
    const open = (tx: Prisma.TransactionClient) =>
      PrismaSignUpVerificationTokenRepository.create({ prisma: tx }).claim({
        token,
        now,
        keepSpentUntil: now.add({ hours: 24 }),
      });

    const openings = await raceOnOneRow({
      prisma,
      table: "VerificationToken",
      first: open,
      second: open,
    });

    expect(openings).toEqual({ first: { claimed: true, identifier }, second: { claimed: false } });
    await expect(tokens.findSpent({ token, now })).resolves.toEqual({ identifier });
  });
});
