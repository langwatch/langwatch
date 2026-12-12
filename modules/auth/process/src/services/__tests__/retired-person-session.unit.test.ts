/**
 * @vitest-environment node
 * A session answers to its person's standing, and ending a person's sessions clears or reports
 * every cached copy (ADR-210). Spec: modules/auth/specs/retired-person-session.feature
 */
import type { VerifiedBrowserSession } from "@langwatch/auth-contract";
import { Temporal, toDate, type Instant } from "@langwatch/time";
import type { UserProfile } from "@langwatch/user-contract";
import { describe, expect, it } from "vitest";

import { TestUserApi } from "../../app/__tests__/support/test-user-api.ts";
import type { AuthSessionCacheRepository } from "../../repositories/auth-session-cache.repository.ts";
import { MemoryAuthSessionRepository } from "../../repositories/memory/memory.auth-session.repository.ts";
import { MemoryAuthDatabase } from "../../repositories/memory/memory.auth.database.ts";
import { BrowserSessionService } from "../browser-session.service.ts";
import { signInSecurityFixture } from "./sign-in-security.fixture.ts";

const NOW = Temporal.Instant.from("2026-12-02T09:00:00.000Z");
const INDEX_KEY = "better-auth:active-sessions-sam";

/** Better Auth's cached copies, as its secondary storage keeps them; `refuseDeletes` fails them. */
class CachedCopies implements AuthSessionCacheRepository {
  readonly values = new Map<string, string>();

  constructor(private readonly refuseDeletes = false) {}

  async findValues({ key }: { key: string }): Promise<string[]> {
    const value = this.values.get(key);
    return value === undefined ? [] : [value];
  }

  async set({ key, value }: { key: string; value: string; ttlSeconds: number }): Promise<void> {
    this.values.set(key, value);
  }

  async delete({ key }: { key: string }): Promise<void> {
    if (this.refuseDeletes) throw new Error("session cache unavailable");
    this.values.delete(key);
  }
}

function profile({ deactivatedAt }: { deactivatedAt: Date | null }): UserProfile {
  return {
    id: "sam",
    name: "Sam",
    email: "sam@example.com",
    emailVerified: true,
    image: null,
    pendingSsoSetup: false,
    createdAt: new Date(0),
    updatedAt: new Date(0),
    lastLoginAt: null,
    deactivatedAt,
  };
}

function world({
  deactivatedAt = null,
  cache = new CachedCopies(),
}: { deactivatedAt?: Date | null; cache?: CachedCopies } = {}) {
  const now = (): Instant => NOW;
  const memory = MemoryAuthDatabase.create();
  for (const id of ["session-1", "session-2"]) {
    memory.db.Session.push({
      id,
      userId: "sam",
      sessionToken: `token-${id}`,
      createdAt: toDate(NOW),
      updatedAt: toDate(NOW),
      lastSeenAt: toDate(NOW),
      expires: new Date("2030-01-01T00:00:00.000Z"),
    });
    cache.values.set(`better-auth:token-${id}`, JSON.stringify({ session: { id } }));
  }
  const live = Date.parse("2030-01-01T00:00:00.000Z");
  cache.values.set(
    INDEX_KEY,
    JSON.stringify([
      { token: "token-session-1", expiresAt: live },
      { token: "token-session-2", expiresAt: live },
    ]),
  );
  const service = BrowserSessionService.create({
    docsKeys: { revokeDocsSessionKeys: async () => ({ revoked: true as const }) },
    sessions: MemoryAuthSessionRepository.create({ memory }),
    cache,
    identityEmails: void 0,
    users: new TestUserApi({ findById: async () => profile({ deactivatedAt }) }),
    sessionBound: signInSecurityFixture({ now }).sessionBound,
    now,
  });
  const verified: VerifiedBrowserSession = {
    session: { id: "session-1", expiresAt: new Date("2030-01-01T00:00:00.000Z") },
    user: { id: "sam", name: "Sam", email: "sam@example.com", image: null },
  };

  return { service, memory, cache, verified };
}

describe("a browser session and its person's standing", () => {
  describe("when the person behind a stored session has been deactivated", () => {
    /** @scenario A deactivated person's session reads as nobody while its row still exists */
    it("resolves nobody, though the row is still there", async () => {
      const { service, memory, verified } = world({ deactivatedAt: new Date(0) });

      await expect(service.resolveBrowserSession({ verified })).resolves.toEqual({
        kind: "anonymous",
      });
      expect(memory.db.Session.map((session) => session.id)).toContain("session-1");
    });

    it("still resolves the person while they are in standing", async () => {
      const { service, verified } = world();

      await expect(service.resolveBrowserSession({ verified })).resolves.toMatchObject({
        kind: "signed_in",
      });
    });
  });
});

describe("ending all of a person's browser sessions", () => {
  describe("when the cache clears", () => {
    /** @scenario Ending all of a person's sessions clears every cached copy */
    it("leaves no cached copy and no stored session", async () => {
      const { service, memory, cache } = world();

      await service.revokeAllBrowserSessions({ userId: "sam" });

      expect(memory.db.Session).toEqual([]);
      expect([...cache.values.keys()]).toEqual([]);
    });
  });

  describe("when the cache refuses the delete", () => {
    /** @scenario Ending all of a person's sessions reports a cached copy it could not clear */
    it("deletes the stored sessions, then fails so the caller runs it again", async () => {
      const { service, memory } = world({ cache: new CachedCopies(true) });

      await expect(service.revokeAllBrowserSessions({ userId: "sam" })).rejects.toThrow(
        "session cache unavailable",
      );
      expect(memory.db.Session).toEqual([]);
    });
  });
});
