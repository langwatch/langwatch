/**
 * auth's real browser-session revocation over the memory store Better Auth writes, for a peer's
 * suite, with no session cache. Only the docs keys a revocation ends (api-key's) and the session
 * windows (organization's) are answered here. The store can be taken down, as a datastore can be.
 */
import type { ApiKeyApi } from "@langwatch/api-key-contract";
import type { AuthApi } from "@langwatch/auth-contract";
import type { OrganizationApi } from "@langwatch/organization-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { nowInstant } from "@langwatch/time";
import type { UserApi } from "@langwatch/user-contract";

import type { AuthSessionRepository } from "../../repositories/auth-session.repository.ts";
import { MemoryAuthSessionRepository } from "../../repositories/memory/memory.auth-session.repository.ts";
import { MemoryAuthDatabase } from "../../repositories/memory/memory.auth.database.ts";
import { BrowserSessionService } from "../../services/browser-session.service.ts";
import { SessionBoundService } from "../../services/session-bound.service.ts";

export type BrowserSessionsOverMemory = {
  /** auth's own revocation, as a peer's bound channel reaches it. */
  sessions: Pick<AuthApi, "listBrowserSessions" | "revokeAllBrowserSessions">;
  /** A live browser session on the account, as Better Auth stores one; answers its id. */
  seedLiveSession: (input: { userId: string }) => string;
  liveSessionIds: (input: { userId: string }) => string[];
  /** While down, every read and write of the session store fails, as an unreachable one does. */
  setStoreDown: (down: boolean) => void;
};

/** Every call on the store fails while `isDown` answers true. */
function withOutage({
  store,
  isDown,
}: {
  store: AuthSessionRepository;
  isDown: () => boolean;
}): AuthSessionRepository {
  return new Proxy(store, {
    get(target, property) {
      const value: unknown = Reflect.get(target, property);
      if (typeof value !== "function") return value;
      return (...args: unknown[]) =>
        isDown()
          ? Promise.reject(new Error("the session store is unavailable"))
          : Reflect.apply(value, target, args);
    },
  });
}

/** `revokeAllBrowserSessions` as auth answers it, over an empty memory session store. */
export function browserSessionsOverMemory(): BrowserSessionsOverMemory {
  const memory = MemoryAuthDatabase.create();
  let down = false;
  const service = BrowserSessionService.create({
    sessions: withOutage({
      store: MemoryAuthSessionRepository.create({ memory }),
      isDown: () => down,
    }),
    cache: null,
    identityEmails: undefined,
    users: createApiFixture<UserApi>({}, "UserApi"),
    sessionBound: SessionBoundService.create({
      organizations: createApiFixture<
        Pick<
          OrganizationApi,
          "findConfiguredSignInSecurityPolicies" | "findSignInSecurityPoliciesForUser"
        >
      >({
        findConfiguredSignInSecurityPolicies: async () => [],
        findSignInSecurityPoliciesForUser: async () => [],
      }),
      activity: { touch: async () => undefined },
      now: nowInstant,
    }),
    docsKeys: createApiFixture<Pick<ApiKeyApi, "revokeDocsSessionKeys">>({
      revokeDocsSessionKeys: async () => ({ revoked: true as const }),
    }),
    now: nowInstant,
  });
  let seeded = 0;

  return {
    sessions: service,
    seedLiveSession: ({ userId }) => {
      seeded += 1;
      const now = new Date();
      const id = `session-${userId}-${seeded}`;
      memory.db.Session.push({
        id,
        userId,
        sessionToken: `token-${userId}-${seeded}`,
        createdAt: now,
        updatedAt: now,
        expires: new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000),
      });
      return id;
    },
    liveSessionIds: ({ userId }) =>
      memory.db.Session.filter((row) => row.userId === userId).map((row) => row.id),
    setStoreDown: (isDown) => {
      down = isDown;
    },
  };
}
