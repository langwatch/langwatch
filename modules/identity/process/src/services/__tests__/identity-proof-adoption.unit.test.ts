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

  constructor(private readonly heads: InMemoryHeads) {}

  async commit({ command, facts }: { command: IdentityCommand; facts: IdentityFactInput[] }) {
    const { userId, occurredAtMs } = command.data;
    this.heads.fold(userId, facts, occurredAtMs);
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
}: {
  held: IdentifierFact[];
  kept: IdentifierFact[];
  confirmed?: boolean;
  addressHeldByAnother?: boolean;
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
  const ledger = new FoldingLedger(heads);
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
  return { service, ledger, standing, writeLink };
}

const PROVED = "Sam@Acme.com";

describe("given an unconfirmed person identity has taken on, adopted by a proof", () => {
  describe("when a password reset's adoption removed two provider links", () => {
    /** @scenario "A reset's adoption leaves identity serving only the password it set" */
    it("detaches both links and drops their secrets, then verifies the address, keeping the password", async () => {
      const person = await adoptedPerson({
        held: [ownAddress, password, google, github],
        kept: [password],
      });

      const retirement = await person.service.retireWaysIn({
        userId: USER,
        keep: KEEP_PASSWORD,
        provedAddress: PROVED,
      });

      expect({
        retirement,
        standing: await person.standing(),
        commands: person.ledger.commands,
      }).toEqual({
        retirement: { retired: 2, complete: true },
        standing: {
          identifiers: {
            idf_own: "VERIFIED",
            idf_password: "VERIFIED",
            idf_google: "DETACHED",
            idf_github: "DETACHED",
          },
          secrets: ["acc_password"],
        },
        commands: [
          DETACH_IDENTIFIER_COMMAND_TYPE,
          DETACH_IDENTIFIER_COMMAND_TYPE,
          VERIFY_IDENTIFIER_COMMAND_TYPE,
        ],
      });
    });

    /** @scenario "A reset's adoption leaves identity serving only the password it set" */
    it("detaches a link whose account row a fold re-created, from the ids the adoption removed", async () => {
      const person = await adoptedPerson({
        held: [ownAddress, password, google],
        kept: [password, google],
      });

      const retirement = await person.service.retireWaysIn({
        userId: USER,
        keep: KEEP_PASSWORD,
        provedAddress: PROVED,
        removedAccountIds: ["acc_google"],
      });

      expect({ retirement, standing: (await person.standing()).identifiers.idf_google }).toEqual({
        retirement: { retired: 1, complete: true },
        standing: "DETACHED",
      });
    });

    it("keeps the password the reset set though its account row is not projected yet", async () => {
      const person = await adoptedPerson({ held: [ownAddress, password, google], kept: [] });

      await person.service.retireWaysIn({
        userId: USER,
        keep: KEEP_PASSWORD,
        provedAddress: PROVED,
      });

      expect(await person.standing()).toEqual({
        identifiers: { idf_own: "VERIFIED", idf_password: "VERIFIED", idf_google: "DETACHED" },
        secrets: ["acc_password"],
      });
    });

    it("verifies no address the account does not hold", async () => {
      const person = await adoptedPerson({
        held: [ownAddress, password, google],
        kept: [password],
      });

      const retirement = await person.service.retireWaysIn({
        userId: USER,
        keep: KEEP_PASSWORD,
        provedAddress: "someone-else@acme.com",
      });

      expect({ retirement, own: (await person.standing()).identifiers.idf_own }).toEqual({
        retirement: { retired: 1, complete: true },
        own: "ATTACHED",
      });
    });
  });

  describe("when a single sign-on's adoption removed the only verified way in before its link is written", () => {
    /** @scenario "A way in only the link not yet written could replace stays until the link is written" */
    it("leaves the password and its secret, verifies nothing and answers unfinished", async () => {
      const person = await adoptedPerson({ held: [ownAddress, password], kept: [] });

      const retirement = await person.service.retireWaysIn({
        userId: USER,
        keep: KEEP_LINK,
        provedAddress: PROVED,
      });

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
    it("detaches the password once the link is written, and only then verifies the address", async () => {
      const person = await adoptedPerson({ held: [ownAddress, password], kept: [] });
      await person.service.retireWaysIn({ userId: USER, keep: KEEP_LINK, provedAddress: PROVED });
      person.writeLink(vouchingLink);

      const retirement = await person.service.retireWaysIn({
        userId: USER,
        keep: KEEP_LINK,
        provedAddress: PROVED,
      });

      expect({
        retirement,
        standing: await person.standing(),
        commands: person.ledger.commands,
      }).toEqual({
        retirement: { retired: 1, complete: true },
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
      const retire = () =>
        person.service.retireWaysIn({ userId: USER, keep: KEEP_PASSWORD, provedAddress: PROVED });
      await retire();
      const afterFirst = await person.standing();

      const second = await retire();

      expect({ second, standing: await person.standing() }).toEqual({
        second: { retired: 0, complete: true },
        standing: afterFirst,
      });
    });
  });

  describe("when another person holds the proved address", () => {
    /** @scenario "A proved address another person holds stops only its own verification" */
    it("detaches the link, leaves the address unverified and answers finished", async () => {
      const person = await adoptedPerson({
        held: [ownAddress, password, google],
        kept: [password],
        addressHeldByAnother: true,
      });

      const retirement = await person.service.retireWaysIn({
        userId: USER,
        keep: KEEP_PASSWORD,
        provedAddress: PROVED,
      });

      expect({ retirement, standing: await person.standing() }).toEqual({
        retirement: { retired: 1, complete: true },
        standing: {
          identifiers: { idf_own: "ATTACHED", idf_password: "VERIFIED", idf_google: "DETACHED" },
          secrets: ["acc_password"],
        },
      });
    });
  });
});

describe("given a confirmed person identity has taken on, whose account rows match identity's", () => {
  /** @scenario "A confirmed account's ways in are left as they were" */
  it("detaches nothing, drops no secret and states no command", async () => {
    const confirmedAddress = fact({ identifierId: "idf_own" });
    const person = await adoptedPerson({
      held: [confirmedAddress, password, google],
      kept: [password, google],
      confirmed: true,
    });

    const retirement = await person.service.retireWaysIn({
      userId: USER,
      keep: KEEP_PASSWORD,
      provedAddress: PROVED,
    });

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
