/**
 * @vitest-environment node
 * The auth door's human check before Better Auth checks a password (ADR-211 v6).
 * @see modules/auth/specs/turnstile-password-sign-in.feature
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
    Response.json({ token: "session-token", redirect: false }),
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

/** A browser's request, from this deployment's own page, by the resolved caller. */
function post({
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
      : { body: JSON.stringify({ email: "sam@acme.test", password: "a-password" }) }),
  });
  ClientAddress.fromTrustedProxies({ addresses: [] }).handle({ request, socketAddress: CALLER });
  return request;
}

const PASSWORD_SIGN_IN = "/api/auth/sign-in/email";

describe("the auth door's human check on password sign-in", () => {
  describe("given a deployment with both Turnstile keys set", () => {
    describe("when a password sign-in carries no token", () => {
      /** @scenario "A password sign-in without a challenge token is refused" */
      it.each([
        ["the sign-in route", PASSWORD_SIGN_IN],
        ["the sign-in route with a trailing slash", `${PASSWORD_SIGN_IN}/`],
        ["the sign-in route with a doubled slash", "/api/auth//sign-in/email"],
      ] as const)("refuses %s by code before Better Auth sees it", async (_label, path) => {
        const world = door({ challenge: passing() });

        await expect(world.service.betterAuthHandshake(post({ path }))).rejects.toMatchObject({
          code: "auth_human_check_failed",
          httpStatus: 403,
        });
        expect(world.handler).not.toHaveBeenCalled();
      });
    });

    describe("when a password sign-in carries a token the challenge rejects", () => {
      /** @scenario "A password sign-in whose challenge token fails is refused" */
      it("refuses it by code", async () => {
        const challenge = failing();
        const world = door({ challenge });

        await expect(
          world.service.betterAuthHandshake(post({ path: PASSWORD_SIGN_IN, token: DUMMY_TOKEN })),
        ).rejects.toMatchObject({ code: "auth_human_check_failed", httpStatus: 403 });
        expect(challenge.asked).toEqual([DUMMY_TOKEN]);
        expect(world.handler).not.toHaveBeenCalled();
      });
    });

    describe("when a password sign-in carries a token that passes", () => {
      /** @scenario "A password sign-in with a passed challenge reaches Better Auth" */
      it("hands it to Better Auth, having checked the token from the resolved caller", async () => {
        const challenge = passing();
        const world = door({ challenge });

        const response = await world.service.betterAuthHandshake(
          post({ path: PASSWORD_SIGN_IN, token: DUMMY_TOKEN }),
        );

        expect(response.status).toBe(200);
        expect(world.handler).toHaveBeenCalledTimes(1);
        expect(challenge.asked).toEqual([DUMMY_TOKEN]);
        expect(challenge.askedFrom).toEqual([CALLER]);
      });
    });

    describe("when siteverify cannot be reached", () => {
      /** @scenario "A password sign-in Cloudflare cannot check fails closed" */
      it("refuses it as briefly unavailable rather than passing it", async () => {
        const challenge = MemorySignUpChallengeChannel.create({
          secretKey: TURNSTILE_TEST_SECRETS.alwaysPasses,
          siteVerify: "down",
        });
        const world = door({ challenge });

        await expect(
          world.service.betterAuthHandshake(post({ path: PASSWORD_SIGN_IN, token: DUMMY_TOKEN })),
        ).rejects.toMatchObject({
          code: "auth_human_check_unavailable",
          httpStatus: 503,
          fault: "provider",
        });
        expect(world.handler).not.toHaveBeenCalled();
      });
    });

    describe("when a request is a step around the password sign-in", () => {
      /** @scenario "The steps around a password sign-in are not asked for a challenge" */
      it.each([
        ["the second-step code", "/api/auth/two-factor/verify-totp", "POST"],
        ["a password reset request", "/api/auth/request-password-reset", "POST"],
        ["a password reset", "/api/auth/reset-password", "POST"],
        ["a CORS preflight of the sign-in", PASSWORD_SIGN_IN, "OPTIONS"],
      ] as const)("lets %s through without asking", async (_label, path, method) => {
        const challenge = failing();
        const world = door({ challenge });

        await world.service.betterAuthHandshake(post({ path, method }));

        expect(world.handler).toHaveBeenCalledTimes(1);
        expect(challenge.asked).toEqual([]);
      });
    });
  });

  describe("given a deployment without both Turnstile keys", () => {
    /** @scenario "Without both Turnstile keys a password sign-in works as before" */
    it("hands a password sign-in to Better Auth without a token", async () => {
      const world = door({ challenge: null });

      const response = await world.service.betterAuthHandshake(post({ path: PASSWORD_SIGN_IN }));

      expect(response.status).toBe(200);
      expect(world.handler).toHaveBeenCalledTimes(1);
    });
  });
});
