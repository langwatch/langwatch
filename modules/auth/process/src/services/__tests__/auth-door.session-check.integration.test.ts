/**
 * @vitest-environment node
 * The `/api/auth` door holds Better Auth's own endpoints to the module's session check (ADR-210):
 * auth composed with a real Better Auth over memory repositories, the user module a double.
 * Spec: modules/auth/specs/retired-person-session.feature
 */
import { instantiateRepositories } from "@langwatch/process";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { UserApi, UserProfile } from "@langwatch/user-contract";
import { describe, expect, it } from "vitest";

import {
  composedAuth,
  SEAM_BASE,
  sessionCookie,
} from "../../app/__tests__/support/seam-auth-app.ts";
import { authRepositories } from "../../repositories/auth-repositories.registry.ts";
import { presentedSessionCookie } from "../../rules/session-cookie.rules.ts";

const PERSON = { email: "dana@company.test", password: "correct-horse-battery", name: "Dana" };

/**
 * Auth composed over its memory tier with a real Better Auth, signed in as one person. The door
 * runs the module's own session check; the user module's answers come from `people`.
 */
async function signedInPerson() {
  const repositories = instantiateRepositories(authRepositories, { tier: "memory", members: {} });
  const people = new Map<string, UserProfile>();
  let readsFail = false;
  const users = createApiFixture<UserApi>(
    {
      hasAnyAccount: async () => true,
      findById: async ({ id }) => {
        if (readsFail) throw new Error("user store unavailable");
        return people.get(id) ?? null;
      },
    },
    "UserApi",
  );
  const auth = await composedAuth({ repositories, users });
  const { user } = await auth.transport.api.signUpEmail({ body: PERSON });
  people.set(user.id, {
    id: user.id,
    name: PERSON.name,
    email: PERSON.email,
    emailVerified: true,
    image: null,
    pendingSsoSetup: false,
    createdAt: new Date(0),
    updatedAt: new Date(0),
    lastLoginAt: null,
    deactivatedAt: null,
  });
  const signedIn = await auth.call("/sign-in/email", {
    body: { email: PERSON.email, password: PERSON.password },
  });
  expect(signedIn.status).toBe(200);

  const cookie = sessionCookie(signedIn);
  const presented = presentedSessionCookie(new Headers({ cookie }));

  return {
    auth,
    userId: user.id,
    cookie,
    deactivate: () => {
      const stored = people.get(user.id)!;
      people.set(user.id, { ...stored, deactivatedAt: new Date(0) });
    },
    failPersonReads: () => {
      readsFail = true;
    },
    storedTokens: () => repositories.sessions.findTokensForUser({ userId: user.id }),
    cachedCopy: () =>
      repositories.betterAuthSecondaryStorage.get(
        presented.kind === "present" ? presented.token : "",
      ),
    throughDoor: ({ path, cookie, body }: { path: string; cookie?: string; body?: unknown }) =>
      auth.app.betterAuthHandshake(
        new Request(`${SEAM_BASE}/api/auth${path}`, {
          method: body === undefined ? "GET" : "POST",
          headers: {
            origin: SEAM_BASE,
            "content-type": "application/json",
            ...(cookie ? { cookie } : {}),
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        }),
      ),
  };
}

describe("given the browser calls a Better Auth endpoint with a session cookie", () => {
  /** @scenario A Better Auth endpoint is not handed a session the session check refuses */
  it("hands Better Auth the request without the session cookie the check refused", async () => {
    const world = await signedInPerson();
    world.deactivate();

    const throughDoor = await world.throughDoor({ path: "/get-session", cookie: world.cookie });
    const direct = await world.auth.call("/get-session", { cookie: world.cookie });

    await expect(throughDoor.json()).resolves.toBeNull();
    await expect(direct.json()).resolves.toMatchObject({ user: { id: world.userId } });
    expect(await world.storedTokens()).not.toHaveLength(0);
    expect(await world.cachedCopy()).not.toBeNull();
  });

  /** @scenario A Better Auth endpoint keeps a session the session check accepts */
  it("hands Better Auth the session cookie unchanged when the check accepts it", async () => {
    const world = await signedInPerson();

    const throughDoor = await world.throughDoor({ path: "/get-session", cookie: world.cookie });

    await expect(throughDoor.json()).resolves.toMatchObject({ user: { id: world.userId } });
  });

  /** @scenario Signing out through Better Auth keeps the cookie so its copies go */
  it("keeps the cookie on a sign-out, so Better Auth deletes its own copies", async () => {
    const world = await signedInPerson();
    world.deactivate();

    const signedOut = await world.throughDoor({
      path: "/sign-out",
      cookie: world.cookie,
      body: {},
    });
    const direct = await world.auth.call("/get-session", { cookie: world.cookie });

    expect(signedOut.status).toBe(200);
    await expect(direct.json()).resolves.toBeNull();
    expect(await world.cachedCopy()).toBeNull();
  });

  /** @scenario A session check that cannot answer leaves the session off Better Auth's request */
  it("hands Better Auth no session cookie when the session check fails", async () => {
    const world = await signedInPerson();
    world.failPersonReads();

    const throughDoor = await world.throughDoor({ path: "/get-session", cookie: world.cookie });
    const signIn = await world.throughDoor({
      path: "/sign-in/email",
      cookie: world.cookie,
      body: { email: PERSON.email, password: PERSON.password },
    });

    expect(throughDoor.status).toBe(200);
    await expect(throughDoor.json()).resolves.toBeNull();
    expect(signIn.status).toBe(200);
    expect(sessionCookie(signIn)).toContain("session_token");
  });
});
