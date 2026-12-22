/**
 * @vitest-environment node
 * A Claude sign-in or link started straight at better-auth is refused while the deployment does
 * not offer Claude (its release flag off): the real pipeline, Claude mounted from local discovery.
 * @see modules/auth/specs/sign-in-with-claude.feature
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { normalizedRequestPathname } from "@langwatch/auth-contract";
import { betterAuth } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";
import { createAuthMiddleware } from "better-auth/api";
import { genericOAuth } from "better-auth/plugins/generic-oauth";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { refuseUnofferedClaudeStart } from "../http.better-auth.channel.ts";

const BASE_URL = "http://localhost:3000";

let idp: Server;
let issuer: string;

beforeAll(async () => {
  idp = createServer((request, response) => {
    if (request.url !== "/.well-known/openid-configuration") {
      return void response.writeHead(404).end();
    }
    response.writeHead(200, { "content-type": "application/json" });
    response.end(
      JSON.stringify({
        issuer,
        authorization_endpoint: `${issuer}/oauth/authorize`,
        token_endpoint: `${issuer}/v1/oauth/token`,
        jwks_uri: `${issuer}/jwks.json`,
      }),
    );
  });
  await new Promise<void>((resolve) => idp.listen(0, "127.0.0.1", resolve));
  issuer = `http://127.0.0.1:${(idp.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => idp.close(() => resolve()));
});

function buildAuth({ offered }: { offered: readonly string[] }) {
  type Rows = Record<string, unknown>[];
  const db: { user: Rows; session: Rows; account: Rows; verification: Rows } = {
    user: [],
    session: [],
    account: [],
    verification: [],
  };
  const auth = betterAuth({
    baseURL: BASE_URL,
    secret: "test-secret-test-secret-test-secret",
    database: memoryAdapter(db),
    emailAndPassword: { enabled: true },
    plugins: [
      genericOAuth({
        config: [
          {
            providerId: "claude",
            clientId: "claude-client",
            clientSecret: "claude-secret",
            discoveryUrl: `${issuer}/.well-known/openid-configuration`,
            pkce: true,
          },
        ],
      }),
    ],
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        await refuseUnofferedClaudeStart({
          pathname: normalizedRequestPathname(ctx.request?.url ?? ""),
          body: ctx.body,
          offeredSocialMethodIds: async () => offered,
        });
      }),
    },
  });
  return { auth, db };
}

const signedInCookie = async ({ auth, db }: ReturnType<typeof buildAuth>) => {
  const response = await auth.handler(
    new Request(`${BASE_URL}/api/auth/sign-up/email`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "sam@acme.test", password: "a-long-password-1", name: "Sam" }),
    }),
  );
  for (const user of db.user) user.emailVerified = true;
  return response.headers
    .getSetCookie()
    .map((cookie) => cookie.split(";")[0])
    .join("; ");
};

/** better-auth 1.7 serves genericOAuth's providers on the social routes: Claude's doors. */
const STARTS = [
  { route: "/sign-in/social", body: { provider: "claude" }, signedIn: false },
  { route: "/link-social", body: { provider: "claude" }, signedIn: true },
] as const;

/** The generic OAuth plugin's own spellings, which better-auth 1.7 no longer serves. */
const GENERIC_OAUTH_STARTS = [
  { route: "/sign-in/oauth2", body: { providerId: "claude" }, signedIn: false },
  { route: "/oauth2/link", body: { providerId: "claude" }, signedIn: true },
] as const;

async function start({
  built,
  route,
  body,
  signedIn,
}: {
  built: ReturnType<typeof buildAuth>;
  route: string;
  body: Record<string, string>;
  signedIn: boolean;
}) {
  const cookie = signedIn ? await signedInCookie(built) : "";
  const statesBefore = built.db.verification.length;
  const response = await built.auth.handler(
    new Request(`${BASE_URL}/api/auth${route}`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}) },
      body: JSON.stringify({ ...body, callbackURL: "/" }),
    }),
  );
  return { response, statesWritten: built.db.verification.length - statesBefore };
}

describe("a Claude start posted straight to better-auth", () => {
  describe("given the deployment does not offer Claude", () => {
    /** @scenario "With the flag off, a Claude sign-in or link started directly is refused" */
    it.each(STARTS)("refuses $route before anything is sent to Claude", async (request) => {
      const built = buildAuth({ offered: ["google"] });

      const { response, statesWritten } = await start({ built, ...request });

      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ code: "CLAUDE_SIGN_IN_UNAVAILABLE" });
      expect(statesWritten).toBe(0);
    });
  });

  describe("given the deployment offers Claude", () => {
    /** @scenario "With the flag off, a Claude sign-in or link started directly is refused" */
    it.each(STARTS)("sends $route on to Claude", async (request) => {
      const built = buildAuth({ offered: ["google", "claude"] });

      const { response, statesWritten } = await start({ built, ...request });

      expect(response.status).toBe(200);
      expect((await response.json()) as { url: string }).toMatchObject({
        url: expect.stringContaining(`${issuer}/oauth/authorize`),
      });
      expect(statesWritten).toBe(1);
    });
  });

  describe("given the generic OAuth spellings of a start", () => {
    /** Not the gate: these routes are absent here; the rule's unit test holds their spelling. */
    it.each(GENERIC_OAUTH_STARTS)(
      "$route is no door to Claude in this better-auth",
      async (request) => {
        const built = buildAuth({ offered: ["google"] });

        const { response, statesWritten } = await start({ built, ...request });

        expect(response.status).not.toBe(200);
        expect(statesWritten).toBe(0);
      },
    );
  });
});
