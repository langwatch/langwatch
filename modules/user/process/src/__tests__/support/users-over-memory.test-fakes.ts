/**
 * The real user module over its memory repositories, for a peer's suite. Its auth reads, grants
 * and stored objects throw by name. Sign-in methods Better Auth writes itself (a passkey, a
 * provider's link) are seeded through `signInMethods`, as auth's own tables would hold them.
 */
import type { AuthApi } from "@langwatch/auth-contract";
import type { AuthzApi } from "@langwatch/authz-contract";
import { InMemoryProcessStore } from "@langwatch/eventing";
import type { StoredObjectApi } from "@langwatch/stored-object-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { nowInstant } from "@langwatch/time";
import type { UserApi } from "@langwatch/user-contract";

import { UserModule } from "../../app/user.app.ts";
import { MemoryUserBudgetRequestMailChannel } from "../../channels/memory/memory.user-budget-request-mail.channel.ts";
import { MemoryUserDatabase } from "../../repositories/memory/memory.user.database.ts";
import { memoryUserRepositoriesOver } from "../../repositories/memory/memory.user.repositories.ts";
import {
  USER_FACTS_RECORD_EMAIL_VERIFIED_INTENT,
  userFactsAppend,
} from "../../rules/user-lifecycle-outbox.rules.ts";
import type { UserLifecycleSenders } from "../../services/user-lifecycle-notice.service.ts";
import type { UserPasswordHasher } from "../../services/user-password.service.ts";
import {
  type BetterAuthTables,
  userDatabaseOverTables,
} from "./users-over-shared-tables.test-fakes.ts";

/** A reversible hash, so a suite never waits on bcrypt. */
const plainHasher: UserPasswordHasher = {
  hash: async ({ password }) => `hashed:${password}`,
  matches: async ({ password, hash }) => hash === `hashed:${password}`,
};

const accepted = { send: async () => undefined, sendBatch: async () => undefined };

/** user_lifecycle's senders, accepting each fact: the outbox already holds what a suite reads. */
const acceptingLifecycle: UserLifecycleSenders = {
  recordUserDeactivated: accepted,
  recordUserReactivated: accepted,
  recordUserRegistered: accepted,
  recordUserCreated: accepted,
  recordUserErased: accepted,
  recordUserEmailVerified: accepted,
};

/** What Better Auth writes beside user's own rows, seeded and read back as its tables hold it. */
export type SeededSignInMethods = {
  /** A passkey registered on the account. */
  addPasskey: (input: { userId: string }) => void;
  /** A federated link (single sign-on or a social provider), keyed by the provider's id. */
  linkProvider: (input: { userId: string; provider: string; providerAccountId?: string }) => {
    accountId: string;
    provider: string;
    providerAccountId: string;
  };
  passkeyCount: (input: { userId: string }) => number;
  /** An authenticator app enrolled for two-step verification, as the plugin records it. */
  enrolTwoFactor: (input: { userId: string }) => void;
  twoFactorCount: (input: { userId: string }) => number;
  /** An account Better Auth wrote itself (a social or SSO sign-up), unconfirmed, under its id. */
  signUpWrittenByBetterAuth: (input: { id: string; name: string; email: string }) => void;
  /** The address confirmed on the row as identity's projection writes it: no fact recorded. */
  confirmAddressAsIdentity: (input: { userId: string }) => void;
  /** The message keys of the email verified intents user's fact outbox holds for the account. */
  emailVerifiedFactKeys: (input: { userId: string }) => Promise<string[]>;
};

export type UsersOverMemory = {
  users: UserApi;
  signInMethods: SeededSignInMethods;
  /** From now on every append to user's fact outbox is refused, as a failed outbox write. */
  refuseFactAppends: () => void;
};

/**
 * `UserApi` as the user module answers it, over empty memory repositories. Given auth's Better Auth
 * `tables`, its people and sign-in methods live there, so both modules read one store.
 */
export function usersOverMemory({ tables }: { tables?: BetterAuthTables } = {}): UsersOverMemory {
  const processStore = InMemoryProcessStore.createForTesting();
  let refusing = false;
  const appendIntents = processStore.appendIntents.bind(processStore);
  const outbox = new Proxy(processStore, {
    get: (target, property, receiver) =>
      property === "appendIntents"
        ? (input: Parameters<InMemoryProcessStore["appendIntents"]>[0]) =>
            refusing
              ? Promise.reject(new Error("the outbox refused the append"))
              : appendIntents(input)
        : Reflect.get(target, property, receiver),
  });
  const own = MemoryUserDatabase.create({ processStore: outbox });
  const database = tables ? userDatabaseOverTables({ database: own, tables }) : own;
  const users = UserModule.createForTesting({
    repositories: memoryUserRepositoriesOver({ database }),
    channels: { authReads: createApiFixture<AuthApi>({}, "AuthApi") },
    facts: { passkeysEnabled: true, mfaEnrollmentOpen: false, localPasswords: true },
    budgetRequests: MemoryUserBudgetRequestMailChannel.create(),
    passwords: plainHasher,
    dependencies: {
      authz: createApiFixture<AuthzApi>({}, "AuthzApi"),
      storedObjects: createApiFixture<StoredObjectApi>({}, "StoredObjectApi"),
    },
  });
  users.connectLifecycle(acceptingLifecycle);
  return {
    users,
    signInMethods: signInMethodsOver({ database, processStore }),
    refuseFactAppends: () => {
      refusing = true;
    },
  };
}

/** Better Auth's own writes beside user's rows, on the same memory database user reads. */
function signInMethodsOver({
  database,
  processStore,
}: {
  database: MemoryUserDatabase;
  processStore: InMemoryProcessStore;
}): SeededSignInMethods {
  let seeded = 0;
  const nextId = (prefix: string) => `${prefix}_seeded_${(seeded += 1)}`;
  return {
    addPasskey: ({ userId }) => database.writePasskey({ id: nextId("passkey"), userId }),
    linkProvider: ({ userId, provider, providerAccountId = nextId(provider) }) => {
      const accountId = nextId("account");
      database.writeAccount({
        id: accountId,
        userId,
        type: "oauth",
        provider,
        issuer: provider,
        providerAccountId,
        password: null,
      });
      return { accountId, provider, providerAccountId };
    },
    passkeyCount: ({ userId }) => database.passkeyCount(userId),
    enrolTwoFactor: ({ userId }) => {
      const [row] = database.usersById([userId]);
      if (row) database.writeUser({ ...row, twoFactorEnabled: true });
      database.writeTwoFactor({ id: nextId("two-factor"), userId });
    },
    twoFactorCount: ({ userId }) => database.twoFactorCount(userId),
    signUpWrittenByBetterAuth: ({ id, name, email }) =>
      database.writeUser({
        id,
        name,
        email,
        emailVerified: false,
        image: null,
        pendingSsoSetup: false,
        createdAt: nowInstant(),
        updatedAt: nowInstant(),
        lastLoginAt: null,
        deactivatedAt: null,
        lastHomePath: null,
        tracesExplorerTourDismissedAt: null,
        passkeyNudgeDismissedAt: null,
        twoFactorEnabled: false,
        joinOfferDismissedDomains: [],
        notificationPreferences: {},
      }),
    confirmAddressAsIdentity: ({ userId }) => {
      const [row] = database.usersById([userId]);
      if (row) database.writeUser({ ...row, emailVerified: true });
    },
    emailVerifiedFactKeys: async ({ userId }) => {
      const { ref } = userFactsAppend({ userId, intents: [], now: 0 });
      const messages = await processStore.findMessagesByRef({ ref });
      return messages
        .filter(({ intentType }) => intentType === USER_FACTS_RECORD_EMAIL_VERIFIED_INTENT)
        .map(({ messageKey }) => messageKey);
    },
  };
}
