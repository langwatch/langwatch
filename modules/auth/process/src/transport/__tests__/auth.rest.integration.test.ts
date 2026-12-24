/**
 * @vitest-environment node
 * The `/api/auth` family over the real declaration and REST runtime.
 * @see specs/auth/auth-rest-family-mounted.feature
 */
import { ProjectInvalidCredentialsError, ProjectMissingCredentialsError } from "@langwatch/api";
import type { ApiKeyApi, ResolvedApiKeyCredential } from "@langwatch/api-key-contract";
import {
  BearerIdentity,
  bindMiddlewareContext,
  callerAddressContext,
  RestHost,
} from "@langwatch/api/rest";
import { HumanCheckFailedError, HumanCheckUnavailableError } from "@langwatch/auth-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { restTestAuthorization } from "@langwatch/test-harness/trpc-members";
import { describe, expect, it, vi } from "vitest";

import type { AuthSessionPoll } from "../../rules/auth-session-poll.rules.ts";
import { ProjectAuthTokenService } from "../../services/project-auth-token.service.ts";
import { authRest, type AuthDoorApi } from "../auth.rest.ts";

const BASE_URL = "https://app.test";

/** The address the door resolved for every request in this file. */
const RESOLVED_CALLER = "198.51.100.11";

const ACME_CREDENTIAL: ResolvedApiKeyCredential = {
  type: "legacyProjectKey",
  project: {
    id: "project-1",
    name: "Acme",
    slug: "acme",
    teamId: "team-1",
    organizationId: "org-1",
    isPersonal: false,
    ownerUserId: null,
    kind: "application",
  },
};

const SIGNED_IN: AuthSessionPoll = {
  document: {
    session: { expiresAt: "2026-01-01T00:00:00.000Z" },
    user: { id: "user-1", email: "bob@example.com", name: "Bob", image: null },
    cacheKey: "this-epochs-key",
    previousCacheKey: "last-epochs-key",
  },
};

function authWorld(overrides: Partial<AuthDoorApi> = {}) {
  const betterAuthHandshake = vi.fn<(request: Request) => Promise<Response>>(async () =>
    Response.json({ handledByBetterAuth: true }),
  );
  const revokeSessionFromCookies = vi.fn<(input: { cookie: string | undefined }) => Promise<void>>(
    async () => {},
  );
  const door: AuthDoorApi = {
    validateProjectAuthToken: async () => ({ projectSlug: "acme" }),
    getSessionByCookie: async () => SIGNED_IN,
    revokeSessionFromCookies,
    betterAuthHandshake,
    baseUrl: () => BASE_URL,
    federatedLogout: async () => null,
    ...overrides,
  };
  const closed = BearerIdentity.create({ name: "unconfigured", token: void 0 });
  const host = RestHost.create({
    authz: restTestAuthorization().forRequest(),
    identities: {
      project: closed,
      organization: closed,
      api_key: closed,
      instance_admin: closed,
      browser: closed,
    },
    bearers: () => closed,
    audit: { record: async () => {} },
    middlewareContext: [bindMiddlewareContext(callerAddressContext, () => RESOLVED_CALLER)],
  });
  host.mount(authRest.router(), () => door);

  return { app: host.app, betterAuthHandshake, revokeSessionFromCookies };
}

describe("given the /api/auth family mounted on a process's own doors", () => {
  describe("when the browser reads the session endpoint", () => {
    /** @scenario "The browser can read who is signed in" */
    it("answers the session document, never cached, rather than falling through to the catch-all", async () => {
      const getSessionByCookie = vi.fn<AuthDoorApi["getSessionByCookie"]>(async () => SIGNED_IN);
      const world = authWorld({ getSessionByCookie });

      const response = await world.app.request(`${BASE_URL}/api/auth/session`, {
        headers: { cookie: "better-auth.session_token=abc" },
      });

      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("no-store, must-revalidate");
      await expect(response.json()).resolves.toEqual(SIGNED_IN.document);
      expect(getSessionByCookie).toHaveBeenCalledWith({ cookie: "better-auth.session_token=abc" });
      expect(world.betterAuthHandshake).not.toHaveBeenCalled();
    });

    it("answers a bare null for a request carrying no session", async () => {
      const world = authWorld({ getSessionByCookie: async () => ({ document: null }) });

      const response = await world.app.request(`${BASE_URL}/api/auth/session`);

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toBeNull();
    });
  });

  describe("when a legacy client presents a project token", () => {
    it("names the project it belongs to, counted against the resolved caller, not a claimed hop", async () => {
      const validateProjectAuthToken = vi.fn<AuthDoorApi["validateProjectAuthToken"]>(async () => ({
        projectSlug: "acme",
      }));
      const world = authWorld({ validateProjectAuthToken });

      const response = await world.app.request(`${BASE_URL}/api/auth/validate`, {
        method: "POST",
        headers: { "x-auth-token": "tok", "x-forwarded-for": "1.1.1.1, 2.2.2.2" },
      });

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual({ projectSlug: "acme" });
      expect(validateProjectAuthToken).toHaveBeenCalledWith({
        token: "tok",
        callerAddress: RESOLVED_CALLER,
      });
    });

    /** @scenario "The legacy token check counts the resolved address" */
    it("keys its rate limit on the resolved caller, never the forged forwarding header", async () => {
      const counted: string[] = [];
      const tokens = ProjectAuthTokenService.create({
        apiKeys: createApiFixture<ApiKeyApi>({
          findResolvedToken: async () => ACME_CREDENTIAL,
        }),
        rateLimiter: {
          check: async (key) => {
            counted.push(key);
            return { allowed: true };
          },
        },
      });
      const world = authWorld({
        validateProjectAuthToken: (input) => tokens.validateProjectAuthToken(input),
      });

      const response = await world.app.request(`${BASE_URL}/api/auth/validate`, {
        method: "POST",
        headers: { "x-auth-token": "tok", "x-forwarded-for": "203.0.113.66" },
      });

      expect(response.status).toBe(200);
      expect(counted).toEqual([`auth-validate:ip:${RESOLVED_CALLER}`]);
    });

    it("takes the empty JSON body the Python SDK's login sends", async () => {
      const world = authWorld();

      const response = await world.app.request(`${BASE_URL}/api/auth/validate`, {
        method: "POST",
        headers: { "x-auth-token": "tok", "content-type": "application/json" },
        body: "{}",
      });

      expect(response.status).toBe(200);
    });

    it("refuses a request carrying no token at all with the handled 401", async () => {
      const world = authWorld({
        validateProjectAuthToken: async () => {
          throw new ProjectMissingCredentialsError();
        },
      });

      const response = await world.app.request(`${BASE_URL}/api/auth/validate`, { method: "POST" });

      expect(response.status).toBe(401);
      await expect(response.json()).resolves.toMatchObject({ code: "missing_credentials" });
    });

    it("refuses a token that names no project with the handled 401", async () => {
      const world = authWorld({
        validateProjectAuthToken: async () => {
          throw new ProjectInvalidCredentialsError();
        },
      });

      const response = await world.app.request(`${BASE_URL}/api/auth/validate`, {
        method: "POST",
        headers: { "x-auth-token": "tok" },
      });

      expect(response.status).toBe(401);
      await expect(response.json()).resolves.toMatchObject({ code: "invalid_credentials" });
    });
  });

  describe("when the browser signs out", () => {
    it("revokes the session its cookies name and expires every cookie in both spellings", async () => {
      const world = authWorld();

      const response = await world.app.request(`${BASE_URL}/api/auth/logout`, {
        method: "POST",
        headers: { cookie: "better-auth.session_token=abc" },
      });

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual({ success: true });
      expect(world.revokeSessionFromCookies).toHaveBeenCalledWith({
        cookie: "better-auth.session_token=abc",
      });
      expect(response.headers.getSetCookie()).toHaveLength(6);
    });

    it("sends a GET sign-out to the local sign-in page where no federation answers", async () => {
      const world = authWorld();

      const response = await world.app.request(`${BASE_URL}/api/auth/logout`, {
        headers: { cookie: "better-auth.session_token=abc" },
      });

      expect(response.status).toBe(302);
      expect(response.headers.get("location")).toBe("/auth/signin?signedOut=1");
    });

    it.each(["GET", "POST"])(
      "answers a %s whose revocation failed with an error, clearing nothing",
      async (method) => {
        const federatedLogout = vi.fn(async () => null);
        const world = authWorld({ federatedLogout });
        world.revokeSessionFromCookies.mockRejectedValueOnce(
          new Error("session store unavailable"),
        );

        const response = await world.app.request(`${BASE_URL}/api/auth/logout`, {
          method,
          headers: { cookie: "better-auth.session_token=abc" },
        });

        expect(response.status).toBe(500);
        expect(response.headers.get("location")).toBeNull();
        expect(response.headers.getSetCookie()).toEqual([]);
        expect(federatedLogout).not.toHaveBeenCalled();
      },
    );

    it("lets the same cookie retry after a temporary revocation failure", async () => {
      const world = authWorld();
      world.revokeSessionFromCookies.mockRejectedValueOnce(new Error("session store unavailable"));
      const logout = () =>
        world.app.request(`${BASE_URL}/api/auth/logout`, {
          headers: { cookie: "better-auth.session_token=abc" },
        });

      expect((await logout()).status).toBe(500);
      const retry = await logout();

      expect(retry.status).toBe(302);
      expect(world.revokeSessionFromCookies).toHaveBeenCalledTimes(2);
    });

    it.each([
      ["GET", "cross-site"],
      ["GET", "same-site"],
      ["POST", "cross-site"],
    ])("refuses a %s sign-out another site started (%s), ending nothing", async (method, site) => {
      const world = authWorld();

      const response = await world.app.request(`${BASE_URL}/api/auth/logout`, {
        method,
        headers: { cookie: "better-auth.session_token=abc", "sec-fetch-site": site },
      });

      expect(response.status).toBe(403);
      await expect(response.json()).resolves.toMatchObject({ code: "cross_origin_refused" });
      expect(world.revokeSessionFromCookies).not.toHaveBeenCalled();
    });

    it("signs out a navigation from our own pages", async () => {
      const world = authWorld();

      const response = await world.app.request(`${BASE_URL}/api/auth/logout`, {
        headers: { cookie: "better-auth.session_token=abc", "sec-fetch-site": "same-origin" },
      });

      expect(response.status).toBe(302);
      expect(world.revokeSessionFromCookies).toHaveBeenCalled();
    });

    it("follows the federated target where the deployment resolves one", async () => {
      const world = authWorld({ federatedLogout: async () => "https://idp.test/logout" });

      const response = await world.app.request(`${BASE_URL}/api/auth/logout`);

      expect(response.headers.get("location")).toBe("https://idp.test/logout");
    });
  });

  describe("when a sign-in call reaches the catch-all", () => {
    /** @scenario "The Better Auth catch-all serves the sign-in call" */
    it("is answered by the Better Auth handshake this process composed", async () => {
      const world = authWorld();

      const response = await world.app.request(`${BASE_URL}/api/auth/sign-in/email`, {
        method: "POST",
        headers: { origin: BASE_URL },
      });

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual({ handledByBetterAuth: true });
      expect(world.betterAuthHandshake).toHaveBeenCalledTimes(1);
    });
  });

  describe("when the door refuses a provider sign-in start its human check", () => {
    /** @scenario "A provider sign-in refusal is answered with its own status and code" */
    it.each([
      [
        "a missing or failed check",
        () => new HumanCheckFailedError({ reason: "missing" }),
        403,
        "auth_human_check_failed",
      ],
      [
        "Cloudflare not answering",
        () => new HumanCheckUnavailableError(),
        503,
        "auth_human_check_unavailable",
      ],
    ] as const)(
      "answers %s with its own status and code",
      async (_label, refusal, status, code) => {
        const world = authWorld({
          betterAuthHandshake: async () => {
            throw refusal();
          },
        });

        const response = await world.app.request(`${BASE_URL}/api/auth/sign-in/social`, {
          method: "POST",
          headers: { origin: BASE_URL, "content-type": "application/json" },
          body: JSON.stringify({ provider: "google" }),
        });

        expect(response.status).toBe(status);
        expect(JSON.stringify(await response.json())).toContain(`"code":"${code}"`);
      },
    );
  });
});
