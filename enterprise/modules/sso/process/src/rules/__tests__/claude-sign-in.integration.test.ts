// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
/**
 * Sign in with Claude over the config this module builds, against a local identity provider that
 * answers the way Anthropic's does: ES256 ID tokens, no userinfo endpoint, PKCE S256,
 * client_secret_post, `email_verified` true or absent. Spec: modules/auth/specs/sign-in-with-claude.feature
 */
import { createHash, generateKeyPairSync, type KeyObject, randomUUID, sign } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

import { betterAuth } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";
import { genericOAuth } from "better-auth/plugins/generic-oauth";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";

import { buildSocialGenericOAuthConfigs } from "../sign-in-providers.rules.ts";

type Person = { email: string; emailVerified: boolean };
type TokenVariant = "valid" | "wrong-signature" | "wrong-nonce";

const BASE_URL = "http://localhost:3000";
const CLIENT_ID = "claude-client";
const CLIENT_SECRET = "claude-secret";
const VERIFIED: Person = { email: "sam@acme.test", emailVerified: true };

const codes = new Map<
  string,
  { nonce: string; challenge: string; person: Person; variant: TokenVariant }
>();
const tokenRequests: { body: URLSearchParams; authorization: string | undefined }[] = [];
const authorizationResponseSchema = z.object({ url: z.string().url() });

let idp: Server;
let issuer: string;
let signingKey: KeyObject;
let wrongSigningKey: KeyObject;

const json = (response: ServerResponse, status: number, value: unknown) => {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(value));
};

const base64urlJson = (value: unknown): string =>
  Buffer.from(JSON.stringify(value)).toString("base64url");

/** An ES256 ID token as Anthropic mints one: `email_verified` is true or left out, never false. */
const idTokenFor = ({
  nonce,
  person,
  variant,
}: {
  nonce: string;
  person: Person;
  variant: TokenVariant;
}): string => {
  const now = Math.floor(Date.now() / 1_000);
  const header = base64urlJson({ alg: "ES256", kid: "claude-key", typ: "JWT" });
  const payload = base64urlJson({
    iss: issuer,
    aud: CLIENT_ID,
    sub: createHash("sha256").update(`${CLIENT_ID}|${person.email}`).digest("base64url"),
    email: person.email,
    ...(person.emailVerified ? { email_verified: true } : {}),
    name: "Sam",
    nonce: variant === "wrong-nonce" ? "another-nonce" : nonce,
    auth_time: now,
    amr: ["pwd"],
    jti: randomUUID(),
    iat: now,
    nbf: now,
    exp: now + 600,
  });
  const input = `${header}.${payload}`;
  const key = variant === "wrong-signature" ? wrongSigningKey : signingKey;
  const signature = sign("sha256", Buffer.from(input), { key, dsaEncoding: "ieee-p1363" });
  return `${input}.${signature.toString("base64url")}`;
};

const readBody = (request: IncomingMessage): Promise<string> =>
  new Promise((resolve) => {
    let value = "";
    request.setEncoding("utf8");
    request.on("data", (chunk: string) => (value += chunk));
    request.on("end", () => resolve(value));
  });

const startIdentityProvider = async (): Promise<void> => {
  const keys = generateKeyPairSync("ec", { namedCurve: "P-256" });
  signingKey = keys.privateKey;
  wrongSigningKey = generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey;
  const publicJwk = {
    ...keys.publicKey.export({ format: "jwk" }),
    alg: "ES256",
    kid: "claude-key",
    use: "sig",
  };

  idp = createServer(async (request, response) => {
    const url = new URL(request.url ?? "/", `http://${request.headers.host}`);
    if (url.pathname === "/.well-known/openid-configuration") {
      return json(response, 200, {
        issuer,
        authorization_endpoint: `${issuer}/oauth/authorize`,
        token_endpoint: `${issuer}/v1/oauth/token`,
        jwks_uri: `${issuer}/jwks.json`,
        response_types_supported: ["code"],
        code_challenge_methods_supported: ["S256"],
        id_token_signing_alg_values_supported: ["ES256"],
        token_endpoint_auth_methods_supported: ["client_secret_post"],
        authorization_response_iss_parameter_supported: true,
      });
    }
    if (url.pathname === "/jwks.json") return json(response, 200, { keys: [publicJwk] });
    if (url.pathname === "/v1/oauth/token") {
      const body = new URLSearchParams(await readBody(request));
      tokenRequests.push({ body, authorization: request.headers.authorization });
      const pending = codes.get(body.get("code") ?? "");
      const verifier = body.get("code_verifier") ?? "";
      const challenge = createHash("sha256").update(verifier).digest("base64url");
      if (!pending || challenge !== pending.challenge) {
        return json(response, 400, { error: "invalid_grant" });
      }
      if (request.headers.authorization || body.get("client_secret") !== CLIENT_SECRET) {
        return json(response, 401, { error: "invalid_client" });
      }
      return json(response, 200, {
        access_token: `access-${randomUUID()}`,
        token_type: "Bearer",
        expires_in: 600,
        id_token: idTokenFor(pending),
      });
    }
    response.writeHead(404).end();
  });

  await new Promise<void>((resolve) => idp.listen(0, "127.0.0.1", resolve));
  const address = idp.address();
  if (!address || typeof address === "string") {
    throw new Error("the identity provider bound no port");
  }
  issuer = `http://127.0.0.1:${(address satisfies AddressInfo).port}`;
};

/** The deployment's own Claude config, pointed at the local provider's discovery document. */
const buildHarness = ({ existingUser }: { existingUser?: Person } = {}) => {
  const [built] = buildSocialGenericOAuthConfigs({
    provider: "google",
    baseUrl: BASE_URL,
    claudeClientId: CLIENT_ID,
    claudeClientSecret: CLIENT_SECRET,
  });
  if (!built) throw new Error("the deployment built no Claude provider");

  const db: Record<string, Record<string, unknown>[]> = {
    user: existingUser
      ? [
          {
            id: "user_existing",
            email: existingUser.email,
            emailVerified: true,
            name: "Sam",
            createdAt: new Date(),
            updatedAt: new Date(),
          },
        ]
      : [],
    session: [],
    account: [],
    verification: [],
  };
  const auth = betterAuth({
    baseURL: BASE_URL,
    secret: "test-secret-test-secret-test-secret",
    database: memoryAdapter(db),
    emailAndPassword: { enabled: true },
    account: { accountLinking: { enabled: true } },
    plugins: [
      genericOAuth({
        config: [
          {
            ...built,
            discoveryUrl: `${issuer}/.well-known/openid-configuration`,
          },
        ],
      }),
    ],
  });
  return { auth, db };
};

const signInWith = async ({
  auth,
  person,
  variant = "valid",
  iss = "issuer",
}: {
  auth: ReturnType<typeof buildHarness>["auth"];
  person: Person;
  variant?: TokenVariant;
  /** What the redirect's `iss` says: the issuer, another one, or nothing. */
  iss?: "issuer" | "other" | "none";
}) => {
  const started = await auth.handler(
    new Request(`${BASE_URL}/api/auth/sign-in/social`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ provider: "claude", disableRedirect: true }),
    }),
  );
  const authorization = new URL(authorizationResponseSchema.parse(await started.json()).url);
  const code = `code-${randomUUID()}`;
  codes.set(code, {
    nonce: authorization.searchParams.get("nonce") ?? "",
    challenge: authorization.searchParams.get("code_challenge") ?? "",
    person,
    variant,
  });
  const callback = new URL(`${BASE_URL}/api/auth/callback/claude`);
  callback.searchParams.set("code", code);
  callback.searchParams.set("state", authorization.searchParams.get("state") ?? "");
  if (iss !== "none") {
    callback.searchParams.set("iss", iss === "issuer" ? issuer : "https://attacker.test/users");
  }
  const cookie = started.headers
    .getSetCookie()
    .map((value) => value.split(";", 1)[0])
    .join("; ");
  const response = await auth.handler(
    new Request(callback, { headers: { cookie }, redirect: "manual" }),
  );
  return { authorization, response };
};

/** Signs a password account up for `email`, then links Claude to it the way settings does. */
const linkWith = async ({
  auth,
  email,
  person,
}: {
  auth: ReturnType<typeof buildHarness>["auth"];
  email: string;
  person: Person;
}) => {
  const signedUp = await auth.handler(
    new Request(`${BASE_URL}/api/auth/sign-up/email`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, password: "a-long-password-1", name: "Sam" }),
    }),
  );
  const sessionCookie = cookiesOf(signedUp);
  const started = await auth.handler(
    new Request(`${BASE_URL}/api/auth/link-social`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: sessionCookie },
      body: JSON.stringify({ provider: "claude", disableRedirect: true }),
    }),
  );
  const authorization = new URL(authorizationResponseSchema.parse(await started.json()).url);
  const code = `code-${randomUUID()}`;
  codes.set(code, {
    nonce: authorization.searchParams.get("nonce") ?? "",
    challenge: authorization.searchParams.get("code_challenge") ?? "",
    person,
    variant: "valid",
  });
  const callback = new URL(`${BASE_URL}/api/auth/callback/claude`);
  callback.searchParams.set("code", code);
  callback.searchParams.set("state", authorization.searchParams.get("state") ?? "");
  callback.searchParams.set("iss", issuer);
  const cookie = [sessionCookie, cookiesOf(started)].join("; ");
  return auth.handler(new Request(callback, { headers: { cookie }, redirect: "manual" }));
};

const cookiesOf = (response: Response): string =>
  response.headers
    .getSetCookie()
    .map((value) => value.split(";", 1)[0])
    .join("; ");

beforeAll(startIdentityProvider);

afterAll(async () => {
  await new Promise<void>((resolve) => idp.close(() => resolve()));
});

describe("the Claude provider this deployment builds", () => {
  describe("when Claude vouches for a new person's address", () => {
    /** @scenario "A new person signs in with Claude from a verified ID token alone" */
    it("creates the account from the verified ES256 ID token, with no userinfo call", async () => {
      const { auth, db } = buildHarness();

      const { authorization, response } = await signInWith({ auth, person: VERIFIED });

      expect(authorization.origin + authorization.pathname).toBe(`${issuer}/oauth/authorize`);
      expect(authorization.searchParams.get("code_challenge_method")).toBe("S256");
      expect(authorization.searchParams.get("scope")?.split(" ").toSorted()).toEqual([
        "email",
        "openid",
        "profile",
      ]);
      expect(authorization.searchParams.get("redirect_uri")).toBe(
        `${BASE_URL}/api/auth/callback/claude`,
      );
      expect(response.headers.get("location")).not.toContain("error=");
      expect(db.user).toEqual([
        expect.objectContaining({ email: "sam@acme.test", emailVerified: true }),
      ]);
      expect(db.account).toEqual([expect.objectContaining({ providerId: "claude" })]);
      expect(db.session).toHaveLength(1);
    });

    /** @scenario "A new person signs in with Claude from a verified ID token alone" */
    it("sends the client secret in the token request body, never as Basic", async () => {
      const { auth } = buildHarness();
      tokenRequests.length = 0;

      await signInWith({ auth, person: VERIFIED });

      expect(tokenRequests).toHaveLength(1);
      expect(tokenRequests[0]?.authorization).toBeUndefined();
      expect(tokenRequests[0]?.body.get("client_secret")).toBe(CLIENT_SECRET);
      expect(tokenRequests[0]?.body.get("code_verifier")).toBeTruthy();
    });
  });

  describe("when the ID token is not Claude's proof", () => {
    /** @scenario "A Claude ID token that fails verification signs nobody in" */
    it.each<TokenVariant>(["wrong-signature", "wrong-nonce"])(
      "refuses a %s token before any Account or Session write",
      async (variant) => {
        const { auth, db } = buildHarness();

        const { response } = await signInWith({ auth, person: VERIFIED, variant });

        expect(response.headers.get("location")).toContain("error=unable_to_get_user_info");
        expect(db.account).toHaveLength(0);
        expect(db.session).toHaveLength(0);
      },
    );

    /** @scenario "A Claude callback naming another issuer goes no further" */
    it("refuses a callback whose iss names another issuer", async () => {
      const { auth, db } = buildHarness();

      const { response } = await signInWith({ auth, person: VERIFIED, iss: "other" });

      expect(response.headers.get("location")).toContain("error=issuer_mismatch");
      expect(db.account).toHaveLength(0);
    });
  });

  describe("when Claude leaves email_verified out", () => {
    /** @scenario "An address Claude did not vouch for is never trusted" */
    it("maps the person as unverified", async () => {
      const { auth, db } = buildHarness();

      await signInWith({ auth, person: { email: "sam@acme.test", emailVerified: false } });

      expect(db.user).toEqual([expect.objectContaining({ emailVerified: false })]);
    });

    /** @scenario "An address Claude did not vouch for is never trusted" */
    it("never links it to the existing account that holds the address", async () => {
      const { auth, db } = buildHarness({ existingUser: VERIFIED });

      const { response } = await signInWith({
        auth,
        person: { email: "sam@acme.test", emailVerified: false },
      });

      expect(response.headers.get("location")).toContain("error=account_not_linked");
      expect(db.account).toHaveLength(0);
      expect(db.session).toHaveLength(0);
    });
  });

  describe("when Claude vouches for an address an account already holds", () => {
    /** @scenario "A verified Claude address joins the account that holds it" */
    it("links Claude to that account instead of making a second one", async () => {
      const { auth, db } = buildHarness({ existingUser: VERIFIED });

      const { response } = await signInWith({ auth, person: VERIFIED });

      expect(response.headers.get("location")).not.toContain("error=");
      expect(db.user).toHaveLength(1);
      expect(db.account).toEqual([
        expect.objectContaining({ providerId: "claude", userId: "user_existing" }),
      ]);
    });
  });

  describe("when settings links Claude to a signed-in account", () => {
    const claudeAccounts = (db: ReturnType<typeof buildHarness>["db"]) =>
      (db.account ?? []).filter((account) => account.providerId === "claude");

    it("links an address Claude vouched for", async () => {
      const { auth, db } = buildHarness();

      const response = await linkWith({ auth, email: "sam@acme.test", person: VERIFIED });

      expect(response.headers.get("location")).not.toContain("error=");
      expect(claudeAccounts(db)).toHaveLength(1);
    });

    /** @scenario "A sign-up from an address Claude did not vouch for is refused" */
    it.each([
      ["an address Claude did not vouch for", { email: "sam@acme.test", emailVerified: false }],
      [
        "an address that is not plain ASCII",
        { email: "\u{212a}im@acme.test", emailVerified: true },
      ],
    ])("refuses %s and writes no Claude account", async (_name, person) => {
      const { auth, db } = buildHarness();
      const email = person.email === "sam@acme.test" ? "sam@acme.test" : "kim@acme.test";

      const response = await linkWith({ auth, email, person });

      expect(response.headers.get("location")).toContain("error=unable_to_link_account");
      expect(claudeAccounts(db)).toHaveLength(0);
    });
  });

  describe("when Claude's address is not plain ASCII", () => {
    /** @scenario "An address Claude did not vouch for is never trusted" */
    it("treats it as unverified, so it never matches an account by case folding", async () => {
      const { auth, db } = buildHarness({
        existingUser: { email: "kim@acme.test", emailVerified: true },
      });

      // U+212A KELVIN SIGN lower-cases to an ASCII "k": the address the account holds.
      const { response } = await signInWith({
        auth,
        person: { email: "\u{212a}im@acme.test", emailVerified: true },
      });

      expect(response.headers.get("location")).toContain("error=");
      expect(db.account).toHaveLength(0);
    });
  });
});
