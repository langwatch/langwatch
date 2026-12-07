/**
 * ADR-220 decision 6, identity's half, over the real identifier service, guards and fold: what a
 * proof's adoption removed from the account rows is retired from identity's tables, which Better
 * Auth reads for a person identity has taken on. Spec: proof-adoption-retirement.feature
 */
import type {
  AdoptionKeep,
  IdentifierFact,
  IdentityCommand,
  IdentityFactInput,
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

/** Folds each command into the heads the guards read, noting how many verified ways remain. */
class FoldingLedger implements IdentityLedger {
  readonly verifiedAfterEachCommit: number[] = [];

  constructor(private readonly heads: InMemoryHeads) {}

  async commit({ command, facts }: { command: IdentityCommand; facts: IdentityFactInput[] }) {
    const { userId, occurredAtMs } = command.data;
    this.heads.fold(userId, facts, occurredAtMs);
    const identifiers = Object.values((await this.heads.findHeads({ userId })).identifiers);
    this.verifiedAfterEachCommit.push(
      identifiers.filter((head) => head.state === "VERIFIED" || head.state === "PRIMARY").length,
    );
    return facts.map((stated) => ({ ...stated, occurredAt: occurredAtMs }));
  }
}

/**
 * A person identity has taken on, as the adoption left them: `User` confirmed, `Account` holding
 * only `kept`, identity's heads and carried secrets still holding everything set before the proof.
 */
async function adoptedPerson({
  held,
  kept,
  confirmed = true,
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
  return { service, ledger, standing };
}

describe("given an unconfirmed person identity has taken on, adopted by a proof", () => {
  describe("when a password reset's adoption removed two provider links", () => {
    /** @scenario "A reset's adoption leaves identity serving only the password it set" */
    it("detaches both links and drops their secrets, keeping the password", async () => {
      const person = await adoptedPerson({
        held: [ownAddress, password, google, github],
        kept: [password],
      });

      const retired = await person.service.retireWaysIn({ userId: USER, keep: KEEP_PASSWORD });

      expect({ retired, standing: await person.standing() }).toEqual({
        retired: 2,
        standing: {
          identifiers: {
            idf_own: "VERIFIED",
            idf_password: "VERIFIED",
            idf_google: "DETACHED",
            idf_github: "DETACHED",
          },
          secrets: ["acc_password"],
        },
      });
    });

    /** @scenario "A reset's adoption leaves identity serving only the password it set" */
    it("detaches a link whose account row a fold re-created, from the ids the adoption removed", async () => {
      const person = await adoptedPerson({
        held: [ownAddress, password, google],
        kept: [password, google],
      });

      const retired = await person.service.retireWaysIn({
        userId: USER,
        keep: KEEP_PASSWORD,
        removedAccountIds: ["acc_google"],
      });

      expect({ retired, standing: (await person.standing()).identifiers.idf_google }).toEqual({
        retired: 1,
        standing: "DETACHED",
      });
    });

    it("keeps the password the reset set though its account row is not projected yet", async () => {
      const person = await adoptedPerson({ held: [ownAddress, password, google], kept: [] });

      await person.service.retireWaysIn({ userId: USER, keep: KEEP_PASSWORD });

      expect(await person.standing()).toEqual({
        identifiers: { idf_own: "VERIFIED", idf_password: "VERIFIED", idf_google: "DETACHED" },
        secrets: ["acc_password"],
      });
    });
  });

  describe("when a single sign-on's adoption removed the only verified way in before its link is written", () => {
    /** @scenario "An SSO link's adoption retires the password before the link is written, never stranding the person" */
    it("verifies the proved address first, then detaches the password and drops its secret", async () => {
      const person = await adoptedPerson({ held: [ownAddress, password], kept: [] });

      const retired = await person.service.retireWaysIn({ userId: USER, keep: KEEP_LINK });

      expect({
        retired,
        standing: await person.standing(),
        verifiedAfterEachCommit: person.ledger.verifiedAfterEachCommit,
      }).toEqual({
        retired: 1,
        standing: { identifiers: { idf_own: "VERIFIED", idf_password: "DETACHED" }, secrets: [] },
        verifiedAfterEachCommit: [2, 1],
      });
    });

    it("keeps the link the sign-in wrote though its account row is not projected yet", async () => {
      const person = await adoptedPerson({ held: [ownAddress, password, vouchingLink], kept: [] });

      await person.service.retireWaysIn({ userId: USER, keep: KEEP_LINK });

      expect(await person.standing()).toEqual({
        identifiers: { idf_own: "VERIFIED", idf_password: "DETACHED", idf_sso: "VERIFIED" },
        secrets: ["acc_sso"],
      });
    });
  });

  describe("when the same retirement runs twice", () => {
    /** @scenario "Retiring twice leaves the same end state" */
    it("detaches nothing more the second time and leaves the person as the first run did", async () => {
      const person = await adoptedPerson({
        held: [ownAddress, password, google],
        kept: [],
      });
      await person.service.retireWaysIn({ userId: USER, keep: KEEP_LINK });
      const afterFirst = await person.standing();

      const second = await person.service.retireWaysIn({ userId: USER, keep: KEEP_LINK });

      expect({ second, standing: await person.standing() }).toEqual({
        second: 0,
        standing: afterFirst,
      });
    });
  });

  describe("when the proved address cannot be established because another person holds it", () => {
    /** @scenario "Identity refuses rather than strand a person, and leaves the pre-proof way untouched" */
    it("throws the detach guard's refusal and leaves the password and its secret as they were", async () => {
      const person = await adoptedPerson({
        held: [ownAddress, password],
        kept: [],
        addressHeldByAnother: true,
      });

      await expect(
        person.service.retireWaysIn({ userId: USER, keep: KEEP_LINK }),
      ).rejects.toMatchObject({ code: "identity_detach_strands_user" });

      expect(await person.standing()).toEqual({
        identifiers: { idf_own: "ATTACHED", idf_password: "VERIFIED" },
        secrets: ["acc_password"],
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
    });

    const retired = await person.service.retireWaysIn({ userId: USER, keep: KEEP_PASSWORD });

    expect({
      retired,
      standing: await person.standing(),
      commits: person.ledger.verifiedAfterEachCommit,
    }).toEqual({
      retired: 0,
      standing: {
        identifiers: { idf_own: "VERIFIED", idf_password: "VERIFIED", idf_google: "VERIFIED" },
        secrets: ["acc_google", "acc_password"],
      },
      commits: [],
    });
  });
});
