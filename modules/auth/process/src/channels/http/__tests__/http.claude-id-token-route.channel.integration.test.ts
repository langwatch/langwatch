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

/** Claude's ID token for an address it did not vouch for: `email_verified` left out. */
const unvouchedIdToken = (nonce: string): string => {
  const now = Math.floor(Date.now() / 1_000);
  const header = base64urlJson({ alg: "ES256", kid: "claude-key", typ: "JWT" });
  const payload = base64urlJson({
    iss: issuer,
    aud: CLIENT_ID,
    sub: randomUUID(),
    email: "sam@acme.test",
    name: "Sam",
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
  const documents = new Map<string, () => unknown>([
    [
      "/.well-known/openid-configuration",
      () => ({
        issuer,
        authorization_endpoint: `${issuer}/oauth/authorize`,
        token_endpoint: `${issuer}/v1/oauth/token`,
        jwks_uri: `${issuer}/jwks.json`,
        id_token_signing_alg_values_supported: ["ES256"],
      }),
    ],
    ["/jwks.json", () => ({ keys: [jwk] })],
  ]);
  idp = createServer((request, response) => {
    const document = documents.get(request.url ?? "");
    if (!document) return void response.writeHead(404).end();
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify(document()));
  });
  await new Promise<void>((resolve) => idp.listen(0, "127.0.0.1", resolve));
  issuer = `http://127.0.0.1:${(idp.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => idp.close(() => resolve()));
});

function buildAuth({ guarded }: { guarded: boolean }) {
  const db: Record<string, Record<string, unknown>[]> = {
    user: [],
    session: [],
    account: [],
    verification: [],
  };
  const auth = betterAuth({
    baseURL: BASE_URL,
    secret: "test-secret-test-secret-test-secret",
    database: memoryAdapter(db),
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
        idToken: { token: unvouchedIdToken(nonce), nonce },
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
