/**
 * ADR-220 decision 6, identity's half, over the real identifier service, guards and fold: what a
 * proof's adoption removed from the account rows is retired from identity's tables, which Better
 * Auth reads for a person identity has taken on. Spec: proof-adoption-retirement.feature
 */
import {
  type AdoptionKeep,
  DETACH_IDENTIFIER_COMMAND_TYPE,
  type IdentifierFact,
  type IdentityCommand,
  type IdentityFactInput,
  VERIFY_IDENTIFIER_COMMAND_TYPE,
} from "@langwatch/identity-contract";
import { describe, expect, it } from "vitest";

import { fact, InMemoryHeads, T0, USER } from "../../__tests__/support/in-memory-heads.ts";
import { InMemoryReservations } from "../../__tests__/support/in-memory-reservations.ts";
import { InMemoryUsers } from "../../__tests__/support/in-memory-users.ts";
import type { BackfillAccountRow } from "../../repositories/identity-backfill.repository.ts";
import { MemoryIdentitySecretCarryRepository } from "../../repositories/memory/memory.identity-secret-carry.repository.ts";
import { MemoryIdentityBackfillRepository } from "../../repositories/memory/memory.identity-user.repositories.ts";
import { MemoryIdentityStore } from "../../repositories/memory/memory.identity.store.ts";
import type { IdentityLedger } from "../../rules/identity-ledger.rules.ts";
import { CryptoIdentifierIdentityService } from "../crypto-identifier-identity.service.ts";
import { IdentityGuardsService } from "../identity-guards.service.ts";
import { IdentityProofAdoptionService } from "../identity-proof-adoption.service.ts";
import { IdentitySecretCarryService } from "../identity-secret-carry.service.ts";
import { IdentityService } from "../identity.service.ts";

const OTHER_USER = "user_bea";
const ownAddress = fact({ identifierId: "idf_own", state: "ATTACHED", verifiedAtMs: null });
const password = fact({
  identifierId: "idf_password",
  provider: "credential",
  providerId: "credential",
  providerAccountId: USER,
  accountId: "acc_password",
});
const google = fact({
  identifierId: "idf_google",
  provider: "google",
  providerId: "google",
  providerAccountId: "google-123",
  accountId: "acc_google",
});
const github = fact({
  identifierId: "idf_github",
  provider: "github",
  providerId: "github",
  providerAccountId: "github-9",
  accountId: "acc_github",
});
const vouchingLink = fact({
  identifierId: "idf_sso",
  provider: "oidc",
  providerId: "local_ssoc_acme",
  providerAccountId: "owner-at-the-idp",
  accountId: "acc_sso",
});
const KEEP_PASSWORD: AdoptionKeep = { kind: "password" };
const KEEP_LINK: AdoptionKeep = {
  kind: "link",
  providerId: "local_ssoc_acme",
  providerAccountId: "owner-at-the-idp",
};

/** The account row user's adoption kept, as the shared `Account` table holds it. */
const accountRowOf = (head: IdentifierFact): BackfillAccountRow => ({
  id: head.accountId ?? "",
  provider: head.providerId ?? head.provider,
  issuer: null,
  providerAccountId: head.providerAccountId ?? USER,
  createdAtMs: T0,
});

/** Folds each command into the heads the guards read, noting each command's type in order. */
class FoldingLedger implements IdentityLedger {
  readonly commands: string[] = [];

  /** `folds: false` is a fold that has not landed when the ceremony's wait gives up. */
  constructor(
    private readonly heads: InMemoryHeads,
    private readonly folds = true,
  ) {}

  async commit({ command, facts }: { command: IdentityCommand; facts: IdentityFactInput[] }) {
    const { userId, occurredAtMs } = command.data;
    if (this.folds) this.heads.fold(userId, facts, occurredAtMs);
    this.commands.push(command.type);
    return facts.map((stated) => ({ ...stated, occurredAt: occurredAtMs }));
  }
}

/**
 * A person identity has taken on, as the adoption left them: `User` still unconfirmed (it is
 * confirmed last), `Account` holding only `kept`, identity's heads and carried secrets still
 * holding everything set before the proof.
 */
async function adoptedPerson({
  held,
  kept,
  confirmed = false,
  addressHeldByAnother = false,
  folds = true,
  queued = [],
  carried = [],
}: {
  held: IdentifierFact[];
  kept: IdentifierFact[];
  confirmed?: boolean;
  addressHeldByAnother?: boolean;
  folds?: boolean;
  /** Accounts whose credential identity wrote while their identifier is still queued. */
  queued?: string[];
  /** Accounts whose credential the backfill carried a day ago though they never had a head. */
  carried?: string[];
}) {
  const store = MemoryIdentityStore.create();
  store.users.set(USER, {
    id: USER,
    email: "sam@acme.com",
    emailVerified: confirmed,
    createdAtMs: T0,
    userHashKey: "sam-hash-key",
    lastLoginAtMs: T0,
    payload: {},
  });
  store.accounts.set(USER, kept.map(accountRowOf));
  store.finalizedUsers.add(USER);
  const heads = new InMemoryHeads();
  heads.heads.set(USER, {
    userId: USER,
    identifiers: Object.fromEntries(held.map((head) => [head.identifierId, head])),
  });
  const reservations = new InMemoryReservations();
  if (addressHeldByAnother) {
    // Another person proved the address first and holds its lock.
    reservations.held.set("sam@acme.com", {
      normalizedValue: "sam@acme.com",
      userId: OTHER_USER,
      identifierId: "idf_bea",
      commandId: "cmd_bea",
    });
  }
  const credentials = MemoryIdentitySecretCarryRepository.create();
  for (const head of held) {
    if (head.accountId === null) continue;
    await credentials.insertCredentialIfMissing({
      accountId: head.accountId,
      userId: USER,
      providerId: head.providerId ?? head.provider,
      secrets: head.provider === "credential" ? { password: "pre-proof-hash" } : {},
      createdAtMs: T0,
      updatedAtMs: T0,
    });
  }
  for (const [accountId, createdAtMs] of [
    ...queued.map((id) => [id, T0] as const),
    ...carried.map((id) => [id, T0 - 86_400_000] as const),
  ]) {
    await credentials.insertCredentialIfMissing({
      accountId,
      userId: USER,
      providerId: "github",
      secrets: {},
      createdAtMs,
      updatedAtMs: createdAtMs,
    });
  }
  const ledger = new FoldingLedger(heads, folds);
  const service = IdentityProofAdoptionService.create({
    reads: MemoryIdentityBackfillRepository.create(store),
    heads,
    identity: IdentityService.create(
      IdentityGuardsService.create({
        heads,
        users: new InMemoryUsers(),
        reservations,
        identifiers: CryptoIdentifierIdentityService.create(),
      }),
      ledger,
    ),
    secrets: IdentitySecretCarryService.create(credentials),
    now: () => T0 + 60_000,
  });
  const standing = async () => ({
    identifiers: Object.fromEntries(
      Object.values((await heads.findHeads({ userId: USER })).identifiers).map((head) => [
        head.identifierId,
        head.state,
      ]),
    ),
    secrets: (await credentials.findAccountSecretPairs({ userId: USER }))
      .map((pair) => pair.accountId)
      .toSorted(),
  });
  /** The link the sign-in writes after the arrival's first retirement, as identity attaches it. */
  const writeLink = (link: IdentifierFact) => {
    const current = heads.heads.get(USER);
    heads.heads.set(USER, {
      userId: USER,
      identifiers: { ...current?.identifiers, [link.identifierId]: link },
    });
    store.accounts.set(USER, [...(store.accounts.get(USER) ?? []), accountRowOf(link)]);
  };
  /** A queued identifier the projection lands late: its head, with no account row. */
  const projectLate = (head: IdentifierFact) => {
    const current = heads.heads.get(USER);
    heads.heads.set(USER, {
      userId: USER,
      identifiers: { ...current?.identifiers, [head.identifierId]: head },
    });
  };
  return { service, ledger, standing, writeLink, projectLate };
}

const PROVED = "Sam@Acme.com";

describe("given an unconfirmed person identity has taken on, adopted by a proof", () => {
  describe("when a password reset's adoption removed two provider links", () => {
    /** @scenario "A reset's adoption leaves identity serving only the password it set" */
    it("detaches both links and drops their secrets, keeping the password and verifying nothing", async () => {
      const person = await adoptedPerson({
        held: [ownAddress, password, google, github],
        kept: [password],
      });

      const retirement = await person.service.retireWaysIn({ userId: USER, keep: KEEP_PASSWORD });

      expect({
        retirement,
        standing: await person.standing(),
        commands: person.ledger.commands,
      }).toEqual({
        retirement: { retired: 2, complete: true },
        standing: {
          identifiers: {
            idf_own: "ATTACHED",
            idf_password: "VERIFIED",
            idf_google: "DETACHED",
            idf_github: "DETACHED",
          },
          secrets: ["acc_password"],
        },
        commands: [DETACH_IDENTIFIER_COMMAND_TYPE, DETACH_IDENTIFIER_COMMAND_TYPE],
      });
    });

    /** @scenario "A retirement retires every live link but the kept one, whatever the account rows say" */
    it("detaches a link whose account row a delayed projection re-created, with no removed ids", async () => {
      const person = await adoptedPerson({
        held: [ownAddress, password, google],
        kept: [password, google],
      });

      const retirement = await person.service.retireWaysIn({ userId: USER, keep: KEEP_PASSWORD });

      expect({ retirement, google: (await person.standing()).identifiers.idf_google }).toEqual({
        retirement: { retired: 1, complete: true },
        google: "DETACHED",
      });
    });

    it("keeps the password the reset set though its account row is not projected yet", async () => {
      const person = await adoptedPerson({ held: [ownAddress, password, google], kept: [] });

      await person.service.retireWaysIn({ userId: USER, keep: KEEP_PASSWORD });

      expect(await person.standing()).toEqual({
        identifiers: { idf_own: "ATTACHED", idf_password: "VERIFIED", idf_google: "DETACHED" },
        secrets: ["acc_password"],
      });
    });
  });

  describe("when the adoption removed an account identity has no identifier for yet", () => {
    /** @scenario "A retirement is unfinished while a removed account may still gain a live identifier" */
    it("answers unfinished, so the account stays unconfirmed for the next proof", async () => {
      const person = await adoptedPerson({ held: [ownAddress, password], kept: [password] });

      const retirement = await person.service.retireWaysIn({
        userId: USER,
        keep: KEEP_PASSWORD,
        removedAccountIds: ["acc_not_projected_yet"],
      });

      expect(retirement).toEqual({ retired: 0, complete: false });
    });

    it("answers finished for a person identity has not taken on, whose rows user removed", async () => {
      const person = await adoptedPerson({ held: [], kept: [] });

      const retirement = await person.service.retireWaysIn({
        userId: USER,
        keep: KEEP_PASSWORD,
        removedAccountIds: ["acc_github"],
      });

      expect(retirement).toEqual({ retired: 0, complete: true });
    });
  });

  describe("when a retry no longer names a removed account whose identifier is still queued", () => {
    const queuedLink = fact({
      identifierId: "idf_queued",
      provider: "github",
      providerId: "github",
      providerAccountId: "github-queued",
      accountId: "acc_queued",
    });

    /** @scenario "A removal stays unfinished across retries until its queued identifier is retired" */
    it("answers unfinished while the removed account's credential waits for its identifier, then retires it", async () => {
      const person = await adoptedPerson({
        held: [ownAddress, password],
        kept: [password],
        queued: ["acc_queued"],
      });

      // The retry's adoption removed nothing more, so it names no removed account.
      const waiting = await person.service.retireWaysIn({ userId: USER, keep: KEEP_PASSWORD });
      person.projectLate(queuedLink);
      const landed = await person.service.retireWaysIn({ userId: USER, keep: KEEP_PASSWORD });

      expect({ waiting, landed, standing: await person.standing() }).toEqual({
        waiting: { retired: 0, complete: false },
        landed: { retired: 1, complete: true },
        standing: {
          identifiers: { idf_own: "ATTACHED", idf_password: "VERIFIED", idf_queued: "DETACHED" },
          secrets: ["acc_password"],
        },
      });
    });
  });

  describe("when the adoption removed an account the backfill carried a credential for but never headed", () => {
    /** @scenario "A removal stays unfinished across retries until its queued identifier is retired" */
    it("drops that credential, as no identifier can still land for it, and finishes", async () => {
      const person = await adoptedPerson({
        held: [ownAddress, password],
        kept: [password],
        carried: ["acc_yielded_google"],
      });

      const first = await person.service.retireWaysIn({
        userId: USER,
        keep: KEEP_PASSWORD,
        removedAccountIds: ["acc_yielded_google"],
      });
      const retried = await person.service.retireWaysIn({ userId: USER, keep: KEEP_PASSWORD });
      await person.service.verifyProvedAddress({ userId: USER, provedAddress: PROVED });

      expect({ first, retried, standing: await person.standing() }).toEqual({
        first: { retired: 0, complete: true },
        retried: { retired: 0, complete: true },
        standing: {
          identifiers: { idf_own: "VERIFIED", idf_password: "VERIFIED" },
          secrets: ["acc_password"],
        },
      });
    });
  });

  describe("when the projection does not show a detach by the time the wait gives up", () => {
    /** @scenario "A retirement is unfinished until the projection shows every detach" */
    it("answers unfinished", async () => {
      const person = await adoptedPerson({
        held: [ownAddress, password, google],
        kept: [password],
        folds: false,
      });

      const retirement = await person.service.retireWaysIn({ userId: USER, keep: KEEP_PASSWORD });

      expect(retirement).toEqual({ retired: 1, complete: false });
    });
  });

  describe("when a single sign-on's adoption removed the only verified way in before its link is written", () => {
    /** @scenario "A way in only the link not yet written could replace stays until the link is written" */
    it("leaves the password and its secret, verifies nothing and answers unfinished", async () => {
      const person = await adoptedPerson({ held: [ownAddress, password], kept: [] });

      const retirement = await person.service.retireWaysIn({ userId: USER, keep: KEEP_LINK });

      expect({
        retirement,
        standing: await person.standing(),
        commands: person.ledger.commands,
      }).toEqual({
        retirement: { retired: 0, complete: false },
        standing: {
          identifiers: { idf_own: "ATTACHED", idf_password: "VERIFIED" },
          secrets: ["acc_password"],
        },
        commands: [],
      });
    });

    /** @scenario "A way in only the link not yet written could replace stays until the link is written" */
    it("detaches the password once the link is written, and the address is verified only when asked last", async () => {
      const person = await adoptedPerson({ held: [ownAddress, password], kept: [] });
      await person.service.retireWaysIn({ userId: USER, keep: KEEP_LINK });
      person.writeLink(vouchingLink);

      const retirement = await person.service.retireWaysIn({ userId: USER, keep: KEEP_LINK });
      const afterRetirement = (await person.standing()).identifiers.idf_own;
      await person.service.verifyProvedAddress({ userId: USER, provedAddress: PROVED });

      expect({
        retirement,
        afterRetirement,
        standing: await person.standing(),
        commands: person.ledger.commands,
      }).toEqual({
        retirement: { retired: 1, complete: true },
        afterRetirement: "ATTACHED",
        standing: {
          identifiers: { idf_own: "VERIFIED", idf_password: "DETACHED", idf_sso: "VERIFIED" },
          secrets: [],
        },
        commands: [DETACH_IDENTIFIER_COMMAND_TYPE, VERIFY_IDENTIFIER_COMMAND_TYPE],
      });
    });
  });

  describe("when the same retirement runs twice", () => {
    /** @scenario "Retiring twice leaves the same end state" */
    it("detaches nothing more the second time and leaves the person as the first run did", async () => {
      const person = await adoptedPerson({
        held: [ownAddress, password, google],
        kept: [password],
      });
      const retire = () => person.service.retireWaysIn({ userId: USER, keep: KEEP_PASSWORD });
      await retire();
      const afterFirst = await person.standing();

      const second = await retire();

      expect({ second, standing: await person.standing() }).toEqual({
        second: { retired: 0, complete: true },
        standing: afterFirst,
      });
    });
  });
});

describe("given the last step of an adoption, verifying the proved address", () => {
  /** @scenario "The proved address is verified only as the adoption's last step" */
  it("verifies the address the account holds, case aside", async () => {
    const person = await adoptedPerson({ held: [ownAddress, password], kept: [password] });

    await person.service.verifyProvedAddress({ userId: USER, provedAddress: PROVED });

    expect((await person.standing()).identifiers.idf_own).toBe("VERIFIED");
  });

  it("verifies no address the account does not hold", async () => {
    const person = await adoptedPerson({ held: [ownAddress, password], kept: [password] });

    await person.service.verifyProvedAddress({
      userId: USER,
      provedAddress: "someone-else@acme.com",
    });

    expect((await person.standing()).identifiers.idf_own).toBe("ATTACHED");
  });

  /** @scenario "A proved address another person holds stops only its own verification" */
  it("leaves the address unverified, without throwing, when another person holds it", async () => {
    const person = await adoptedPerson({
      held: [ownAddress, password],
      kept: [password],
      addressHeldByAnother: true,
    });

    await person.service.verifyProvedAddress({ userId: USER, provedAddress: PROVED });

    expect((await person.standing()).identifiers.idf_own).toBe("ATTACHED");
  });
});

describe("given a confirmed person identity has taken on", () => {
  /** @scenario "A confirmed account's ways in are left as they were" */
  it("detaches nothing, drops no secret and states no command, whatever the account rows say", async () => {
    const confirmedAddress = fact({ identifierId: "idf_own" });
    const person = await adoptedPerson({
      held: [confirmedAddress, password, google],
      kept: [],
      confirmed: true,
    });

    const retirement = await person.service.retireWaysIn({ userId: USER, keep: KEEP_PASSWORD });

    expect({
      retirement,
      standing: await person.standing(),
      commands: person.ledger.commands,
    }).toEqual({
      retirement: { retired: 0, complete: true },
      standing: {
        identifiers: { idf_own: "VERIFIED", idf_password: "VERIFIED", idf_google: "VERIFIED" },
        secrets: ["acc_google", "acc_password"],
      },
      commands: [],
    });
  });
});
