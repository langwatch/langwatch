// Spec: modules/identity/specs/oauth-tokens-not-stored.feature
import { beforeEach, describe, expect, it } from "vitest";

import { withoutOAuthTokens } from "../rules/oauth-token-storage.rules.ts";
import {
  type IdentityStack,
  identityStack,
  signUp,
  withIssuer,
} from "./support/storage-adapter-stack.ts";

const EMAIL = "member@acme.com";
const GOOGLE_ISSUER = "local:oauth:google";

/** What an identity provider hands back at sign-in, as better-auth passes it to storage. */
const PROVIDER_TOKENS = {
  accessToken: "ya29.access-token",
  refreshToken: "1//refresh-token",
  idToken: "id-token",
} as const;

const TOKEN_FIELDS = ["accessToken", "refreshToken", "idToken"] as const;

/** The three token fields of a row, a missing one read as null. */
const tokensOf = (row: object | undefined) =>
  Object.fromEntries(
    TOKEN_FIELDS.map((field) => [
      field,
      row !== undefined && field in row ? (Reflect.get(row, field) ?? null) : null,
    ]),
  );

const NO_TOKENS = { accessToken: null, refreshToken: null, idToken: null };

const googleRowOf = (stack: IdentityStack) =>
  stack.db.account?.find((row) => row.providerId === "google");

describe("the identity storage adapter and provider tokens", () => {
  describe("given a user whose sign-in still runs on the legacy path", () => {
    let stack: IdentityStack;
    let userId: string;
    let context: Awaited<IdentityStack["auth"]["$context"]>;

    beforeEach(async () => {
      stack = identityStack({ inert: true });
      await signUp(stack.auth, EMAIL);
      userId = stack.db.user?.[0]?.id as string;
      context = await stack.auth.$context;
    });

    /** @scenario "A first OAuth sign-in on the legacy path stores no provider tokens" */
    it("links the account without storing any provider token", async () => {
      await context.internalAdapter.linkAccount({
        userId,
        providerId: "google",
        ...withIssuer(GOOGLE_ISSUER),
        accountId: "g-123",
        scope: "openid email profile",
        ...PROVIDER_TOKENS,
      });

      const stored = googleRowOf(stack);
      expect(tokensOf(stored)).toEqual(NO_TOKENS);
      expect(stored).toMatchObject({
        providerId: "google",
        accountId: "g-123",
        scope: "openid email profile",
      });
    });

    /** @scenario "A returning sign-in clears the tokens an older release stored" */
    it("writes null over the tokens an older release left on the row", async () => {
      await context.internalAdapter.linkAccount({
        userId,
        providerId: "google",
        ...withIssuer(GOOGLE_ISSUER),
        accountId: "g-123",
      });
      const stored = googleRowOf(stack);
      // What an older release wrote on this row before the upgrade.
      Object.assign(stored ?? {}, PROVIDER_TOKENS);

      await context.internalAdapter.updateAccount(stored?.id as string, {
        accessToken: "ya29.rotated",
        refreshToken: "1//rotated",
      });

      expect(tokensOf(googleRowOf(stack))).toMatchObject({
        accessToken: null,
        refreshToken: null,
      });
    });
  });

  describe("given a finalized user on the identity path", () => {
    /** @scenario "A first OAuth sign-in on the identity path stores no provider tokens" */
    it("writes the credential row and its mirror without any provider token", async () => {
      const stack = identityStack();
      stack.gate.open = () => true;
      await signUp(stack.auth, EMAIL);
      const userId = stack.db.user?.[0]?.id as string;
      const context = await stack.auth.$context;

      await context.internalAdapter.linkAccount({
        userId,
        providerId: "google",
        ...withIssuer(GOOGLE_ISSUER),
        accountId: "g-123",
        ...PROVIDER_TOKENS,
      });

      const listed = await context.internalAdapter.findAccounts(userId);
      const google = listed.find((row) => row.providerId === "google");
      expect(google).toMatchObject({ providerId: "google", accountId: "g-123" });
      expect(tokensOf(google)).toEqual(NO_TOKENS);
      const credential = stack.storage.credentials.get(google?.id as string);
      expect(credential).toMatchObject({ userId, providerId: "google" });
      expect(tokensOf(credential?.secrets)).toEqual(NO_TOKENS);
      const mirror = googleRowOf(stack);
      expect(mirror).toMatchObject({ userId, providerId: "google", accountId: "g-123" });
      expect(tokensOf(mirror)).toEqual(NO_TOKENS);
      for (const row of stack.db.account ?? []) {
        expect(tokensOf(row)).toEqual(NO_TOKENS);
      }
    });
  });

  describe("given an account write that only changes the token expiry", () => {
    /** @scenario "An account write that names no token leaves the token columns alone" */
    it("names no token column in what it maps to storage", () => {
      const expiresAt = new Date("2026-12-04T10:00:00.000Z");

      const mapped = withoutOAuthTokens({ accessTokenExpiresAt: expiresAt });

      expect(mapped).toEqual({ accessTokenExpiresAt: expiresAt });
    });
  });
});
