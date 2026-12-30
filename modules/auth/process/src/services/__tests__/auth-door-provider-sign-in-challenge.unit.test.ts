/**
 * @vitest-environment node
 * The auth door's human check before a social or OAuth sign-in hands the browser to its provider.
 * @see modules/auth/specs/turnstile-provider-sign-in.feature
 */
import { ClientAddress } from "@langwatch/api/policy";
import type { IdentityApi } from "@langwatch/identity-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { Temporal } from "@langwatch/time";
import { describe, expect, it, vi } from "vitest";

import { IdTokenIssuerRefusalChannel } from "../../channels/http/http.id-token-issuer-refusal.channel.ts";
import { OAuthProfileEmailChannel } from "../../channels/http/http.oauth-profile-email.channel.ts";
import {
  MemorySignUpChallengeChannel,
  TURNSTILE_TEST_SECRETS,
} from "../../channels/memory/memory.sign-up-challenge.channel.ts";
import { signInHintSealer } from "../../rules/sign-in-hint.rules.ts";
import { AuthDoorService } from "../auth-door.service.ts";

const BASE_URL = "https://app.test";
const DUMMY_TOKEN = "XXXX.DUMMY.TOKEN.XXXX";
const CALLER = "198.51.100.11";

function door({ challenge }: { challenge: MemorySignUpChallengeChannel | null }) {
  const handler = vi.fn<(request: Request) => Promise<Response>>(async () =>
    Response.json({ url: "https://accounts.google.com/o/oauth2/v2/auth", redirect: true }),
  );
  const service = AuthDoorService.create({
    betterAuth: async () => ({ handler }),
    baseUrl: () => BASE_URL,
    verifyBrowserSession: async () => ({ kind: "anonymous" }),
    resolveBrowserSession: async () => ({ kind: "anonymous" }),
    revokeBrowserSession: async () => {},
    idTokenIssuerRefusals: IdTokenIssuerRefusalChannel.create(),
    connectionIssuers: { findIssuersForConnection: async () => [] },
    oauthProfileEmails: OAuthProfileEmailChannel.create(),
    governingConnections: { findGoverningConnections: async () => [] },
    deriveQueryCacheKey: () => "key",
    now: () => Temporal.Instant.fromEpochMilliseconds(0),
    signInHints: () => signInHintSealer({ secret: "test-session-secret" }),
    refusedSignIns: createApiFixture<IdentityApi>({}),
    newReferenceId: () => "ref",
    humanCheck: challenge,
  });
  return { service, handler };
}

const passing = () =>
  MemorySignUpChallengeChannel.create({ secretKey: TURNSTILE_TEST_SECRETS.alwaysPasses });
const failing = () =>
  MemorySignUpChallengeChannel.create({ secretKey: TURNSTILE_TEST_SECRETS.alwaysFails });

/** A browser's sign-in start, from this deployment's own page, by the resolved caller. */
function start({
  path,
  token,
  method = "POST",
}: {
  path: string;
  token?: string;
  method?: string;
}): Request {
  const request = new Request(`${BASE_URL}${path}`, {
    method,
    headers: {
      origin: BASE_URL,
      "content-type": "application/json",
      ...(token === undefined ? {} : { "x-turnstile-token": token }),
    },
    ...(method === "GET" || method === "HEAD"
      ? {}
      : { body: JSON.stringify({ provider: "google" }) }),
  });
  ClientAddress.fromTrustedProxies({ addresses: [] }).handle({ request, socketAddress: CALLER });
  return request;
}

const PROVIDER_STARTS = [
  ["a social sign-in", "/api/auth/sign-in/social"],
  ["a generic OAuth sign-in", "/api/auth/sign-in/oauth2"],
  ["a social sign-in with a trailing slash", "/api/auth/sign-in/social/"],
] as const;

describe("the auth door's human check on provider sign-in starts", () => {
  describe("given a deployment with both Turnstile keys set", () => {
    describe("when a start carries no token", () => {
      /** @scenario "A provider sign-in start without a challenge token is refused" */
      it.each(PROVIDER_STARTS)(
        "refuses %s by code before Better Auth sees it",
        async (_label, path) => {
          const world = door({ challenge: passing() });

          await expect(world.service.betterAuthHandshake(start({ path }))).rejects.toMatchObject({
            code: "auth_human_check_failed",
            httpStatus: 403,
          });
          expect(world.handler).not.toHaveBeenCalled();
        },
      );
    });

    describe("when a start carries a token the challenge rejects", () => {
      /** @scenario "A provider sign-in start whose challenge token fails is refused" */
      it.each(PROVIDER_STARTS)("refuses %s by code", async (_label, path) => {
        const challenge = failing();
        const world = door({ challenge });

        await expect(
          world.service.betterAuthHandshake(start({ path, token: DUMMY_TOKEN })),
        ).rejects.toMatchObject({ code: "auth_human_check_failed", httpStatus: 403 });
        expect(challenge.asked).toEqual([DUMMY_TOKEN]);
        expect(world.handler).not.toHaveBeenCalled();
      });
    });

    describe("when a start carries a token that passes", () => {
      /** @scenario "A provider sign-in start with a passed challenge reaches Better Auth" */
      it.each(PROVIDER_STARTS)(
        "hands %s to Better Auth, having checked the token from the resolved caller",
        async (_label, path) => {
          const challenge = passing();
          const world = door({ challenge });

          const response = await world.service.betterAuthHandshake(
            start({ path, token: DUMMY_TOKEN }),
          );

          expect(response.status).toBe(200);
          expect(world.handler).toHaveBeenCalledTimes(1);
          expect(challenge.asked).toEqual([DUMMY_TOKEN]);
          expect(challenge.askedFrom).toEqual([CALLER]);
        },
      );
    });

    describe("when siteverify cannot be reached", () => {
      /** @scenario "A provider sign-in start Cloudflare cannot check fails closed" */
      it("refuses the start as briefly unavailable rather than passing it", async () => {
        const challenge = MemorySignUpChallengeChannel.create({
          secretKey: TURNSTILE_TEST_SECRETS.alwaysPasses,
          siteVerify: "down",
        });
        const world = door({ challenge });

        await expect(
          world.service.betterAuthHandshake(
            start({ path: "/api/auth/sign-in/social", token: DUMMY_TOKEN }),
          ),
        ).rejects.toMatchObject({
          code: "auth_human_check_unavailable",
          httpStatus: 503,
          fault: "provider",
        });
        expect(world.handler).not.toHaveBeenCalled();
      });
    });

    describe("when a request is not a provider sign-in start", () => {
      /** @scenario "Only the provider sign-in starts are checked" */
      it.each([
        ["organization single sign-on", "/api/auth/sign-in/sso", "POST"],
        ["a social provider's callback", "/api/auth/callback/google", "GET"],
        ["a generic OAuth callback", "/api/auth/oauth2/callback/okta", "GET"],
        ["a SAML response", "/api/auth/sso/saml2/callback/acme", "POST"],
        ["the session read", "/api/auth/get-session", "GET"],
        ["a CORS preflight of a social start", "/api/auth/sign-in/social", "OPTIONS"],
      ] as const)("lets %s through without asking", async (_label, path, method) => {
        const challenge = failing();
        const world = door({ challenge });

        await world.service.betterAuthHandshake(start({ path, method }));

        expect(world.handler).toHaveBeenCalledTimes(1);
        expect(challenge.asked).toEqual([]);
      });
    });
  });

  describe("given a deployment without both Turnstile keys", () => {
    /** @scenario "Without both Turnstile keys a provider sign-in starts as before" */
    it.each(PROVIDER_STARTS)("hands %s to Better Auth without a token", async (_label, path) => {
      const world = door({ challenge: null });

      const response = await world.service.betterAuthHandshake(start({ path }));

      expect(response.status).toBe(200);
      expect(world.handler).toHaveBeenCalledTimes(1);
    });
  });
});
