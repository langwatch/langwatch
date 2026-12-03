import { SessionIsCurrentError } from "@langwatch/auth-contract";
import { type IdentityEmailResolution, IdentityEmailService } from "@langwatch/identity-contract";
import { Temporal, type Instant } from "@langwatch/time";
import type { UserProfile } from "@langwatch/user-contract";
import { describe, expect, it, vi } from "vitest";

import type { AuthSessionCacheRepository } from "../../repositories/auth-session-cache.repository.ts";
import type {
  AuthSessionRepository,
  BrowserSessionRecord,
  LapsedImpersonation,
  SessionExpiry,
  StoredBrowserSession,
} from "../../repositories/auth-session.repository.ts";
import type { StoredImpersonationClaims } from "../../rules/impersonation-claims.rules.ts";
import { signInSecurityFixture } from "../../services/__tests__/sign-in-security.fixture.ts";
import { BrowserSessionService } from "../../services/browser-session.service.ts";
import { TestUserApi } from "./support/test-user-api.ts";

const NOW = Temporal.Instant.from("2026-08-28T00:00:00.000Z");
const now = (): Instant => NOW;

/** Every id answers, and `inactive-target` answers as a retired account. */
const users = new TestUserApi({
  findById: async ({ id }: { id: string }): Promise<UserProfile> => ({
    id,
    name: null,
    email: `${id}@example.com`,
    emailVerified: true,
    image: null,
    pendingSsoSetup: false,
    createdAt: new Date(0),
    updatedAt: new Date(0),
    lastLoginAt: null,
    deactivatedAt: id === "inactive-target" ? new Date(0) : null,
  }),
});

class IdentityEmails extends IdentityEmailService {
  constructor(private readonly emails = new Map<string, string | null>()) {
    super();
  }

  async resolveEmail({ userId }: { userId: string }): Promise<IdentityEmailResolution> {
    const email = this.emails.get(userId);
    return typeof email === "string" ? { kind: "resolved", email } : { kind: "keep_legacy" };
  }
}

const LIVE_SESSION: StoredBrowserSession = {
  id: "session-1",
  userId: "user-1",
  sessionToken: "token-1",
  impersonation: null,
  createdAt: NOW,
  lastSeenAt: NOW,
  updatedAt: NOW,
};

class Sessions implements AuthSessionRepository {
  countSignedInUsers = vi.fn().mockResolvedValue(0);
  countSignedInUsersAmong = vi.fn().mockResolvedValue(0);
  findSessionUsersSince = vi.fn().mockResolvedValue([]);
  stored: StoredBrowserSession | null = LIVE_SESSION;
  records: readonly BrowserSessionRecord[] = [];
  readonly deletedAll = vi.fn().mockResolvedValue(2);
  readonly deletedById = vi.fn().mockResolvedValue(1);
  readonly deletedOthers = vi.fn().mockResolvedValue(1);

  async findById(): Promise<StoredBrowserSession | null> {
    return this.stored;
  }

  async findForUser(): Promise<readonly BrowserSessionRecord[]> {
    return this.records;
  }

  async findStoredForUser(): Promise<readonly StoredBrowserSession[]> {
    return this.stored ? [this.stored] : [];
  }

  readonly touched = vi.fn().mockResolvedValue(undefined);

  async touch(input: { sessionId: string; at: Instant }): Promise<void> {
    await this.touched(input);
  }

  async findTokensForUser(): Promise<string[]> {
    return ["token-1", "token-2"];
  }

  deleteAllForUser({ userId }: { userId: string }): Promise<number> {
    return this.deletedAll({ userId });
  }

  deleteById({ id }: { id: string }): Promise<number> {
    return this.deletedById({ id });
  }

  deleteOthersForUser(input: { userId: string; keepSessionId: string }): Promise<number> {
    return this.deletedOthers(input);
  }

  async findExpiryByToken(): Promise<SessionExpiry[]> {
    return [];
  }

  async writeImpersonation(): Promise<void> {}

  async clearImpersonation(): Promise<void> {}

  async findLapsedImpersonations(): Promise<readonly LapsedImpersonation[]> {
    return [];
  }

  async clearLapsedImpersonation(): Promise<boolean> {
    return false;
  }

  async findAmrForSession(): Promise<string[]> {
    return [];
  }

  async findAmrForIdentifiers(): Promise<string[]> {
    return [];
  }
}

class Cache implements AuthSessionCacheRepository {
  readonly values = new Map<string, string>();
  readonly ttls = new Map<string, number>();
  readonly deleted = vi.fn();

  async findValues({ key }: { key: string }): Promise<string[]> {
    const value = this.values.get(key);
    return value === undefined ? [] : [value];
  }

  async set({
    key,
    value,
    ttlSeconds,
  }: {
    key: string;
    value: string;
    ttlSeconds: number;
  }): Promise<void> {
    this.values.set(key, value);
    this.ttls.set(key, ttlSeconds);
  }

  async delete({ key }: { key: string }): Promise<void> {
    this.deleted(key);
    this.values.delete(key);
  }
}

function service(
  options: {
    sessions?: Sessions;
    cache?: AuthSessionCacheRepository | null;
    identityEmails?: IdentityEmailService;
  } = {},
) {
  const sessions = options.sessions ?? new Sessions();

  return {
    sessions,
    service: BrowserSessionService.create({
      docsKeys: { revokeDocsSessionKeys: async () => ({ revoked: true as const }) },
      sessions,
      cache: options.cache === undefined ? new Cache() : options.cache,
      identityEmails: options.identityEmails ?? new IdentityEmails(),
      users,
      sessionBound: signInSecurityFixture({ now }).sessionBound,
      now,
    }),
  };
}

/** The operator's own stored session, carrying the claims a case is about. */
function impersonating(claims: Partial<StoredImpersonationClaims>): Sessions {
  const sessions = new Sessions();
  sessions.stored = {
    ...LIVE_SESSION,
    userId: "admin-1",
    impersonation: {
      actorUserId: "admin-1",
      subjectUserId: "target-1",
      reason: "Debugging trace 42",
      expiresAt: Temporal.Instant.from("2030-01-01T00:00:00.000Z"),
      ...claims,
    },
  };

  return sessions;
}

const verified = {
  session: { id: "session-1", expiresAt: new Date("2030-01-01T00:00:00.000Z") },
  user: { id: "admin-1", name: "Admin", email: "stale@example.com", image: null },
};

describe("BrowserSessionService", () => {
  describe("when Better Auth answers with a session the database no longer holds", () => {
    /** @scenario "A cached Better Auth session has been revoked" */
    it("fails closed and resolves nobody", async () => {
      const sessions = new Sessions();
      sessions.stored = null;

      await expect(
        service({ sessions }).service.resolveBrowserSession({ verified }),
      ).resolves.toEqual({ kind: "anonymous" });
    });
  });

  describe("when the identifier ledger holds an address for the person", () => {
    /** @scenario "A finalized user's session carries their identifier address" */
    it("answers the ledger address in the Better Auth session shape", async () => {
      const identityEmails = new IdentityEmails(new Map([["admin-1", "identity@example.com"]]));

      await expect(
        service({ identityEmails }).service.resolveBrowserSession({ verified }),
      ).resolves.toMatchObject({
        kind: "signed_in",
        session: {
          sessionId: "session-1",
          user: { id: "admin-1", email: "identity@example.com", pendingSsoSetup: false },
        },
      });
    });
  });

  describe("when the identifier ledger holds no address for the person", () => {
    /** @scenario "An unenrolled user's session carries the stored column" */
    it("answers the address stored on the user row, not the one the cookie carried", async () => {
      await expect(service().service.resolveBrowserSession({ verified })).resolves.toMatchObject({
        kind: "signed_in",
        session: {
          user: { id: "admin-1", email: "admin-1@example.com" },
        },
      });
    });
  });

  describe("when an operator is browsing as somebody", () => {
    /** @scenario "A live admin impersonation acts as its target" */
    it("switches actor only for a live impersonation target", async () => {
      const identityEmails = new IdentityEmails(
        new Map([
          ["admin-1", "admin-identity@example.com"],
          ["target-1", "target-identity@example.com"],
        ]),
      );
      const sessions = impersonating({});

      await expect(
        service({ sessions, identityEmails }).service.resolveBrowserSession({ verified }),
      ).resolves.toMatchObject({
        kind: "signed_in",
        session: {
          user: {
            id: "target-1",
            email: "target-identity@example.com",
            impersonator: { id: "admin-1", email: "admin-identity@example.com" },
          },
        },
      });
    });

    it.each([
      ["half-written", { subjectUserId: null }],
      ["expired", { expiresAt: Temporal.Instant.from("2020-01-01T00:00:00.000Z") }],
      ["inactive target", { subjectUserId: "inactive-target" }],
    ])("keeps the real actor for %s impersonation", async (_label, value) => {
      await expect(
        service({ sessions: impersonating(value) }).service.resolveBrowserSession({ verified }),
      ).resolves.toMatchObject({ kind: "signed_in", session: { user: { id: "admin-1" } } });
    });
  });

  describe("when a revocation runs against the shared session cache", () => {
    /** @scenario "Revoking other browser sessions retains the current device" */
    it("clears every cached entry but the one device it was told to keep", async () => {
      const cache = new Cache();
      cache.values.set(
        "better-auth:active-sessions-user-1",
        JSON.stringify([
          { token: "token-1", expiresAt: 1 },
          { token: "token-2", expiresAt: 1 },
        ]),
      );
      const { service: auth, sessions } = service({ cache });

      await auth.revokeOtherBrowserSessions({ userId: "user-1", keepSessionId: "session-1" });

      expect(cache.deleted).toHaveBeenCalledWith("better-auth:token-2");
      expect(cache.deleted).not.toHaveBeenCalledWith("better-auth:token-1");
      expect(sessions.deletedOthers).toHaveBeenCalledWith({
        userId: "user-1",
        keepSessionId: "session-1",
      });
    });

    it("rewrites the kept device's index with that session's own remaining lifetime", async () => {
      const cache = new Cache();
      const inOneHour = NOW.epochMilliseconds + 3_600_000;
      cache.values.set(
        "better-auth:active-sessions-user-1",
        JSON.stringify([
          { token: "token-1", expiresAt: inOneHour },
          { token: "token-2", expiresAt: inOneHour },
        ]),
      );
      const { service: auth } = service({ cache });

      await auth.revokeOtherBrowserSessions({ userId: "user-1", keepSessionId: "session-1" });

      expect(cache.ttls.get("better-auth:active-sessions-user-1")).toBe(3_600);
    });

    it("falls back to persisted session tokens when the active-session index is malformed", async () => {
      const cache = new Cache();
      cache.values.set("better-auth:active-sessions-user-1", "not-json");
      const { service: auth, sessions } = service({ cache });

      await auth.revokeAllBrowserSessions({ userId: "user-1" });

      expect(cache.deleted).toHaveBeenCalledWith("better-auth:token-1");
      expect(cache.deleted).toHaveBeenCalledWith("better-auth:token-2");
      expect(sessions.deletedAll).toHaveBeenCalledWith({ userId: "user-1" });
    });

    /** @scenario Ending all of a person's sessions reports a cached copy it could not clear */
    it("still revokes persisted sessions when the cache operation fails, and reports it", async () => {
      class FailingCache implements AuthSessionCacheRepository {
        async findValues(): Promise<string[]> {
          throw new Error("redis unavailable");
        }

        async set(): Promise<void> {
          throw new Error("not reached");
        }

        async delete(): Promise<void> {
          throw new Error("not reached");
        }
      }
      const sessions = new Sessions();

      await expect(
        service({ sessions, cache: new FailingCache() }).service.revokeAllBrowserSessions({
          userId: "user-1",
        }),
      ).rejects.toThrow("redis unavailable");

      expect(sessions.deletedAll).toHaveBeenCalledWith({ userId: "user-1" });
    });
  });

  describe("when any browser session revocation runs", () => {
    const revocations: [string, (subject: BrowserSessionService) => Promise<unknown>][] = [
      ["all sessions", (subject) => subject.revokeAllBrowserSessions({ userId: "user-1" })],
      ["one session", (subject) => subject.revokeBrowserSession({ sessionId: "session-2" })],
      [
        "every other session",
        (subject) =>
          subject.revokeOtherBrowserSessions({ userId: "user-1", keepSessionId: "session-1" }),
      ],
      [
        "one of their own sessions",
        (subject) => subject.endBrowserSession({ userId: "user-1", sessionId: "session-2" }),
      ],
    ];

    /** @scenario "Every browser session revocation deletes rows before clearing the cached sessions" */
    it.each(revocations)(
      "deletes the rows for %s before clearing the cache",
      async (_name, revoke) => {
        const order: string[] = [];
        const cache = new Cache();
        cache.deleted.mockImplementation(() => order.push("cache"));
        const sessions = new Sessions();
        sessions.records = [
          {
            id: "session-2",
            identifierId: "identifier-1",
            amr: ["pwd"],
            startedBySignUp: false,
            ipAddress: "203.0.113.4",
            userAgent: "Mozilla/5.0",
            createdAt: Temporal.Instant.from("2026-01-01T00:00:00Z"),
            updatedAt: Temporal.Instant.from("2026-01-02T00:00:00Z"),
            expires: Temporal.Instant.from("2026-02-01T00:00:00Z"),
          },
        ];
        for (const deleted of [sessions.deletedAll, sessions.deletedById, sessions.deletedOthers]) {
          deleted.mockImplementation(async () => {
            order.push("rows");
            return 1;
          });
        }

        await revoke(service({ sessions, cache }).service);

        expect(order[0]).toBe("rows");
        expect(order).toContain("cache");
        expect(order.lastIndexOf("rows")).toBeLessThan(order.indexOf("cache"));
      },
    );
  });

  describe("when a sign-out cannot revoke its session from one of the two stores", () => {
    /** @scenario "Logout reports a revocation failure instead of confirming success" */
    it("still clears the cached session and reports the database failure", async () => {
      const cache = new Cache();
      const sessions = new Sessions();
      sessions.deletedById.mockRejectedValueOnce(new Error("database unavailable"));

      await expect(
        service({ sessions, cache }).service.revokeBrowserSession({ sessionId: "session-1" }),
      ).rejects.toThrow("database unavailable");
      expect(cache.deleted).toHaveBeenCalledWith("better-auth:token-1");
    });

    /** @scenario "Logout reports a revocation failure instead of confirming success" */
    it("still deletes the session row and reports the cache failure", async () => {
      const cache = new Cache();
      cache.deleted.mockImplementation(() => {
        throw new Error("session cache unavailable");
      });
      const sessions = new Sessions();

      await expect(
        service({ sessions, cache }).service.revokeBrowserSession({ sessionId: "session-1" }),
      ).rejects.toThrow("session cache unavailable");
      expect(sessions.deletedById).toHaveBeenCalledWith({ id: "session-1" });
    });
  });

  describe("when somebody reads the browsers they are signed in on", () => {
    const record = (overrides: Partial<BrowserSessionRecord> = {}): BrowserSessionRecord => ({
      id: "session-1",
      identifierId: "identifier-1",
      amr: ["pwd"],
      startedBySignUp: false,
      ipAddress: "203.0.113.4",
      userAgent: "Mozilla/5.0",
      createdAt: Temporal.Instant.from("2026-01-01T00:00:00Z"),
      updatedAt: Temporal.Instant.from("2026-01-02T00:00:00Z"),
      expires: Temporal.Instant.from("2026-02-01T00:00:00Z"),
      ...overrides,
    });

    /** @scenario "A person reads the browsers they are signed in on" */
    /** @scenario The session list says how each session signed in */
    /** @scenario The browser I am reading this in says so */
    it("names the method in words, what it proved, and which one is theirs", async () => {
      const sessions = new Sessions();
      sessions.records = [
        record(),
        record({ id: "session-2", amr: ["phw"], identifierId: null }),
        record({ id: "session-3", amr: [] }),
      ];

      const listed = await service({ sessions }).service.listBrowserSessions({
        userId: "user-1",
        currentSessionId: "session-2",
      });

      expect(listed.map((entry) => entry.method)).toEqual([
        "Email and password",
        "Passkey",
        "Signed in",
      ]);
      expect(listed.map((entry) => entry.current)).toEqual([false, true, false]);
      expect(listed.map((entry) => entry.secondFactorProven)).toEqual([false, true, false]);
      expect(listed[1]?.identifierId).toBeNull();
      expect(Object.keys(listed[0] ?? {})).not.toContain("sessionToken");
    });

    /** @scenario "The offer waits past the sign-up session" */
    it("says which session the account's sign-up started", async () => {
      const sessions = new Sessions();
      sessions.records = [record({ id: "session-2" }), record({ startedBySignUp: true })];

      const listed = await service({ sessions }).service.listBrowserSessions({ userId: "user-1" });

      expect(listed.map((entry) => entry.startedBySignUp)).toEqual([false, true]);
    });

    it("says how one of the person's own sessions signed in, and knows nothing of another's", async () => {
      const sessions = new Sessions();
      sessions.records = [
        record({ id: "session-1", amr: ["pwd"] }),
        record({ id: "session-2", amr: [] }),
      ];
      const { service: subject } = service({ sessions });

      await expect(
        subject.getSignedInWith({ userId: "user-1", sessionId: "session-1" }),
      ).resolves.toBe("password");
      await expect(
        subject.getSignedInWith({ userId: "user-1", sessionId: "session-2" }),
      ).resolves.toBe("unknown");
      await expect(
        subject.getSignedInWith({ userId: "user-1", sessionId: "someone-elses" }),
      ).resolves.toBe("unknown");
    });

    /** @scenario "A person ends one of the browsers they are signed in on" */
    /** @scenario Signing a browser out ends that one and no others */
    /** @scenario Ending the session doing the asking is refused at the boundary */
    /** @scenario Naming somebody else's session ends nothing */
    it("ends one they own, refuses the one they are reading from, and ignores a stranger's", async () => {
      const sessions = new Sessions();
      sessions.records = [record(), record({ id: "session-2" })];
      const { service: subject } = service({ sessions });

      await expect(
        subject.endBrowserSession({
          userId: "user-1",
          sessionId: "session-2",
          currentSessionId: "session-2",
        }),
      ).rejects.toBeInstanceOf(SessionIsCurrentError);
      expect(sessions.deletedById).not.toHaveBeenCalled();

      await expect(
        subject.endBrowserSession({
          userId: "user-1",
          sessionId: "somebody-elses",
          currentSessionId: "session-2",
        }),
      ).resolves.toEqual({ ended: 0 });
      expect(sessions.deletedById).not.toHaveBeenCalled();

      await expect(
        subject.endBrowserSession({
          userId: "user-1",
          sessionId: "session-1",
          currentSessionId: "session-2",
        }),
      ).resolves.toEqual({ ended: 1 });
      expect(sessions.deletedById).toHaveBeenCalledWith({ id: "session-1" });
    });

    const mintedByTwoMethods = () => {
      const sessions = new Sessions();
      sessions.records = [
        record({ id: "session-1", identifierId: "identifier-1" }),
        record({ id: "session-2", identifierId: "identifier-2" }),
        record({ id: "session-3", identifierId: "identifier-1" }),
      ];
      return sessions;
    };

    /** @scenario "Ending the sessions one sign-in method minted leaves the others alone" */
    /** @scenario A session can be ended for one sign-in method alone */
    it("ends the sessions one identifier minted and keeps the rest", async () => {
      const sessions = mintedByTwoMethods();
      const { service: subject } = service({ sessions });

      await expect(
        subject.endBrowserSessionsForIdentifier({ userId: "user-1", identifierId: "identifier-1" }),
      ).resolves.toEqual({ ended: 2 });
      expect(sessions.deletedById.mock.calls).toEqual([
        [{ id: "session-1" }],
        [{ id: "session-3" }],
      ]);
    });

    /** @scenario Selected session revocation deletes rows before invalidating cached sessions */
    it("invalidates the cache only after the rows are gone, and leaves the other method's row", async () => {
      const order: string[] = [];
      const cache = new Cache();
      cache.values.set(
        "better-auth:active-sessions-user-1",
        JSON.stringify([{ token: "token-1", expiresAt: 1 }]),
      );
      cache.deleted.mockImplementation(() => order.push("cache"));
      const sessions = mintedByTwoMethods();
      sessions.deletedById.mockImplementation(async ({ id }: { id: string }) => {
        order.push(`row:${id}`);
        return 1;
      });
      const { service: subject } = service({ sessions, cache });

      await subject.endBrowserSessionsForIdentifier({
        userId: "user-1",
        identifierId: "identifier-1",
      });

      expect(order.slice(0, 2)).toEqual(["row:session-1", "row:session-3"]);
      expect(order.length).toBeGreaterThan(2);
      expect(order.slice(2).every((step) => step === "cache")).toBe(true);
      expect(sessions.deletedById).not.toHaveBeenCalledWith({ id: "session-2" });
    });

    /** @scenario "Ending sessions for a sign-in method that is not yours ends nothing" */
    it("ends nothing for an identifier that minted none of the caller's sessions", async () => {
      const sessions = mintedByTwoMethods();
      const { service: subject } = service({ sessions });

      await expect(
        subject.endBrowserSessionsForIdentifier({
          userId: "user-1",
          identifierId: "somebody-elses",
        }),
      ).resolves.toEqual({ ended: 0 });
      expect(sessions.deletedById).not.toHaveBeenCalled();
    });
  });

  describe("when the deployment composed no session cache", () => {
    it("revokes the persisted sessions and touches no cache", async () => {
      const sessions = new Sessions();

      await service({ sessions, cache: null }).service.revokeBrowserSession({
        sessionId: "session-1",
      });

      expect(sessions.deletedById).toHaveBeenCalledWith({ id: "session-1" });
    });
  });
});
