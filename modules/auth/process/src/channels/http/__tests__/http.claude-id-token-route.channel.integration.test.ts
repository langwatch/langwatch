/**
 * @vitest-environment node
 * A Claude ID token posted straight to better-auth's social routes is refused before any account
 * is read or written (ADR-268 decision 3): the real pipeline, Claude mounted from local discovery.
 * @see modules/auth/specs/sign-in-with-claude.feature
 */
import { generateKeyPairSync, type KeyObject, randomUUID, sign } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { normalizedRequestPathname } from "@langwatch/auth-contract";
import { betterAuth } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";
import { createAuthMiddleware } from "better-auth/api";
import { genericOAuth } from "better-auth/plugins/generic-oauth";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { refuseClaudeIdTokenRequest } from "../http.better-auth.channel.ts";

const BASE_URL = "http://localhost:3000";
const CLIENT_ID = "claude-client";

let idp: Server;
let issuer: string;
let signingKey: KeyObject;

const base64urlJson = (value: unknown): string =>
  Buffer.from(JSON.stringify(value)).toString("base64url");

/** Claude's ID token; unvouched leaves `email_verified` out, as Claude does for an unproven one. */
const claudeIdToken = ({ nonce, vouched }: { nonce: string; vouched: boolean }): string => {
  const now = Math.floor(Date.now() / 1_000);
  const header = base64urlJson({ alg: "ES256", kid: "claude-key", typ: "JWT" });
  const payload = base64urlJson({
    iss: issuer,
    aud: CLIENT_ID,
    sub: randomUUID(),
    email: "sam@acme.test",
    name: "Sam",
    ...(vouched ? { email_verified: true } : {}),
    nonce,
    iat: now,
    nbf: now,
    exp: now + 600,
  });
  const signature = sign("sha256", Buffer.from(`${header}.${payload}`), {
    key: signingKey,
    dsaEncoding: "ieee-p1363",
  });
  return `${header}.${payload}.${signature.toString("base64url")}`;
};

beforeAll(async () => {
  const keys = generateKeyPairSync("ec", { namedCurve: "P-256" });
  signingKey = keys.privateKey;
  const jwk = { ...keys.publicKey.export({ format: "jwk" }), alg: "ES256", kid: "claude-key" };
  const discovery = () => ({
    issuer,
    authorization_endpoint: `${issuer}/oauth/authorize`,
    token_endpoint: `${issuer}/v1/oauth/token`,
    jwks_uri: `${issuer}/jwks.json`,
    id_token_signing_alg_values_supported: ["ES256"],
  });
  idp = createServer((request, response) => {
    let body: unknown;
    if (request.url === "/.well-known/openid-configuration") body = discovery();
    else if (request.url === "/jwks.json") body = { keys: [jwk] };
    else return void response.writeHead(404).end();
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify(body));
  });
  await new Promise<void>((resolve) => idp.listen(0, "127.0.0.1", resolve));
  issuer = `http://127.0.0.1:${(idp.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => idp.close(() => resolve()));
});

function buildAuth({ guarded }: { guarded: boolean }) {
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
            clientId: CLIENT_ID,
            clientSecret: "claude-secret",
            discoveryUrl: `${issuer}/.well-known/openid-configuration`,
            requireIdTokenVerification: true,
          },
        ],
      }),
    ],
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        if (!guarded) return;
        refuseClaudeIdTokenRequest({
          pathname: normalizedRequestPathname(ctx.request?.url ?? ""),
          body: ctx.body,
        });
      }),
    },
  });
  return { auth, db };
}

const postIdToken = (auth: ReturnType<typeof buildAuth>["auth"]) => {
  const nonce = randomUUID();
  return auth.handler(
    new Request(`${BASE_URL}/api/auth/sign-in/social`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        provider: "claude",
        idToken: { token: claudeIdToken({ nonce, vouched: false }), nonce },
      }),
    }),
  );
};

describe("a Claude ID token posted to better-auth's social sign-in", () => {
  describe("given better-auth on its own", () => {
    it("would make an account from it, which is the route this hook closes", async () => {
      const { auth, db } = buildAuth({ guarded: false });

      const response = await postIdToken(auth);

      expect(response.status).toBe(200);
      expect(db.user).toEqual([expect.objectContaining({ email: "sam@acme.test" })]);
    });
  });

  describe("given the before-hook this channel mounts", () => {
    /** @scenario "A Claude ID token handed to better-auth directly is refused" */
    it("refuses it before any account is read or written", async () => {
      const { auth, db } = buildAuth({ guarded: true });

      const response = await postIdToken(auth);

      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ code: "CLAUDE_ID_TOKEN_UNSUPPORTED" });
      expect(db.user).toHaveLength(0);
      expect(db.account).toHaveLength(0);
      expect(db.session).toHaveLength(0);
    });
  });
});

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

const postLinkIdToken = ({
  auth,
  cookie,
}: {
  auth: ReturnType<typeof buildAuth>["auth"];
  cookie: string;
}) => {
  const nonce = randomUUID();
  return auth.handler(
    new Request(`${BASE_URL}/api/auth/link-social`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({
        provider: "claude",
        idToken: { token: claudeIdToken({ nonce, vouched: true }), nonce },
      }),
    }),
  );
};

describe("a Claude ID token posted to better-auth's link-social", () => {
  describe("given better-auth on its own", () => {
    it("would link a Claude account from it, which is the route this hook closes", async () => {
      const { auth, db } = buildAuth({ guarded: false });
      const cookie = await signedInCookie({ auth, db });

      const response = await postLinkIdToken({ auth, cookie });

      expect(response.status).toBe(200);
      expect(db.account.some((account) => account.providerId === "claude")).toBe(true);
    });
  });

  describe("given the before-hook this channel mounts", () => {
    /** @scenario "A Claude ID token handed to better-auth directly is refused" */
    it("refuses it for a signed-in person and links nothing", async () => {
      const { auth, db } = buildAuth({ guarded: true });
      const cookie = await signedInCookie({ auth, db });
      const accountsBefore = db.account.length;
      const response = await postLinkIdToken({ auth, cookie });

      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ code: "CLAUDE_ID_TOKEN_UNSUPPORTED" });
      expect(db.account).toHaveLength(accountsBefore);
      expect(db.account.some((account) => account.providerId === "claude")).toBe(false);
    });
  });
});
