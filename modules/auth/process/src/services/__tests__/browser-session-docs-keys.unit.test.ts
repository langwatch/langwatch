/**
 * @vitest-environment node
 * Every way a browser session ends revokes the docs session keys it minted, first (ADR-185).
 * @see modules/api-key/specs/docs-session-keys.feature
 */
import type { RevokeDocsSessionKeysInput } from "@langwatch/api-key-contract";
import type { BrowserSessionsEnding } from "@langwatch/auth-contract";
import { Temporal, toDate, type Instant } from "@langwatch/time";
import { describe, expect, expectTypeOf, it } from "vitest";

import { TestUserApi } from "../../app/__tests__/support/test-user-api.ts";
import type { AuthSessionCacheRepository } from "../../repositories/auth-session-cache.repository.ts";
import { MemoryAuthSessionRepository } from "../../repositories/memory/memory.auth-session.repository.ts";
import { MemoryAuthDatabase } from "../../repositories/memory/memory.auth.database.ts";
import { BrowserSessionService } from "../browser-session.service.ts";
import { signInSecurityFixture } from "./sign-in-security.fixture.ts";

const NOW = Temporal.Instant.from("2026-10-26T09:00:00.000Z");

const SAMS_INDEX = "better-auth:active-sessions-sam";

/** The shared cache, with sam's index naming a token that is now alex's session. */
function cacheNamingAlex() {
  const expiresAt = toDate(NOW).getTime() + 3_600_000;
  const values = new Map([
    [SAMS_INDEX, JSON.stringify([{ token: "token-session-alex", expiresAt }])],
  ]);
  const cache: AuthSessionCacheRepository = {
    findValues: async ({ key }) => [values.get(key)].filter((value) => value !== undefined),
    set: async ({ key, value }) => void values.set(key, value),
    delete: async ({ key }) => void values.delete(key),
  };
  return { cache, values };
}

function world({
  docsKeysDown = false,
  cache = null,
}: { docsKeysDown?: boolean; cache?: AuthSessionCacheRepository | null } = {}) {
  const now = (): Instant => NOW;
  const memory = MemoryAuthDatabase.create();
  const revoked: RevokeDocsSessionKeysInput[] = [];
  const sessionsAtRevoke: string[][] = [];
  for (const id of ["session-1", "session-2", "session-3"]) {
    memory.db.Session.push({
      id,
      userId: "sam",
      sessionToken: `token-${id}`,
      createdAt: toDate(NOW),
      updatedAt: toDate(NOW),
      lastSeenAt: toDate(NOW),
      expires: new Date("2030-01-01T00:00:00.000Z"),
    });
  }
  const service = BrowserSessionService.create({
    docsKeys: {
      revokeDocsSessionKeys: async (input) => {
        if (docsKeysDown) throw new Error("api-key unavailable");
        revoked.push(input);
        sessionsAtRevoke.push(memory.db.Session.map((session) => session.id));
        return { revoked: true as const };
      },
    },
    sessions: MemoryAuthSessionRepository.create({ memory }),
    cache,
    identityEmails: void 0,
    users: new TestUserApi({}),
    sessionBound: signInSecurityFixture({ now }).sessionBound,
    now,
  });

  return { service, revoked, sessionsAtRevoke, memory };
}

describe("given docs session keys minted by a browser session", () => {
  /** @scenario "Signing out of the app revokes every docs session key the session minted" */
  it("revokes that session's docs keys on sign-out, before the session row goes", async () => {
    const { service, revoked, sessionsAtRevoke } = world();

    await service.revokeBrowserSession({ sessionId: "session-1" });

    expect(revoked).toEqual([{ userId: "sam", browserSessionIds: ["session-1"] }]);
    expect(sessionsAtRevoke[0]).toContain("session-1");
  });

  /** @scenario "Signing out of the app revokes every docs session key the session minted" */
  it("revokes only the ended sessions' keys when the member ends other sessions", async () => {
    const others = world();
    await others.service.revokeOtherBrowserSessions({ userId: "sam", keepSessionId: "session-1" });
    const one = world();
    await one.service.endBrowserSession({ userId: "sam", sessionId: "session-2" });

    const ended = [...others.revoked, ...one.revoked].map((input) =>
      "browserSessionIds" in input ? [...input.browserSessionIds].toSorted() : [],
    );
    expect(ended).toEqual([["session-2", "session-3"], ["session-2"]]);
  });

  it("revokes every session's docs keys when all sessions are revoked", async () => {
    const { service, revoked } = world();

    await service.revokeAllBrowserSessions({ userId: "sam" });

    expect(revoked).toHaveLength(1);
    expect(
      "browserSessionIds" in revoked[0]! ? [...revoked[0].browserSessionIds].toSorted() : [],
    ).toEqual(["session-1", "session-2", "session-3"]);
  });

  it("keeps one excepted session with its docs keys", async () => {
    const kept = world();
    await kept.service.revokeAllBrowserSessions({ userId: "sam", exceptSessionId: "session-2" });

    expect(kept.memory.db.Session.map(({ id }) => id)).toEqual(["session-2"]);
    const revokedIds = kept.revoked.map((input) =>
      "browserSessionIds" in input ? [...input.browserSessionIds].toSorted() : [],
    );
    expect(revokedIds).toEqual([["session-1", "session-3"]]);
  });

  /** @scenario "The limit passing while the sessions are being ended spares the sign-in's own" */
  it("keeps a session created after the time it is given, with its docs keys", async () => {
    const { service, memory, revoked } = world();
    const later = memory.db.Session.find(({ id }) => id === "session-3");
    later!.createdAt = toDate(NOW.add({ milliseconds: 1 }));

    await service.revokeAllBrowserSessions({ userId: "sam", createdUntil: NOW });

    expect(memory.db.Session.map(({ id }) => id)).toEqual(["session-3"]);
    expect(revoked).toEqual([{ userId: "sam", browserSessionIds: ["session-1", "session-2"] }]);
  });

  it("takes the session to keep or the time to end up to, never both", () => {
    type Both = { userId: string; exceptSessionId: string; createdUntil: Instant };

    expectTypeOf<Both>().not.toExtend<BrowserSessionsEnding>();
    expectTypeOf<Omit<Both, "createdUntil">>().toExtend<BrowserSessionsEnding>();
    expectTypeOf<Omit<Both, "exceptSessionId">>().toExtend<BrowserSessionsEnding>();
  });

  it("keeps nothing of the member's when the excepted session is another person's", async () => {
    const { cache, values } = cacheNamingAlex();
    const foreign = world({ cache });
    const [sams] = foreign.memory.db.Session;
    foreign.memory.db.Session.push({
      ...sams!,
      id: "session-alex",
      userId: "alex",
      sessionToken: "token-session-alex",
    });
    await foreign.service.revokeAllBrowserSessions({
      userId: "sam",
      exceptSessionId: "session-alex",
    });

    expect(foreign.memory.db.Session.map(({ id }) => id)).toEqual(["session-alex"]);
    expect(foreign.revoked).toEqual([
      { userId: "sam", browserSessionIds: ["session-1", "session-2", "session-3"] },
    ]);
    expect(values.has(SAMS_INDEX)).toBe(false);
  });

  it("still ends every session when the docs keys cannot be revoked, then reports the failure", async () => {
    const { service, memory } = world({ docsKeysDown: true });

    await expect(service.revokeAllBrowserSessions({ userId: "sam" })).rejects.toThrow(
      "api-key unavailable",
    );

    expect(memory.db.Session).toEqual([]);
  });
});
