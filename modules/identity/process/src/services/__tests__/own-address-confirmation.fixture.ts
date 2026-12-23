/**
 * Confirm in place (ADR-220 decision 7) over the real identifier service, PKCE ceremony, guards
 * and fold; heads, ceremony records and mail are in memory. Shared by the own-address suites.
 */
import type { AuditLogApi } from "@langwatch/audit-log-contract";
import type { AuthApi } from "@langwatch/auth-contract";
import type {
  IdentifierFact,
  IdentityCommand,
  IdentityFactInput,
} from "@langwatch/identity-contract";
import { memoryRateLimiter } from "@langwatch/test-harness";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { UserApi } from "@langwatch/user-contract";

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
import { VerificationCeremonyService } from "../verification-ceremony.service.ts";

export const OTHER_USER = "user_bea";
export const MINUTE_MS = 60 * 1000;
const VERIFIER: Record<string, string> = { [USER]: "s".repeat(43), [OTHER_USER]: "b".repeat(43) };
export const passwordAccount: BackfillAccountRow = {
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

export const ownAddress = fact({
  identifierId: "idf_own",
  state: "ATTACHED",
  verifiedAtMs: null,
  identifierHash: "hmac:own",
});
export const password = fact({
  identifierId: "idf_password",
  provider: "credential",
  providerId: "credential",
  accountId: "acc_password",
  identifierHash: "hmac:password",
});
export const google = fact({
  identifierId: "idf_google",
  provider: "google",
  providerId: "google",
  providerAccountId: "google-123",
  accountId: "acc_google",
  identifierHash: "hmac:google",
});
export const passkey = fact({
  identifierId: "idf_passkey",
  provider: "passkey",
  value: null,
  domain: null,
  identifierHash: "hmac:passkey",
});

/** What the legacy rows and identity's heads hold when a suite starts. */
interface LegacyState {
  held: IdentifierFact[];
  others: IdentifierFact[];
  accountAddress: { email: string; confirmed: boolean } | null;
  /** Whether identity has taken this person's history on (the backfill's latch). */
  latched: boolean;
  /** An operator held the person back from identity's sign-in. */
  pinned: boolean;
  lastLoginAtMs: number | null;
}

/** The legacy rows the backfill reads (an account with a password) and the person's heads. */
function seedLegacyState({
  held,
  others,
  accountAddress,
  latched,
  pinned,
  lastLoginAtMs,
}: LegacyState) {
  const store = MemoryIdentityStore.create();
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
  return { store, heads };
}

/** The adoption a confirmed link asks for: the real backfill over the same store and identity. */
function requestedAdoption({
  store,
  users,
  identity,
  latch,
  latchCache,
}: {
  store: MemoryIdentityStore;
  users: InMemoryUsers;
  identity: IdentityService;
  latch: MemoryIdentityLatchRepository;
  latchCache: CachedIdentityLatchService;
}) {
  return IdentityRequestedAdoptionService.create({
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
}

/** The real identifier service, ceremony, guards and fold over the seeded state. */
function composeIdentifiers({
  store,
  heads,
  accountAddress,
  now,
}: {
  store: MemoryIdentityStore;
  heads: InMemoryHeads;
  accountAddress: LegacyState["accountAddress"];
  now: () => number;
}) {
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
    now,
  });
  const isLatched = latchCache.gate();
  const adoption = requestedAdoption({ store, users, identity, latch, latchCache });
  const ceremony = VerificationCeremonyService.create({
    store: records,
    heads,
    identity,
    deps: { isLatched, latchCache, now },
  });
  // Another api process over the same tables: its latch answers are held by its own cache.
  const elsewhereCache = CachedIdentityLatchService.create({
    repository: latch,
    ttlMs: IDENTITY_LATCH_CACHE_TTL_MS,
    maxUsers: 10,
    now,
  });
  const elsewhere = {
    isLatched: elsewhereCache.gate(),
    ceremony: VerificationCeremonyService.create({
      store: records,
      heads,
      identity,
      deps: { isLatched: elsewhereCache.gate(), latchCache: elsewhereCache, now },
    }),
  };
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
    now,
  });
  return { service, ceremony, elsewhere, latch, ledger, mail, records };
}

export function harness({
  held,
  others = [],
  accountAddress = { email: "sam@acme.com", confirmed: false },
  latched = true,
  pinned = false,
  lastLoginAtMs = T0 - 60 * MINUTE_MS,
}: Pick<LegacyState, "held"> & Partial<LegacyState>) {
  let nowMs = T0;
  const now = () => nowMs;
  const legacy = { held, others, accountAddress, latched, pinned, lastLoginAtMs };
  const { store, heads } = seedLegacyState(legacy);
  const { service, ceremony, elsewhere, latch, ledger, mail, records } = composeIdentifiers({
    store,
    heads,
    accountAddress,
    now,
  });

  const ask = ({ userId = USER, email = "sam@acme.com" } = {}) =>
    service.sendOwnAddressConfirmation({
      userId,
      email,
      codeChallenge: s256Challenge(VERIFIER[userId] ?? ""),
    });
  /** Opening the link: the signed-in person's session completes the mailed ceremony. */
  const openOn =
    (on: VerificationCeremonyService) =>
    ({ link, by = USER }: { link: (typeof mail.sent)[number]; by?: string }) =>
      on.completeEmailVerification({
        userId: by,
        identifierId: link.identifierId,
        verificationId: link.verificationId,
        token: link.token,
        codeVerifier: VERIFIER[link.identifierId === "idf_bea" ? OTHER_USER : USER] ?? "",
      });
  const open = openOn(ceremony);
  /** The same link opened on another api process, and what that process reads of the person. */
  const openElsewhere = openOn(elsewhere.ceremony);
  const readElsewhere = () => elsewhere.isLatched({ userId: USER });
  const identifiersOf = (userId = USER) => structuredClone(heads.heads.get(userId)?.identifiers);
  const advance = (ms: number) => {
    nowMs += ms;
  };

  const takenOn = () => latch.isFinalized({ userId: USER });

  return {
    ask,
    open,
    openElsewhere,
    readElsewhere,
    mail,
    records,
    ledger,
    identifiersOf,
    advance,
    takenOn,
    now,
  };
}
