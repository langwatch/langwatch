import {
  type AttachIdentifierCommandData,
  arrivalStateForProvider,
  type BackfillIdentifierRow,
  type DetachIdentifierCommandData,
  IdentityIdentifierNotFoundError,
  IdentityIdentifierNotVerifiableError,
  IdentityPrimaryMustDemoteFirstError,
  normalizeIdentifierValue,
  type VerifyIdentifierCommandData,
} from "@langwatch/identity-contract";
import { UserNotFoundError } from "@langwatch/user-contract";
import { describe, expect, it, vi } from "vitest";

import type {
  BackfillAccountRow,
  BackfillUserRow,
} from "../repositories/identity-backfill.repository.ts";
import { MemoryIdentitySecretCarryRepository } from "../repositories/memory/memory.identity-secret-carry.repository.ts";
import { CryptoIdentifierIdentityService } from "../services/crypto-identifier-identity.service.ts";
import { IdentityBackfillPlanService } from "../services/identity-backfill-plan.service.ts";
import { IdentityBackfillService } from "../services/identity-backfill.service.ts";
import {
  type IdentitySecretCarryRepository,
  IdentitySecretCarryService,
} from "../services/identity-secret-carry.service.ts";

const identifierIdentity = CryptoIdentifierIdentityService.create();

const USER = "user_sam";
const USER_CREATED_AT = Date.UTC(2023, 2, 14, 9, 30);
const ACCOUNT_CREATED_AT = Date.UTC(2023, 2, 14, 9, 31);

function samUser(overrides?: Partial<BackfillUserRow>): BackfillUserRow {
  return {
    id: USER,
    email: "Sam.J@Acme.com",
    emailVerified: true,
    createdAtMs: USER_CREATED_AT,
    userHashKey: "a-hash-key",
    lastLoginAtMs: null,
    passkeySignupPending: false,
    ...overrides,
  };
}

const TWIN = "user_sam_twin";

/** A second account on Sam's address, differing only in case. */
function twinUser(overrides?: Partial<BackfillUserRow>): BackfillUserRow {
  return samUser({ id: TWIN, email: "sam.j@acme.com", ...overrides });
}

function githubAccount(): BackfillAccountRow {
  return {
    id: "acc_github",
    provider: "github",
    issuer: "https://github.com",
    providerAccountId: "gh-4242",
    createdAtMs: ACCOUNT_CREATED_AT,
  };
}

function googleAccount(): BackfillAccountRow {
  return {
    id: "acc_google",
    provider: "google",
    // The row's own issuer, which the adoption carries onto the fact rather
    // than re-deriving — Google's is a real URL, not a synthetic form.
    issuer: "https://accounts.google.com",
    providerAccountId: "google-sub-123",
    createdAtMs: ACCOUNT_CREATED_AT,
  };
}

/**
 * The harness's identity service mirrors the real calling-path dispatch: attach
 * folds an Identifier row with the same id derivation and arrival state, and
 * verify promotes/refuses exactly like the real guard.
 */
function harness(options?: {
  user?: BackfillUserRow | null;
  accounts?: BackfillAccountRow[];
  passkeys?: number;
  sharers?: { user: BackfillUserRow; accounts?: BackfillAccountRow[] }[];
  lockHolders?: string[];
  applyCeremonies?: boolean;
  presetRows?: BackfillIdentifierRow[];
  secretCarry?: IdentitySecretCarryRepository;
}) {
  const user = options?.user === undefined ? samUser() : options.user;
  const accounts = options?.accounts ?? [googleAccount()];
  let apply = options?.applyCeremonies ?? true;
  const rows = new Map<string, BackfillIdentifierRow>(
    (options?.presetRows ?? []).map((row) => [row.id, row]),
  );
  const minted: { userId: string; userHashKey: string }[] = [];

  const attachIdentifier = vi.fn(async (data: AttachIdentifierCommandData) => {
    if (!apply) return [];
    const normalizedValue = normalizeIdentifierValue(data.value);
    const id = identifierIdentity.deriveIdentifierId({
      userId: data.userId,
      provider: data.provider,
      providerAccountId: data.providerAccountId,
      normalizedValue,
      occurredAtMs: data.occurredAtMs,
      storedIdentifierIds: new Set(rows.keys()),
    });
    if (!rows.has(id)) {
      rows.set(id, {
        id,
        provider: data.provider,
        value: normalizedValue,
        accountId: data.accountId,
        state: arrivalStateForProvider(data.provider),
      });
    }
    return [];
  });

  const verifyIdentifier = vi.fn(async (data: VerifyIdentifierCommandData) => {
    const row = rows.get(data.identifierId);
    if (!row) throw new IdentityIdentifierNotFoundError("no such identifier");
    if (row.state === "VERIFIED" || row.state === "PRIMARY") return [];
    if (row.state !== "ATTACHED") {
      throw new IdentityIdentifierNotVerifiableError(`identifier is ${row.state}`);
    }
    row.state = "VERIFIED";
    return [];
  });

  const detachIdentifier = vi.fn(async (data: DetachIdentifierCommandData) => {
    const row = rows.get(data.identifierId);
    if (!row) throw new IdentityIdentifierNotFoundError("no such identifier");
    if (row.state === "PRIMARY") {
      throw new IdentityPrimaryMustDemoteFirstError("primary identifiers never detach directly");
    }
    row.state = "DETACHED";
    return [];
  });

  const people = new Map<string, BackfillUserRow>();
  if (user) people.set(user.id, user);
  const sharerAccounts = new Map<string, BackfillAccountRow[]>();
  for (const sharer of options?.sharers ?? []) {
    people.set(sharer.user.id, sharer.user);
    sharerAccounts.set(sharer.user.id, sharer.accounts ?? []);
  }
  const updateEmail = vi.fn(async ({ id, email }: { id: string; email: string }) => {
    const person = people.get(id);
    if (person) person.email = email;
    return {
      id,
      name: null,
      email,
      emailVerified: person?.emailVerified ?? false,
      image: null,
      pendingSsoSetup: false,
      createdAt: new Date(USER_CREATED_AT),
      updatedAt: new Date(USER_CREATED_AT),
      lastLoginAt: null,
      deactivatedAt: null,
    };
  });
  const audited: { userId: string; action: string; args: unknown }[] = [];

  const carried: string[] = [];
  const droppedCredentials: string[][] = [];
  const service = IdentityBackfillService.create({
    reads: {
      getUser: async ({ userId }) => {
        const found = people.get(userId);
        if (!found) throw new UserNotFoundError(userId);
        return found;
      },
      findAccountRows: async ({ userId }) =>
        userId === USER ? accounts : (sharerAccounts.get(userId) ?? []),
      countPasskeys: async () => options?.passkeys ?? 0,
      findAddressSharers: async ({ normalizedValue }) =>
        [...people.values()].filter(
          (person) =>
            person.email !== null && normalizeIdentifierValue(person.email) === normalizedValue,
        ),
      findAddressLockHolders: async () => options?.lockHolders ?? [],
      findIdentifierRows: async () => [...rows.values()],
    },
    users: {
      storeUserHashKeyIfMissing: async (args) => {
        minted.push(args);
      },
      // The backfill never reads either of these - the plan takes the email
      // off the user row it already read, and the collision guard is the one
      // asking who holds an address - but the double is the whole port.
      getUserEmail: async () => ({ email: user?.email ?? null }),
      findUserIdsByEmail: async () => [],
      findAddressStanding: async () =>
        user ? { email: user.email ?? null, emailVerified: true, holders: 1 } : null,
    },
    identity: { attachIdentifier, verifyIdentifier, detachIdentifier },
    // The latch's secret carry (ADR-116 §4). Recorded rather than performed:
    // WHEN it runs is this pass's contract — only for a user the proof
    // finalized — and WHAT it copies is its own suite's.
    secrets: IdentitySecretCarryService.create(
      options?.secretCarry ?? {
        findDriftedUserIdsAfter: async () => [],
        findAccountSecretPairs: async () => {
          carried.push("looked");
          return [];
        },
        insertCredentialIfMissing: async () => true,
        overwriteCredential: async () => undefined,
        findCredentialAccountIds: async () => [],
        deleteCredentials: async ({ accountIds }) => {
          droppedCredentials.push([...accountIds]);
          return accountIds.length;
        },
      },
    ),
    plan: IdentityBackfillPlanService.create(identifierIdentity),
    userApi: { updateEmail },
    auditLog: {
      record: async ({ userId, action, args }) => {
        audited.push({ userId: userId ?? "", action, args });
        return { id: `audit_${audited.length}`, occurredAt: USER_CREATED_AT };
      },
    },
    deps: { now: () => 1_800_000_000_000 },
  });

  return {
    service,
    people,
    updateEmail,
    audited,
    rows,
    landProjection: () => {
      apply = true;
    },
    minted,
    carried,
    droppedCredentials,
    attachIdentifier,
    verifyIdentifier,
    detachIdentifier,
  };
}

describe("the identifier backfill pass", () => {
  describe("when a user with legacy Account rows and a verified email migrates", () => {
    /** @scenario "The backfill adopts existing accounts and proves itself per user" */
    it("adopts with each source row's own business time and finalizes only on parity", async () => {
      const { service, attachIdentifier } = harness();

      const outcome = await service.migrateUser({ userId: USER });

      expect(outcome.status).toBe("finalized");
      expect(outcome.report).toMatchObject({ kind: "adopted", identifiers: 2 });
      const calls = attachIdentifier.mock.calls.map(([data]) => data);
      expect(calls).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            commandId: `backfill:user-email:${USER}`,
            occurredAtMs: USER_CREATED_AT,
            provider: "email",
          }),
          expect.objectContaining({
            commandId: "backfill:acc_google",
            occurredAtMs: ACCOUNT_CREATED_AT,
            provider: "google",
            accountId: "acc_google",
            providerAccountId: "google-sub-123",
          }),
        ]),
      );
    });

    it("is idempotent: a second pass re-derives the same command ids and stays finalized", async () => {
      const { service, attachIdentifier } = harness();
      await service.migrateUser({ userId: USER });
      const firstIds = attachIdentifier.mock.calls.map(([data]) => data.commandId);
      const outcome = await service.migrateUser({ userId: USER });
      expect(outcome.status).toBe("finalized");
      const secondIds = attachIdentifier.mock.calls
        .slice(firstIds.length)
        .map(([data]) => data.commandId);
      expect(secondIds).toEqual(firstIds);
    });

    it("carries the user's secrets across only once the proof finalizes them", async () => {
      const { service, carried } = harness();

      await service.migrateUser({ userId: USER });

      // ADR-116 §4: before the latch every secret they can sign in with
      // lives only in `Account`; after the gate opens their sign-in reads
      // `AccountCredential`. A finalization without this step latches a user
      // whose very next sign-in verifies against an empty credential row.
      expect(carried).toEqual(["looked"]);
    });
  });

  describe("when an adopted Account row is gone on a later pass", () => {
    /** @scenario "The backfill detaches identifiers whose account row is gone" */
    it("detaches the orphaned identifier with a stable command id and finalizes", async () => {
      const first = harness();
      await first.service.migrateUser({ userId: USER });
      const googleRow = [...first.rows.values()].find((row) => row.provider === "google");
      expect(googleRow?.state).toBe("VERIFIED");

      const second = harness({ accounts: [], presetRows: [...first.rows.values()] });
      const outcome = await second.service.migrateUser({ userId: USER });

      expect(outcome.status).toBe("finalized");
      expect(second.detachIdentifier).toHaveBeenCalledTimes(1);
      expect(second.detachIdentifier.mock.calls[0]?.[0]).toMatchObject({
        identifierId: googleRow?.id,
        commandId: `backfill:detach:${googleRow?.id}:${googleRow?.accountId}`,
        actor: { type: "system", id: "system:identity-backfill" },
      });
      expect(second.rows.get(googleRow?.id ?? "")?.state).toBe("DETACHED");
      const emailRow = [...second.rows.values()].find((row) => row.provider === "email");
      expect(emailRow?.state).not.toBe("DETACHED");
    });

    it("never detaches twice: an already-detached identifier is left alone", async () => {
      const first = harness();
      await first.service.migrateUser({ userId: USER });
      const second = harness({ accounts: [], presetRows: [...first.rows.values()] });
      await second.service.migrateUser({ userId: USER });
      const third = harness({ accounts: [], presetRows: [...second.rows.values()] });

      await third.service.migrateUser({ userId: USER });

      expect(third.detachIdentifier).not.toHaveBeenCalled();
    });
  });

  describe("when nobody has proven the account (never confirmed, never signed into)", () => {
    /** @scenario "The backfill holds an unproven account carrying a sign-in method set before the proof" */
    it("holds the user at migrated and writes nothing", async () => {
      const { service, attachIdentifier, verifyIdentifier, minted, carried } = harness({
        user: samUser({ emailVerified: false, userHashKey: null }),
      });

      const outcome = await service.migrateUser({ userId: USER });

      expect(outcome).toEqual({ status: "migrated", report: { kind: "unproven_account" } });
      expect(attachIdentifier).not.toHaveBeenCalled();
      expect(verifyIdentifier).not.toHaveBeenCalled();
      expect(minted).toEqual([]);
      expect(carried).toEqual([]);
    });

    /** @scenario "The backfill holds an unproven account carrying a sign-in method set before the proof" */
    it("holds one carrying only a passkey, or a passkey sign-up in flight", async () => {
      const withPasskey = harness({
        user: samUser({ emailVerified: false }),
        accounts: [],
        passkeys: 1,
      });
      const midSignUp = harness({
        user: samUser({ emailVerified: false, passkeySignupPending: true }),
        accounts: [],
      });

      expect((await withPasskey.service.migrateUser({ userId: USER })).status).toBe("migrated");
      expect((await midSignUp.service.migrateUser({ userId: USER })).status).toBe("migrated");
      expect(withPasskey.attachIdentifier).not.toHaveBeenCalled();
      expect(midSignUp.attachIdentifier).not.toHaveBeenCalled();
    });

    /** @scenario "The backfill holds an unproven account carrying a sign-in method set before the proof" */
    it("finalizes as before on a later pass once the address is confirmed", async () => {
      const user = samUser({ emailVerified: false });
      const { service } = harness({ user });
      expect((await service.migrateUser({ userId: USER })).status).toBe("migrated");

      user.emailVerified = true;
      const later = await service.migrateUser({ userId: USER });

      expect(later.status).toBe("finalized");
    });

    /** @scenario "The backfill finalizes an unproven account carrying only its address, unverified" */
    it("finalizes one carrying only its address, with the address left unverified", async () => {
      const { service, attachIdentifier, verifyIdentifier, rows, carried } = harness({
        user: samUser({ emailVerified: false }),
        accounts: [],
      });

      const outcome = await service.migrateUser({ userId: USER });

      expect(outcome).toEqual({ status: "finalized", report: { kind: "adopted", identifiers: 1 } });
      expect(attachIdentifier).toHaveBeenCalledTimes(1);
      expect(attachIdentifier.mock.calls[0]?.[0]).toMatchObject({ provider: "email" });
      expect(verifyIdentifier).not.toHaveBeenCalled();
      expect([...rows.values()].map((row) => [row.provider, row.state])).toEqual([
        ["email", "ATTACHED"],
      ]);
      // Nothing set before the proof, so the latch has no secret to carry.
      expect(carried).toEqual(["looked"]);
    });

    it("still backfills an account that was signed into without confirming", async () => {
      const { service } = harness({
        user: samUser({ emailVerified: false, lastLoginAtMs: USER_CREATED_AT }),
      });

      const outcome = await service.migrateUser({ userId: USER });

      expect(outcome.status).toBe("finalized");
    });
  });

  describe("when a carried credential's Account row is gone on a later pass", () => {
    /** @scenario "The backfill drops the stored credential of an account row that is gone" */
    it("drops the carried credential row with the detached identifier, and only once", async () => {
      const secretCarry = MemoryIdentitySecretCarryRepository.create();
      await secretCarry.insertCredentialIfMissing({
        accountId: "acc_google",
        userId: USER,
        providerId: "google",
        secrets: { accessToken: "pre-proof-token" },
        createdAtMs: ACCOUNT_CREATED_AT,
        updatedAtMs: ACCOUNT_CREATED_AT,
      });
      const first = harness();
      await first.service.migrateUser({ userId: USER });

      const second = harness({ accounts: [], presetRows: [...first.rows.values()], secretCarry });
      await second.service.migrateUser({ userId: USER });

      expect(second.detachIdentifier).toHaveBeenCalledTimes(1);
      expect(await secretCarry.findAccountSecretPairs({ userId: USER })).toEqual([]);
      const third = harness({ accounts: [], presetRows: [...second.rows.values()], secretCarry });
      const deleteCredentials = vi.spyOn(secretCarry, "deleteCredentials");
      await third.service.migrateUser({ userId: USER });
      expect(await deleteCredentials.mock.results[0]?.value).toBe(0);
    });

    it("never drops the credential of an Account row that is still there", async () => {
      const { service, droppedCredentials } = harness();

      await service.migrateUser({ userId: USER });

      expect(droppedCredentials).toEqual([]);
    });
  });

  describe("when the fold-built rows disagree with what the live rows imply", () => {
    /** @scenario "Pending identity projection does not imply finalized adoption" */
    it("holds the user at migrated with a diff report, never finalizes", async () => {
      const { service, carried } = harness({ applyCeremonies: false });

      const outcome = await service.migrateUser({ userId: USER });

      expect(outcome.status).toBe("migrated");
      expect(outcome.report).toMatchObject({ kind: "parity" });
      const diffs = (outcome.report as { diffs: { kind: string }[] }).diffs;
      expect(diffs.length).toBeGreaterThan(0);
      expect(diffs[0]?.kind).toBe("identifier_missing");
      // A held user's `Account` rows are still authoritative, so their
      // secrets stay where they are: carrying them would be writing the
      // identity branch's half of a split the proof has not agreed to.
      expect(carried).toEqual([]);
    });

    /** @scenario "Pending identity projection does not imply finalized adoption" */
    it("finalizes on a later pass once the projection has landed", async () => {
      const { service, landProjection } = harness({ applyCeremonies: false });

      const held = await service.migrateUser({ userId: USER });
      expect(held.status).toBe("migrated");

      landProjection();
      const later = await service.migrateUser({ userId: USER });

      expect(later.status).toBe("finalized");
    });

    it("a dead-ended email identifier holds the user instead of parking them", async () => {
      const normalizedValue = normalizeIdentifierValue("Sam.J@Acme.com");
      const emailId = identifierIdentity.deriveIdentifierId({
        userId: USER,
        provider: "email",
        providerAccountId: null,
        normalizedValue,
        occurredAtMs: USER_CREATED_AT,
        storedIdentifierIds: new Set(),
      });
      const { service } = harness({
        accounts: [],
        presetRows: [
          {
            id: emailId,
            provider: "email",
            value: normalizedValue,
            accountId: null,
            state: "DEAD_END",
          },
        ],
      });

      const outcome = await service.migrateUser({ userId: USER });

      expect(outcome.status).toBe("migrated");
      expect(outcome.report).toMatchObject({ kind: "parity" });
    });
  });

  describe("when the projection carries a live row nothing implies", () => {
    const staleId = identifierIdentity.deriveIdentifierId({
      userId: USER,
      provider: "email",
      providerAccountId: null,
      normalizedValue: normalizeIdentifierValue("old.address@acme.com"),
      occurredAtMs: USER_CREATED_AT,
      storedIdentifierIds: new Set(),
    });

    it("holds the user with a surplus_row diff for a stale VERIFIED identifier", async () => {
      const { service } = harness({
        presetRows: [
          {
            id: staleId,
            provider: "email",
            value: normalizeIdentifierValue("old.address@acme.com"),
            accountId: null,
            state: "VERIFIED",
          },
        ],
      });

      const outcome = await service.migrateUser({ userId: USER });

      expect(outcome.status).toBe("migrated");
      const diffs = (outcome.report as { diffs: { kind: string; identifierId: string }[] }).diffs;
      expect(diffs).toContainEqual(
        expect.objectContaining({
          kind: "surplus_row",
          identifierId: staleId,
          actualState: "VERIFIED",
        }),
      );
    });

    it("ignores a surplus DETACHED tombstone and finalizes", async () => {
      const { service } = harness({
        presetRows: [
          {
            id: staleId,
            provider: "email",
            value: normalizeIdentifierValue("old.address@acme.com"),
            accountId: null,
            state: "DETACHED",
          },
        ],
      });

      const outcome = await service.migrateUser({ userId: USER });

      expect(outcome.status).toBe("finalized");
    });
  });

  describe("when the user has no hash key yet", () => {
    it("mints one before adopting, so hashes are real from the first fact", async () => {
      const { service, minted } = harness({ user: samUser({ userHashKey: null }) });
      await service.migrateUser({ userId: USER });
      expect(minted).toHaveLength(1);
      expect(minted[0]).toMatchObject({ userId: USER });
      expect(minted[0]?.userHashKey).toMatch(/^[0-9a-f]{64}$/);
    });
  });

  describe("when the user has nothing to adopt", () => {
    it("finalizes a user without an email, with the reason in the report", async () => {
      const { service, attachIdentifier } = harness({ user: samUser({ email: null }) });
      const outcome = await service.migrateUser({ userId: USER });
      expect(outcome.status).toBe("finalized");
      expect(outcome.report).toMatchObject({ kind: "no_email" });
      expect(attachIdentifier).not.toHaveBeenCalled();
    });

    it("finalizes a vanished user with nothing to adopt", async () => {
      const { service } = harness({ user: null });
      const outcome = await service.migrateUser({ userId: USER });
      expect(outcome.status).toBe("finalized");
      expect(outcome.report).toMatchObject({ kind: "user_missing" });
    });
  });
});

describe("when another account shares the address", () => {
  const EARLIER = Date.UTC(2024, 0, 1);
  const LATER = Date.UTC(2025, 0, 1);

  describe("and the other account signed in more recently", () => {
    /** @scenario "Two accounts sharing an address: the most recent sign-in keeps it and the other finalizes without it" */
    it("finalizes without claiming the address and records only user ids", async () => {
      const { service, attachIdentifier, verifyIdentifier, rows } = harness({
        user: samUser({ lastLoginAtMs: EARLIER }),
        accounts: [githubAccount()],
        sharers: [{ user: twinUser({ lastLoginAtMs: LATER }), accounts: [googleAccount()] }],
      });

      const outcome = await service.migrateUser({ userId: USER });

      expect(outcome).toEqual({
        status: "finalized",
        report: {
          kind: "adopted",
          identifiers: 1,
          sharedAddress: { kind: "yielded", userIds: [TWIN] },
        },
      });
      expect(attachIdentifier.mock.calls.map(([data]) => data.provider)).toEqual(["email"]);
      expect(verifyIdentifier).not.toHaveBeenCalled();
      expect([...rows.values()].map((row) => row.state)).toEqual(["ATTACHED"]);
      expect(JSON.stringify(outcome)).not.toContain("@");
    });
  });

  describe("and this account signed in most recently", () => {
    /** @scenario "Two accounts sharing an address: the most recent sign-in keeps it and the other finalizes without it" */
    it("keeps the address, verified, with its own sign-in methods", async () => {
      const { service, verifyIdentifier } = harness({
        user: samUser({ lastLoginAtMs: LATER }),
        accounts: [githubAccount()],
        sharers: [{ user: twinUser({ lastLoginAtMs: EARLIER }), accounts: [googleAccount()] }],
      });

      const outcome = await service.migrateUser({ userId: USER });

      expect(outcome).toMatchObject({
        status: "finalized",
        report: { identifiers: 2, sharedAddress: { kind: "kept", userIds: [TWIN] } },
      });
      expect(verifyIdentifier).toHaveBeenCalledTimes(1);
    });

    it("still yields to an account that already holds the address lock", async () => {
      const { service } = harness({
        user: samUser({ lastLoginAtMs: LATER }),
        accounts: [githubAccount()],
        sharers: [{ user: twinUser({ lastLoginAtMs: EARLIER }), accounts: [googleAccount()] }],
        lockHolders: [TWIN],
      });

      const outcome = await service.migrateUser({ userId: USER });

      expect(outcome).toMatchObject({ report: { sharedAddress: { kind: "yielded" } } });
    });
  });

  describe("and neither account was ever signed into", () => {
    it("lets the older account keep the address", async () => {
      const { service } = harness({
        user: samUser({ createdAtMs: LATER }),
        accounts: [githubAccount()],
        sharers: [{ user: twinUser({ createdAtMs: EARLIER }), accounts: [googleAccount()] }],
      });

      const outcome = await service.migrateUser({ userId: USER });

      expect(outcome).toMatchObject({ report: { sharedAddress: { kind: "yielded" } } });
    });
  });

  describe("and the account yielding it holds a GitHub link", () => {
    /** @scenario "the other still signs in with its own GitHub link" */
    it("states nothing about the link, so its Account row and credential stay", async () => {
      const { service, attachIdentifier, detachIdentifier, droppedCredentials } = harness({
        user: samUser({ lastLoginAtMs: EARLIER }),
        accounts: [githubAccount()],
        sharers: [{ user: twinUser({ lastLoginAtMs: LATER }), accounts: [googleAccount()] }],
      });

      await service.migrateUser({ userId: USER });

      // An attach would lose the lock race and dead-end, and the fold drops a dead end's row.
      expect(attachIdentifier.mock.calls.map(([data]) => data.accountId)).toEqual([null]);
      expect(detachIdentifier).not.toHaveBeenCalled();
      expect(droppedCredentials.flat()).not.toContain("acc_github");
    });
  });

  describe("and every account on it carries only the address", () => {
    /** @scenario "Two email-only accounts sharing an address each get a plus-tagged duplicate address" */
    it("gives each a plus-tagged duplicate, most recent first, unverified and audited", async () => {
      const { service, people, audited, verifyIdentifier } = harness({
        user: samUser({ emailVerified: false, createdAtMs: LATER }),
        accounts: [],
        sharers: [{ user: twinUser({ emailVerified: false, createdAtMs: EARLIER }) }],
      });

      const outcome = await service.migrateUser({ userId: USER });

      expect(people.get(TWIN)?.email).toBe("sam.j+duplicate-1@acme.com");
      // The double keeps the case the real updateEmail would lower.
      expect(people.get(USER)?.email).toBe("Sam.J+duplicate-2@Acme.com");
      expect(outcome).toMatchObject({
        status: "finalized",
        report: { sharedAddress: { kind: "retagged", userIds: [TWIN] } },
      });
      expect(JSON.stringify(outcome)).not.toContain("@");
      expect(verifyIdentifier).not.toHaveBeenCalled();
      expect(audited).toEqual([
        {
          userId: TWIN,
          action: "user.email.duplicate_address_tagged",
          args: { from: "sam.j@acme.com", to: "sam.j+duplicate-1@acme.com" },
        },
        {
          userId: USER,
          action: "user.email.duplicate_address_tagged",
          args: { from: "Sam.J@Acme.com", to: "Sam.J+duplicate-2@Acme.com" },
        },
      ]);
    });

    /** @scenario "Two email-only accounts sharing an address each get a plus-tagged duplicate address" */
    it("extends an existing tag and skips a duplicate address already taken", async () => {
      const { service, people } = harness({
        user: samUser({ email: "sam+work@acme.com", emailVerified: false, createdAtMs: LATER }),
        accounts: [],
        sharers: [
          {
            user: twinUser({
              email: "SAM+work@acme.com",
              emailVerified: false,
              createdAtMs: EARLIER,
            }),
          },
          {
            user: samUser({ id: "user_other", email: "sam+work-duplicate-1@acme.com" }),
            accounts: [githubAccount()],
          },
        ],
      });

      await service.migrateUser({ userId: USER });

      expect(people.get(TWIN)?.email).toBe("SAM+work-duplicate-2@acme.com");
      expect(people.get(USER)?.email).toBe("sam+work-duplicate-3@acme.com");
    });
  });
});
