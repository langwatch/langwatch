/**
 * ADR-220 decision 6 on Postgres: Better Auth reads a taken-on person's ways in from identity's
 * tables, so what user's adoption removes from `Account` must leave them too. The guards are real;
 * a small fold applies their facts. Spec: modules/identity/specs/proof-adoption-retirement.feature
 */
import {
  type AdoptionKeep,
  IDENTIFIER_DETACHED_EVENT_TYPE,
  IDENTIFIER_VERIFIED_EVENT_TYPE,
  type IdentityCommand,
  type IdentityFactInput,
  identifierProviderFor,
} from "@langwatch/identity-contract";
import { createLogger } from "@langwatch/observability";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaTenancyGuardService,
} from "@langwatch/prisma-client";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
import { nanoid } from "nanoid";
import { afterAll, describe, expect, it } from "vitest";

import type { IdentityLedger } from "../rules/identity-ledger.rules.ts";
import { CryptoIdentifierIdentityService } from "../services/crypto-identifier-identity.service.ts";
import { IdentityGuardsService } from "../services/identity-guards.service.ts";
import { IdentityProofAdoptionService } from "../services/identity-proof-adoption.service.ts";
import { IdentitySecretCarryService } from "../services/identity-secret-carry.service.ts";
import { IdentityService } from "../services/identity.service.ts";
import { liveRepositories } from "./support/live-repositories.ts";

const DB_URL = process.env.LANGWATCH_TEST_DATABASE_URL;
const VOUCHING = { provider: "local_ssoc_acme", providerAccountId: "owner-at-the-idp" };
const KEEP_LINK: AdoptionKeep = {
  kind: "link",
  providerId: VOUCHING.provider,
  providerAccountId: VOUCHING.providerAccountId,
};

/** The identity fold's effect on the identifier rows, for the two facts a retirement states. */
class IdentifierRowsLedger implements IdentityLedger {
  constructor(private readonly prisma: PrismaClient) {}

  async commit({ command, facts }: { command: IdentityCommand; facts: IdentityFactInput[] }) {
    const at = new Date(command.data.occurredAtMs);
    for (const stated of facts) {
      const { identifierId } = stated.data as { identifierId: string };
      if (stated.type === IDENTIFIER_VERIFIED_EVENT_TYPE) {
        await this.prisma.identifier.update({
          where: { id: identifierId },
          data: { state: "VERIFIED", verifiedAt: at },
        });
      }
      if (stated.type === IDENTIFIER_DETACHED_EVENT_TYPE) {
        await this.prisma.identifier.update({
          where: { id: identifierId },
          data: { state: "DETACHED", detachedAt: at },
        });
      }
    }
    return facts.map((stated) => ({ ...stated, occurredAt: command.data.occurredAtMs }));
  }
}

describe.skipIf(!DB_URL)("given a signed-in person identity has taken on, on Postgres", () => {
  const prisma = PrismaConnectionService.create({
    guard: PrismaTenancyGuardService.create(),
    logger: createLogger("langwatch:identity:test:proof-adoption"),
  }).connect(PrismaConfigService.create().resolve({ databaseUrl: DB_URL ?? "", log: ["error"] }))
    .client as PrismaClient;
  const repositories = liveRepositories(prisma);
  const run = `retire-${nanoid(6)}`;
  const userIds: string[] = [];
  const service = IdentityProofAdoptionService.create({
    reads: repositories.backfill,
    heads: repositories.heads,
    identity: IdentityService.create(
      IdentityGuardsService.create({
        heads: repositories.heads,
        users: repositories.users,
        reservations: repositories.reservations,
        identifiers: CryptoIdentifierIdentityService.create(),
      }),
      new IdentifierRowsLedger(prisma),
    ),
    secrets: IdentitySecretCarryService.create(repositories.secretCarry),
    now: () => Date.now(),
  });

  afterAll(async () => {
    const userId = { in: userIds };
    await prisma.identifierReservation.deleteMany({ where: { userId } });
    await prisma.identifier.deleteMany({ where: { userId } });
    await prisma.accountCredential.deleteMany({ where: { userId } });
    await prisma.account.deleteMany({ where: { userId } });
    await prisma.identitySignInSwitch.deleteMany({ where: { userId } });
    await prisma.user.deleteMany({ where: { id: userId } });
    await prisma.$disconnect();
  });

  /** One way in as identity took it on: its `Account` row, carried secret and identifier. */
  async function holdWayIn({
    userId,
    email,
    name,
    provider,
    providerAccountId,
    password = null,
  }: {
    userId: string;
    email: string;
    name: string;
    provider: string;
    providerAccountId: string;
    password?: string | null;
  }) {
    const id = `${userId}-${name}`;
    const type = provider === "credential" ? "credential" : "oauth";
    await prisma.account.create({
      data: { id, userId, type, provider, providerAccountId, password },
    });
    await prisma.accountCredential.create({ data: { id, userId, provider, password } });
    await prisma.identifier.create({
      data: {
        id: `${id}-idf`,
        userId,
        provider: identifierProviderFor(provider),
        providerId: provider,
        value: email,
        accountId: id,
        providerAccountId,
        state: "VERIFIED",
        attachedAt: new Date(),
      },
    });
  }

  /** A person who signed up with a password and linked GitHub, signed in, and was taken on. */
  async function takenOnPerson({ confirmed }: { confirmed: boolean }) {
    // Identifier values are stored normalized; nanoid's capitals would not be.
    const email = `${run}-${userIds.length}@acme.test`.toLowerCase();
    const user = await prisma.user.create({
      data: { email, emailVerified: confirmed, lastLoginAt: new Date() },
    });
    userIds.push(user.id);
    await prisma.identifier.create({
      data: {
        id: `${user.id}-address`,
        userId: user.id,
        provider: "email",
        value: email,
        state: confirmed ? "VERIFIED" : "ATTACHED",
        attachedAt: new Date(),
      },
    });
    const userId = user.id;
    await holdWayIn({
      userId,
      email,
      name: "password",
      provider: "credential",
      providerAccountId: userId,
      password: "pre-proof-hash",
    });
    await holdWayIn({
      userId,
      email,
      name: "github",
      provider: "github",
      providerAccountId: `gh-${userId}`,
    });
    await repositories.latch.recordFinalized({ userId, report: null });
    return { userId, email };
  }

  /** user's `#adoptByProof`, statement for statement, keeping only `kept`. */
  async function adoptByProof({
    userId,
    kept,
  }: {
    userId: string;
    kept: { provider: string; providerAccountId?: string };
  }) {
    await prisma.$transaction([
      prisma.account.deleteMany({ where: { userId, NOT: kept } }),
      prisma.passkey.deleteMany({ where: { userId } }),
      prisma.twoFactor.deleteMany({ where: { userId } }),
      prisma.user.update({
        where: { id: userId },
        data: { emailVerified: true, signupConfirmationPending: false, twoFactorEnabled: false },
      }),
    ]);
  }

  /** What Better Auth's account reads get for this person: provider and secret. */
  async function served(userId: string) {
    const rows = await repositories.accounts.findByUser({ userId });
    return rows
      .map((row) => ({ providerId: row.providerId, password: row.password }))
      .toSorted((left, right) => left.providerId.localeCompare(right.providerId));
  }

  /** @scenario "On Postgres identity's read serves no pre-proof password or link after an adoption" */
  it("serves only the vouching link once a single sign-on adopted the account and the link is written", async () => {
    const { userId, email } = await takenOnPerson({ confirmed: false });
    await adoptByProof({ userId, kept: VOUCHING });

    const retired = await service.retireWaysIn({ userId, keep: KEEP_LINK });
    await holdWayIn({ userId, email, name: "sso", ...VOUCHING });
    const afterFirst = await served(userId);
    const second = await service.retireWaysIn({ userId, keep: KEEP_LINK });

    expect({ retired, afterFirst, second, afterSecond: await served(userId) }).toEqual({
      retired: 2,
      afterFirst: [{ providerId: VOUCHING.provider, password: null }],
      second: 0,
      afterSecond: afterFirst,
    });
  });

  /** @scenario "On Postgres identity's read serves no pre-proof password or link after an adoption" */
  it("serves only the password a reset set once the reset adopted the account", async () => {
    const { userId } = await takenOnPerson({ confirmed: false });
    const credentialId = `${userId}-password`;
    // The reset's own write, through identity's branch: the carried secret and its mirror.
    await prisma.accountCredential.update({
      where: { id: credentialId },
      data: { password: "reset-hash" },
    });
    await prisma.account.update({ where: { id: credentialId }, data: { password: "reset-hash" } });
    await adoptByProof({ userId, kept: { provider: "credential" } });

    const retired = await service.retireWaysIn({ userId, keep: { kind: "password" } });

    expect({ retired, served: await served(userId) }).toEqual({
      retired: 1,
      served: [{ providerId: "credential", password: "reset-hash" }],
    });
  });

  /** @scenario "On Postgres identity's read serves no pre-proof password or link after an adoption" */
  it("leaves a confirmed person's password and link served as they were", async () => {
    const { userId } = await takenOnPerson({ confirmed: true });

    const retired = await service.retireWaysIn({ userId, keep: { kind: "password" } });

    expect({ retired, served: await served(userId) }).toEqual({
      retired: 0,
      served: [
        { providerId: "credential", password: "pre-proof-hash" },
        { providerId: "github", password: null },
      ],
    });
  });
});
