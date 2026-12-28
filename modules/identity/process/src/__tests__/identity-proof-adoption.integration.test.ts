/**
 * ADR-220 decision 6 on Postgres, through identity's own ledger store, command handlers, fold and
 * Postgres projection (folded inline): what user's adoption removes from `Account` leaves identity
 * too, and the address is confirmed last. Spec: specs/proof-adoption-retirement.feature
 */
import { createTenantId } from "@langwatch/eventing";
import {
  type AdoptionKeep,
  DETACH_IDENTIFIER_COMMAND_TYPE,
  type DetachIdentifierCommandData,
  VERIFY_IDENTIFIER_COMMAND_TYPE,
  type VerifyIdentifierCommandData,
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

import { DetachIdentifierCommand } from "../eventing/detach-identifier.intent.ts";
import { IdentityLedgerStore } from "../eventing/identity-ledger.store.ts";
import {
  type IdentityEvent,
  IdentityStateFoldProjection,
} from "../eventing/identity-state.projection.ts";
import { VerifyIdentifierCommand } from "../eventing/verify-identifier.intent.ts";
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
const KEEP_PASSWORD: AdoptionKeep = { kind: "password" };

describe.skipIf(!DB_URL)("given a signed-in person identity has taken on, on Postgres", () => {
  const prisma = PrismaConnectionService.create({
    guard: PrismaTenancyGuardService.create(),
    logger: createLogger("langwatch:identity:test:proof-adoption"),
  }).connect(PrismaConfigService.create().resolve({ databaseUrl: DB_URL ?? "", log: ["error"] }))
    .client as PrismaClient;
  const repositories = liveRepositories(prisma);
  const projection = repositories.identityProjection;
  const fold = IdentityStateFoldProjection.create({ store: projection });
  const run = `retire-${nanoid(6)}`;
  const userIds: string[] = [];
  /** One second after the last, so no two ways in tie on when they were attached. */
  let lastAttachedAt = Date.now() - 3_600_000;
  const nextAttachedAt = () => new Date((lastAttachedAt += 1_000));
  const guards = IdentityGuardsService.create({
    heads: repositories.heads,
    users: repositories.users,
    reservations: repositories.reservations,
    identifiers: CryptoIdentifierIdentityService.create(),
  });
  const verify = new VerifyIdentifierCommand(guards);
  const detach = new DetachIdentifierCommand(guards);
  /** The commands the queue ran, in order, with whether the person was confirmed just before. */
  const ran: { command: string; confirmedBefore: boolean | undefined }[] = [];

  const contextOf = (userId: string) => ({ aggregateId: userId, tenantId: createTenantId(userId) });

  /** The worker's fold, inline: the stored state, each event applied, the projection stored. */
  async function foldInline({ userId, events }: { userId: string; events: IdentityEvent[] }) {
    const stored = await projection.get(userId, contextOf(userId));
    let state = stored.kind === "folded" ? stored.projection.state : fold.init();
    for (const event of events) state = fold.apply(state, event);
    const last = events.at(-1);
    let cursor = { acceptedAt: 1, eventId: "seed" };
    if (stored.kind === "folded") cursor = stored.projection.cursor;
    if (last) cursor = { acceptedAt: last.createdAt, eventId: last.id };
    await projection.store(
      {
        state,
        cursor,
        occurredAt: state.LastEventOccurredAt,
        createdAt: state.CreatedAt,
        updatedAt: state.UpdatedAt,
        version: fold.version,
      },
      contextOf(userId),
    );
  }

  /** A replay of what identity already holds: what any later fold for the person projects. */
  const refold = (userId: string) => foldInline({ userId, events: [] });

  const ledger = IdentityLedgerStore.create({
    projectionStore: projection,
    heads: repositories.heads,
    eventing: {
      resolvePipelineCommand: () => {
        throw new Error("the staged sender is supplied directly in this suite");
      },
    },
    stagedSender: async (name) => ({
      send: async (data: unknown) => {
        const { userId } = data as { userId: string };
        const confirmedBefore = (
          await prisma.user.findUnique({ where: { id: userId }, select: { emailVerified: true } })
        )?.emailVerified;
        ran.push({ command: name, confirmedBefore });
        const tenantId = createTenantId(userId);
        const events =
          name === "detachIdentifier"
            ? await detach.handle({
                tenantId,
                aggregateId: userId,
                type: DETACH_IDENTIFIER_COMMAND_TYPE,
                data: data as DetachIdentifierCommandData,
              })
            : await verify.handle({
                tenantId,
                aggregateId: userId,
                type: VERIFY_IDENTIFIER_COMMAND_TYPE,
                data: data as VerifyIdentifierCommandData,
              });
        await foldInline({ userId, events });
      },
    }),
    convergence: { timeoutMs: 2_000, pollMs: 10 },
  });
  const service = IdentityProofAdoptionService.create({
    reads: repositories.backfill,
    heads: repositories.heads,
    identity: IdentityService.create(guards, ledger),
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
    await prisma.identityProjectionCursor.deleteMany({ where: { userId } });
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
        attachedAt: nextAttachedAt(),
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
        attachedAt: nextAttachedAt(),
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
    // Identity's projection takes the person on: its cursor, as the backfill's fold leaves it.
    await refold(userId);
    return { userId, email };
  }

  /** user's `#adoptByProof`, statement for statement, keeping only `kept`; it confirms nothing. */
  async function adoptByProof({
    userId,
    kept,
  }: {
    userId: string;
    kept: { provider: string; providerAccountId?: string };
  }): Promise<string[]> {
    const removed = await prisma.account.findMany({
      where: { userId, NOT: kept },
      select: { id: true },
    });
    await prisma.$transaction([
      prisma.account.deleteMany({ where: { userId, NOT: kept } }),
      prisma.passkey.deleteMany({ where: { userId } }),
      prisma.twoFactor.deleteMany({ where: { userId } }),
      prisma.user.update({ where: { id: userId }, data: { twoFactorEnabled: false } }),
    ]);
    return removed.map((account) => account.id);
  }

  const confirmed = async (userId: string) =>
    (await prisma.user.findUnique({ where: { id: userId }, select: { emailVerified: true } }))
      ?.emailVerified;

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

    const beforeLink = await service.retireWaysIn({
      userId,
      keep: KEEP_LINK,
    });
    const confirmedBeforeLink = await confirmed(userId);
    await holdWayIn({ userId, email, name: "sso", ...VOUCHING });
    // The arrival adopts the still unconfirmed account again: the fold re-created the stranded row.
    const removed = await adoptByProof({ userId, kept: VOUCHING });
    const afterLink = await service.retireWaysIn({
      userId,
      keep: KEEP_LINK,
      removedAccountIds: removed,
    });
    const servedAfter = await served(userId);
    const confirmedBeforeVerify = await confirmed(userId);
    // The arrival's last step, once its second ending held: verifying confirms the address.
    await service.verifyProvedAddress({ userId, provedAddress: email });
    const again = await service.retireWaysIn({ userId, keep: KEEP_LINK });

    expect({
      beforeLink,
      confirmedBeforeLink,
      removed,
      afterLink,
      servedAfter,
      confirmedBeforeVerify,
      confirmedAfter: await confirmed(userId),
      again,
      servedAgain: await served(userId),
    }).toEqual({
      beforeLink: { retired: 1, complete: false },
      confirmedBeforeLink: false,
      removed: [`${userId}-github`],
      afterLink: { retired: 1, complete: true },
      servedAfter: [{ providerId: VOUCHING.provider, password: null }],
      confirmedBeforeVerify: false,
      confirmedAfter: true,
      again: { retired: 0, complete: true },
      servedAgain: servedAfter,
    });
  });

  /** @scenario "On Postgres a person's sign-in methods are read oldest first" */
  it("reads the ways in by when they were attached, whatever order they were written in", async () => {
    const { userId } = await takenOnPerson({ confirmed: false });
    // Two attached at the same moment, before all the others: those two are read by id.
    for (const name of ["first-b", "first-a"]) {
      await prisma.identifier.create({
        data: {
          id: `${userId}-${name}`,
          userId,
          provider: "passkey",
          state: "DETACHED",
          attachedAt: new Date(0),
        },
      });
    }

    const { identifiers } = await repositories.heads.findHeads({ userId });

    expect(Object.keys(identifiers)).toEqual([
      `${userId}-first-a`,
      `${userId}-first-b`,
      `${userId}-address`,
      `${userId}-password-idf`,
      `${userId}-github-idf`,
    ]);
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

    const retirement = await service.retireWaysIn({
      userId,
      keep: KEEP_PASSWORD,
    });

    expect({ retirement, served: await served(userId) }).toEqual({
      retirement: { retired: 1, complete: true },
      served: [{ providerId: "credential", password: "reset-hash" }],
    });
  });

  /** @scenario "On Postgres identity's read serves no pre-proof password or link after an adoption" */
  it("leaves a confirmed person's password and link served as they were", async () => {
    const { userId } = await takenOnPerson({ confirmed: true });

    const retirement = await service.retireWaysIn({
      userId,
      keep: KEEP_PASSWORD,
    });

    expect({ retirement, served: await served(userId) }).toEqual({
      retirement: { retired: 0, complete: true },
      served: [
        { providerId: "credential", password: "pre-proof-hash" },
        { providerId: "github", password: null },
      ],
    });
  });

  /** @scenario "A removal stays unfinished across retries until its queued identifier is retired" */
  it("answers unfinished while a removed account's credential row waits for its identifier", async () => {
    const { userId } = await takenOnPerson({ confirmed: false });
    // An account write whose identifier was still queued: identity wrote its credential row, the
    // legacy write its account row, and the adoption removed that row before the fold landed.
    await prisma.accountCredential.create({
      data: { id: `${userId}-queued`, userId, provider: "github", password: null },
    });
    await adoptByProof({ userId, kept: { provider: "credential" } });

    const retirement = await service.retireWaysIn({ userId, keep: KEEP_PASSWORD });

    expect({ retirement, confirmed: await confirmed(userId) }).toEqual({
      retirement: { retired: 1, complete: false },
      confirmed: false,
    });
  });

  /** @scenario "A removal stays unfinished across retries until its queued identifier is retired" */
  it("drops a day-old credential row whose account never had an identifier, and finishes on the retry", async () => {
    const { userId } = await takenOnPerson({ confirmed: false });
    // The backfill carried a credential for an account it never gave an identifier.
    const yielded = `${userId}-yielded`;
    const dayAgo = new Date(Date.now() - 86_400_000);
    await prisma.account.create({
      data: { id: yielded, userId, type: "oauth", provider: "google", providerAccountId: yielded },
    });
    await prisma.accountCredential.create({
      data: { id: yielded, userId, provider: "google", createdAt: dayAgo, updatedAt: dayAgo },
    });
    const removed = await adoptByProof({ userId, kept: { provider: "credential" } });

    await service.retireWaysIn({ userId, keep: KEEP_PASSWORD, removedAccountIds: removed });
    const retried = await service.retireWaysIn({ userId, keep: KEEP_PASSWORD });

    expect({
      retried,
      yieldedCredential: await prisma.accountCredential.count({ where: { id: yielded } }),
    }).toEqual({ retried: { retired: 0, complete: true }, yieldedCredential: 0 });
  });

  /** @scenario "On Postgres an interrupted retirement leaves the account unconfirmed, and the retry finishes it" */
  it("keeps the account unconfirmed through a fold that re-creates the link's row, and the retry detaches it before confirming", async () => {
    const { userId, email } = await takenOnPerson({ confirmed: false });
    const githubAccount = `${userId}-github`;
    // The reset's adoption commits; its retirement stops before detaching anything.
    await adoptByProof({ userId, kept: { provider: "credential" } });
    await refold(userId);
    const afterInterruption = {
      confirmed: await confirmed(userId),
      githubRow: (await prisma.account.count({ where: { id: githubAccount } })) === 1,
    };

    // The next reset adopts again, a fold lands meanwhile, then identity is asked again.
    const removed = await adoptByProof({ userId, kept: { provider: "credential" } });
    await refold(userId);
    ran.length = 0;
    const retirement = await service.retireWaysIn({
      userId,
      keep: KEEP_PASSWORD,
      removedAccountIds: removed,
    });
    const confirmedAfterRetirement = await confirmed(userId);
    await service.verifyProvedAddress({ userId, provedAddress: email });

    expect({
      afterInterruption,
      removed,
      retirement,
      confirmedAfterRetirement,
      ran,
      githubRow: await prisma.account.count({ where: { id: githubAccount } }),
      served: (await served(userId)).map((way) => way.providerId),
      confirmed: await confirmed(userId),
    }).toEqual({
      afterInterruption: { confirmed: false, githubRow: true },
      removed: [githubAccount],
      retirement: { retired: 1, complete: true },
      confirmedAfterRetirement: false,
      ran: [
        { command: "detachIdentifier", confirmedBefore: false },
        { command: "verifyIdentifier", confirmedBefore: false },
      ],
      githubRow: 0,
      served: ["credential"],
      confirmed: true,
    });
  });
});
