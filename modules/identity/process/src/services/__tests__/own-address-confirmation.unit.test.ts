import type { AuditLogApi } from "@langwatch/audit-log-contract";
import type { AuthApi } from "@langwatch/auth-contract";
import type {
  IdentifierFact,
  IdentityCommand,
  IdentityFactInput,
} from "@langwatch/identity-contract";
import { IDENTIFIER_VERIFIED_EVENT_TYPE } from "@langwatch/identity-contract";
import { memoryRateLimiter } from "@langwatch/test-harness";
/**
 * @vitest-environment node
 * Confirm in place (ADR-220 decision 7) over the real identifier service, PKCE ceremony, guards
 * and fold; heads, ceremony records and mail are in memory. `User.emailVerified` follows a
 * VERIFIED own address through the projection (prisma.identity-projection.repository.ts).
 */
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { UserApi } from "@langwatch/user-contract";
import { describe, expect, it } from "vitest";

import { fact, InMemoryHeads, T0, USER } from "../../__tests__/support/in-memory-heads.ts";
import { InMemoryReservations } from "../../__tests__/support/in-memory-reservations.ts";
import { InMemoryUsers } from "../../__tests__/support/in-memory-users.ts";
import { MemoryAddressConfirmationMailChannel } from "../../channels/memory/memory.address-confirmation-mail.channel.ts";
import type { BackfillAccountRow } from "../../repositories/identity-backfill.repository.ts";
import { MemoryIdentityLatchRepository } from "../../repositories/memory/memory.identity-latch.repository.ts";
import { MemoryIdentitySecretCarryRepository } from "../../repositories/memory/memory.identity-secret-carry.repository.ts";
import {
  MemoryIdentityBackfillRepository,
  MemoryIdentityVerificationRepository,
} from "../../repositories/memory/memory.identity-user.repositories.ts";
import { MemoryIdentityStore } from "../../repositories/memory/memory.identity.store.ts";
import type { IdentityLedger } from "../../rules/identity-ledger.rules.ts";
import { s256Challenge } from "../../rules/pkce.rules.ts";
import { AccountIdentifiersService } from "../account-identifiers.service.ts";
import { CryptoIdentifierIdentityService } from "../crypto-identifier-identity.service.ts";
import { IdentityBackfillPlanService } from "../identity-backfill-plan.service.ts";
import { IdentityBackfillService } from "../identity-backfill.service.ts";
import { IdentityGuardsService } from "../identity-guards.service.ts";
import { IdentityRequestedAdoptionService } from "../identity-requested-adoption.service.ts";
import { IdentitySecretCarryService } from "../identity-secret-carry.service.ts";
import { IdentityService } from "../identity.service.ts";
import {
  CachedIdentityLatchService,
  IDENTITY_LATCH_CACHE_TTL_MS,
} from "../per-subject-cached-latch.service.ts";
import {
  IDENTITY_VERIFICATION_TTL_MS,
  VerificationCeremonyService,
} from "../verification-ceremony.service.ts";

const OTHER_USER = "user_bea";
const MINUTE_MS = 60 * 1000;
const VERIFIER: Record<string, string> = { [USER]: "s".repeat(43), [OTHER_USER]: "b".repeat(43) };
const passwordAccount: BackfillAccountRow = {
  id: "acc_password",
  provider: "credential",
  issuer: null,
  providerAccountId: USER,
  createdAtMs: T0 - 60 * MINUTE_MS,
};

/** Folds into the heads and the identifier rows the backfill proves against: one table in prod. */
class FoldingLedger implements IdentityLedger {
  readonly appended: string[] = [];

  constructor(
    private readonly heads: InMemoryHeads,
    private readonly store: MemoryIdentityStore,
  ) {}

  async commit({ command, facts }: { command: IdentityCommand; facts: IdentityFactInput[] }) {
    const { userId, occurredAtMs } = command.data;
    this.appended.push(...facts.map((stated) => stated.type));
    this.heads.fold(userId, facts, occurredAtMs);
    const identifiers = Object.values((await this.heads.findHeads({ userId })).identifiers);
    this.store.backfillIdentifiers.set(
      userId,
      identifiers.map(({ identifierId, provider, value, accountId, state }) => ({
        id: identifierId,
        provider,
        value,
        accountId,
        state,
      })),
    );
    return facts.map((stated) => ({ ...stated, occurredAt: occurredAtMs }));
  }
}

const ownAddress = fact({
  identifierId: "idf_own",
  state: "ATTACHED",
  verifiedAtMs: null,
  identifierHash: "hmac:own",
});
const password = fact({
  identifierId: "idf_password",
  provider: "credential",
  providerId: "credential",
  accountId: "acc_password",
  identifierHash: "hmac:password",
});
const google = fact({
  identifierId: "idf_google",
  provider: "google",
  providerId: "google",
  providerAccountId: "google-123",
  accountId: "acc_google",
  identifierHash: "hmac:google",
});
const passkey = fact({
  identifierId: "idf_passkey",
  provider: "passkey",
  value: null,
  domain: null,
  identifierHash: "hmac:passkey",
});

function harness({
  held,
  others = [],
  accountAddress = { email: "sam@acme.com", confirmed: false },
  latched = true,
  pinned = false,
  lastLoginAtMs = T0 - 60 * MINUTE_MS,
}: {
  held: IdentifierFact[];
  others?: IdentifierFact[];
  accountAddress?: { email: string; confirmed: boolean } | null;
  /** Whether identity has taken this person's history on (the backfill's latch). */
  latched?: boolean;
  /** An operator held the person back from identity's sign-in. */
  pinned?: boolean;
  lastLoginAtMs?: number | null;
}) {
  let nowMs = T0;
  const store = MemoryIdentityStore.create();
  // The legacy rows the backfill reads: an account with a password.
  store.users.set(USER, {
    id: USER,
    email: accountAddress?.email ?? null,
    emailVerified: accountAddress?.confirmed ?? false,
    createdAtMs: T0 - 120 * MINUTE_MS,
    userHashKey: "sam-hash-key",
    lastLoginAtMs,
    payload: {},
  });
  store.accounts.set(USER, [passwordAccount]);
  if (latched) store.finalizedUsers.add(USER);
  if (pinned) store.pinnedUsers.add(USER);
  const heads = new InMemoryHeads();
  heads.heads.set(USER, {
    userId: USER,
    identifiers: Object.fromEntries(held.map((head) => [head.identifierId, head])),
  });
  if (others.length > 0) {
    store.finalizedUsers.add(OTHER_USER);
    heads.heads.set(OTHER_USER, {
      userId: OTHER_USER,
      identifiers: Object.fromEntries(others.map((head) => [head.identifierId, head])),
    });
  }
  const ledger = new FoldingLedger(heads, store);
  const users = new InMemoryUsers();
  const identity = IdentityService.create(
    IdentityGuardsService.create({
      heads,
      users,
      reservations: new InMemoryReservations(),
      identifiers: CryptoIdentifierIdentityService.create(),
    }),
    ledger,
  );
  const records = MemoryIdentityVerificationRepository.create(store);
  const latch = MemoryIdentityLatchRepository.create(store);
  const latchCache = CachedIdentityLatchService.create({
    repository: latch,
    ttlMs: IDENTITY_LATCH_CACHE_TTL_MS,
    maxUsers: 10,
    now: () => nowMs,
  });
  const isLatched = latchCache.gate();
  const adoption = IdentityRequestedAdoptionService.create({
    backfill: IdentityBackfillService.create({
      reads: MemoryIdentityBackfillRepository.create(store),
      users,
      identity,
      secrets: IdentitySecretCarryService.create(MemoryIdentitySecretCarryRepository.create()),
      plan: IdentityBackfillPlanService.create(CryptoIdentifierIdentityService.create()),
      userApi: createApiFixture<Pick<UserApi, "updateEmail">>({}),
      auditLog: createApiFixture<Pick<AuditLogApi, "record">>({}),
    }),
    latch,
    latchCache,
  });
  const ceremony = VerificationCeremonyService.create({
    store: records,
    heads,
    identity,
    deps: { isLatched, now: () => nowMs },
  });
  const mail = MemoryAddressConfirmationMailChannel.create();
  const service = AccountIdentifiersService.create({
    heads,
    identity,
    ceremony,
    mail,
    rateLimiter: memoryRateLimiter(),
    sessions: createApiFixture<Pick<AuthApi, "listBrowserSessions">>({}),
    accountAddress: async ({ userId }) => (userId === USER ? accountAddress : null),
    hasMailDelivery: async () => true,
    isLatched,
    adoption,
    now: () => nowMs,
  });

  const ask = ({ userId = USER, email = "sam@acme.com" } = {}) =>
    service.sendOwnAddressConfirmation({
      userId,
      email,
      codeChallenge: s256Challenge(VERIFIER[userId] ?? ""),
    });
  /** Opening the link: the signed-in person's session completes the mailed ceremony. */
  const open = ({ link, by = USER }: { link: (typeof mail.sent)[number]; by?: string }) =>
    ceremony.completeEmailVerification({
      userId: by,
      identifierId: link.identifierId,
      verificationId: link.verificationId,
      token: link.token,
      codeVerifier: VERIFIER[link.identifierId === "idf_bea" ? OTHER_USER : USER] ?? "",
    });
  const identifiersOf = (userId = USER) => structuredClone(heads.heads.get(userId)?.identifiers);
  const advance = (ms: number) => {
    nowMs += ms;
  };

  const takenOn = () => latch.isFinalized({ userId: USER });

  return { ask, open, mail, records, ledger, identifiersOf, advance, takenOn, now: () => nowMs };
}

describe("confirming one's own address in place", () => {
  describe("given a person signed in to an account whose address is unconfirmed", () => {
    describe("when they ask for a confirmation link", () => {
      /** @scenario "A signed-in unconfirmed person can ask for a confirmation link" */
      it("mails a link that lasts fifteen minutes to their own address", async () => {
        const { ask, mail, records, now } = harness({ held: [ownAddress, password] });

        await ask();

        const record = await records.getByIdentifierId({ identifierId: "idf_own" });
        expect({
          sent: mail.sent.map(({ email, identifierId }) => ({ email, identifierId })),
          lifetimeMinutes: (record.expiresAtMs - now()) / MINUTE_MS,
        }).toEqual({
          sent: [{ email: "sam@acme.com", identifierId: "idf_own" }],
          lifetimeMinutes: 15,
        });
      });
    });
  });

  describe("given a signed-in unconfirmed account with a password, a social sign-in and a passkey", () => {
    describe("when they open the link mailed while they were signed in", () => {
      /** @scenario "Opening the link confirms the address in place and keeps every sign-in method" */
      it("confirms the address, keeps every way in and appends nothing but the verification", async () => {
        const { ask, open, mail, ledger, identifiersOf } = harness({
          held: [ownAddress, password, google, passkey],
        });
        await ask();
        const before = identifiersOf();

        await open({ link: mail.sent[0]! });

        const after = identifiersOf();
        expect({
          own: after?.idf_own?.state,
          ways: [after?.idf_password, after?.idf_google, after?.idf_passkey],
          appended: ledger.appended,
        }).toEqual({
          own: "VERIFIED",
          ways: [before?.idf_password, before?.idf_google, before?.idf_passkey],
          appended: [IDENTIFIER_VERIFIED_EVENT_TYPE],
        });
      });
    });

    describe("when they open the same link twice", () => {
      /** @scenario "Opening the same confirmation link twice leaves the same confirmed account" */
      it("leaves the account exactly as the first opening did", async () => {
        const { ask, open, mail, ledger, identifiersOf } = harness({
          held: [ownAddress, password, passkey],
        });
        await ask();
        await open({ link: mail.sent[0]! });
        const afterFirst = identifiersOf();

        const second = await open({ link: mail.sent[0]! }).then(
          () => "accepted",
          (error: { code?: string }) => error.code,
        );

        expect({ second, identifiers: identifiersOf(), appended: ledger.appended }).toEqual({
          second: "identity_verification_invalid",
          identifiers: afterFirst,
          appended: [IDENTIFIER_VERIFIED_EVENT_TYPE],
        });
      });
    });
  });

  describe("given a confirmation link mailed more than one hour ago", () => {
    describe("when the person opens it", () => {
      /** @scenario "An expired confirmation link is refused and confirms nothing" */
      it("refuses it as expired and leaves the address unconfirmed", async () => {
        const { ask, open, mail, identifiersOf, advance } = harness({ held: [ownAddress] });
        await ask();
        advance(61 * MINUTE_MS);

        await expect(open({ link: mail.sent[0]! })).rejects.toMatchObject({
          code: "identity_verification_expired",
        });
        expect(identifiersOf()?.idf_own?.state).toBe("ATTACHED");
        expect(61 * MINUTE_MS).toBeGreaterThan(IDENTITY_VERIFICATION_TTL_MS);
      });
    });
  });

  describe("given a live confirmation link mailed to a different person's address", () => {
    describe("when the signed-in person opens that link", () => {
      /** @scenario "A confirmation link minted for another person's address is refused and confirms nothing" */
      it("refuses it, even with that person's verifier, and changes neither account", async () => {
        const { ask, open, mail, identifiersOf } = harness({
          held: [ownAddress],
          others: [
            fact({
              identifierId: "idf_bea",
              userId: OTHER_USER,
              value: "bea@acme.com",
              state: "ATTACHED",
              verifiedAtMs: null,
              identifierHash: "hmac:bea",
            }),
          ],
        });
        await ask({ userId: OTHER_USER, email: "bea@acme.com" });

        await expect(open({ link: mail.sent[0]!, by: USER })).rejects.toMatchObject({
          code: "identity_verification_invalid",
        });
        expect([
          identifiersOf()?.idf_own?.state,
          identifiersOf(OTHER_USER)?.idf_bea?.state,
        ]).toEqual(["ATTACHED", "ATTACHED"]);
      });
    });
  });

  describe("given a signed-in unconfirmed person whose address carries no confirmation record", () => {
    describe("when they ask for a link and open it", () => {
      /** @scenario "A signed-in unconfirmed person whose address carries no confirmation record is mailed a link all the same" */
      it("attaches the address unverified, mails it, and the link confirms it keeping the social sign-in", async () => {
        const { ask, open, mail, identifiersOf } = harness({ held: [google] });

        const { identifierId } = await ask();
        await open({ link: mail.sent[0]! });

        const after = identifiersOf();
        expect({
          mailedTo: mail.sent.map(({ email }) => email),
          own: { provider: after?.[identifierId]?.provider, state: after?.[identifierId]?.state },
          google: after?.idf_google,
        }).toEqual({
          mailedTo: ["sam@acme.com"],
          own: { provider: "email", state: "VERIFIED" },
          google,
        });
      });
    });

    describe("when the account's address is already confirmed on the account row", () => {
      it("attaches nothing and says it is not awaiting confirmation", async () => {
        const { ask, mail, ledger } = harness({
          held: [google],
          accountAddress: { email: "sam@acme.com", confirmed: true },
        });

        await expect(ask()).rejects.toMatchObject({ code: "identity_identifier_not_verifiable" });
        expect({ mailed: mail.sent.length, appended: ledger.appended }).toEqual({
          mailed: 0,
          appended: [],
        });
      });
    });

    describe("when the address asked for is not the account's own", () => {
      it("attaches nothing and says the address was not found", async () => {
        const { ask, mail, ledger } = harness({ held: [google] });

        await expect(ask({ email: "someone@else.test" })).rejects.toMatchObject({
          code: "identity_identifier_not_found",
        });
        expect({ mailed: mail.sent.length, appended: ledger.appended }).toEqual({
          mailed: 0,
          appended: [],
        });
      });
    });
  });

  describe("given a person signed in with a password whose history identity has not taken on", () => {
    describe("when they ask for a link and open it", () => {
      /** @scenario "A signed-in unconfirmed person whose history identity has not taken on yet is mailed a link that works" */
      it("takes them on first, mails their own address, and the link confirms it keeping the password", async () => {
        const { ask, open, mail, identifiersOf, takenOn } = harness({ held: [], latched: false });

        const { identifierId } = await ask();
        await open({ link: mail.sent[0]! });

        const after = Object.values(identifiersOf() ?? {});
        const own = after.find((head) => head.identifierId === identifierId);
        expect({
          takenOn: await takenOn(),
          mailedTo: mail.sent.map(({ email }) => email),
          own: { provider: own?.provider, state: own?.state },
          password: after.find((head) => head.accountId === passwordAccount.id)?.detachedAtMs,
        }).toEqual({
          takenOn: true,
          mailedTo: ["sam@acme.com"],
          own: { provider: "email", state: "VERIFIED" },
          password: null,
        });
      });
    });

    describe("when an operator has held them back from identity's sign-in", () => {
      /** @scenario "Asking for a link does not take on a person an operator has held back from identity" */
      it("mails nothing, leaves them off identity and says the address was not found", async () => {
        const { ask, mail, takenOn } = harness({ held: [], latched: false, pinned: true });

        await expect(ask()).rejects.toMatchObject({ code: "identity_identifier_not_found" });
        expect({ mailed: mail.sent.length, takenOn: await takenOn() }).toEqual({
          mailed: 0,
          takenOn: false,
        });
      });
    });

    describe("when the account was never signed into", () => {
      it("keeps the backfill's hold: writes nothing, mails nothing and says not found", async () => {
        const { ask, mail, ledger, takenOn } = harness({
          held: [],
          latched: false,
          lastLoginAtMs: null,
        });

        await expect(ask()).rejects.toMatchObject({ code: "identity_identifier_not_found" });
        expect({
          mailed: mail.sent.length,
          appended: ledger.appended,
          takenOn: await takenOn(),
        }).toEqual({ mailed: 0, appended: [], takenOn: false });
      });
    });
  });
});
