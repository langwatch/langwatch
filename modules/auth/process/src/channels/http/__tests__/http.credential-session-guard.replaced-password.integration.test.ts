/**
 * @vitest-environment node
 * @see modules/auth/specs/email-confirmation.feature
 * A second factor finishing a sign-in whose password a reset replaced: the guard wired where the
 * transport wires it, on Better Auth's real two-factor plugin and real password reset.
 */
import { fromDate } from "@langwatch/time";
import { compare, hash } from "bcrypt";
import { betterAuth } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";
import { symmetricDecrypt } from "better-auth/crypto";
import { twoFactor } from "better-auth/plugins/two-factor";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { CredentialSignInPolicyService } from "../../../services/credential-sign-in-policy.service.ts";
import { CredentialSessionGuard } from "../http.credential-session-guard.channel.ts";

const baseURL = "http://localhost:3000";
const secret = "test-secret-test-secret-test-secret";
const email = "holder@company.test";
const OLD_PASSWORD = "the-password-before-the-reset";
const NEW_PASSWORD = "the-password-the-reset-set";

const request = (path: string, body: Record<string, unknown>, cookie?: string) =>
  new Request(`${baseURL}/api/auth${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}) },
    body: JSON.stringify(body),
  });
const cookiesOf = (response: Response) =>
  response.headers
    .getSetCookie()
    .map((cookie) => cookie.split(";")[0])
    .join("; ");

/** A holder with an authenticator app, on one store with the guard wired as the transport does. */
async function holderWithSecondFactor() {
  const db: Record<
    "user" | "session" | "account" | "verification" | "twoFactor",
    Record<string, unknown>[]
  > = {
    user: [],
    session: [],
    account: [],
    verification: [],
    twoFactor: [],
  };
  const mailed: string[] = [];
  let passwordChecks = 0;
  const guard = CredentialSessionGuard.create(
    CredentialSignInPolicyService.create({
      routing: null,
      connections: { getOrganization: async () => ({ organizationId: "org-absent" }) },
      recovery: { findGrants: async () => [] },
    }),
  );
  const options = {
    baseURL,
    secret,
    database: memoryAdapter(db),
    emailAndPassword: {
      enabled: true,
      revokeSessionsOnPasswordReset: true,
      // The transport's bcrypt (http.better-auth.channel.ts), counted where Better Auth calls it.
      password: {
        hash: async (password: string) => hash(password, 10),
        verify: async ({ password, hash: stored }: { password: string; hash: string }) => {
          passwordChecks += 1;
          return compare(password, stored);
        },
      },
      sendResetPassword: async ({ token }: { token: string }) => {
        mailed.push(token);
      },
    },
    plugins: [twoFactor({ issuer: "replaced-password-test" })],
  };
  const auth = betterAuth({
    ...options,
    databaseHooks: {
      verification: {
        create: {
          before: async (verification, context) => {
            const expiresAt = fromDate(verification.expiresAt);
            await guard.beforeVerificationCreate({
              verification: { ...verification, expiresAt },
              context,
            });
            return undefined;
          },
        },
      },
      session: {
        create: {
          before: async (session, context) => {
            await guard.beforeSessionCreate({ userId: session.userId, context });
          },
          after: async (session, context) => {
            await guard.afterSessionCreate({ session, context });
          },
        },
      },
    },
  });

  // Enrolment on the same store without the guard, as the guard's own suite seeds it.
  const setup = betterAuth(options);
  const signUp = await setup.handler(
    request("/sign-up/email", { email, password: OLD_PASSWORD, name: "Holder" }),
  );
  await setup.handler(request("/two-factor/enable", { password: OLD_PASSWORD }, cookiesOf(signUp)));
  const factor = z.object({ secret: z.string() }).parse(db.twoFactor[0]);
  const totpSecret = await symmetricDecrypt({ key: secret, data: factor.secret });
  const code = async () => (await setup.api.generateTOTP({ body: { secret: totpSecret } })).code;
  await setup.handler(
    request("/two-factor/verify-totp", { code: await code() }, cookiesOf(signUp)),
  );
  db.session = [];

  return {
    db,
    passwordChecks: () => passwordChecks,
    signIn: (password: string) => auth.handler(request("/sign-in/email", { email, password })),
    finish: async (challenge: Response) =>
      auth.handler(
        request("/two-factor/verify-totp", { code: await code() }, cookiesOf(challenge)),
      ),
    reset: async () => {
      await auth.handler(request("/request-password-reset", { email }));
      const done = await auth.handler(
        request("/reset-password", { token: mailed.at(-1), newPassword: NEW_PASSWORD }),
      );
      return done.status;
    },
  };
}

describe("given a holder whose sign-in waits on its second factor", () => {
  describe("when a reset replaces the password the sign-in checked before the factor finishes", () => {
    /** @scenario "A sign-in with the password a reset replaced keeps no session" */
    it("deletes the session the factor minted and refuses the sign-in", async () => {
      const holder = await holderWithSecondFactor();
      const challenge = await holder.signIn(OLD_PASSWORD);
      const reset = await holder.reset();

      const answer = await holder.finish(challenge);

      expect({
        challenge: await challenge.json(),
        reset,
        status: answer.status,
        code: z.object({ code: z.string() }).safeParse(await answer.json()).data?.code,
        sessions: holder.db.session,
      }).toEqual({
        challenge: expect.objectContaining({ twoFactorRedirect: true }),
        reset: 200,
        status: 401,
        code: "INVALID_EMAIL_OR_PASSWORD",
        sessions: [],
      });
    });
  });

  describe("when the password holds and the factor is still to come", () => {
    it("checks the password once after Better Auth's own check, not again for the challenge", async () => {
      const holder = await holderWithSecondFactor();
      const before = holder.passwordChecks();

      const challenge = await holder.signIn(OLD_PASSWORD);

      expect({
        challenge: await challenge.json(),
        checks: holder.passwordChecks() - before,
      }).toEqual({ challenge: expect.objectContaining({ twoFactorRedirect: true }), checks: 2 });
    });
  });

  describe("when the sign-in uses the password the reset set", () => {
    /** @scenario "A sign-in with the password a reset replaced keeps no session" */
    it("finishes the factor and keeps the session", async () => {
      const holder = await holderWithSecondFactor();
      const reset = await holder.reset();

      const answer = await holder.finish(await holder.signIn(NEW_PASSWORD));

      expect({ reset, status: answer.status, sessions: holder.db.session.length }).toEqual({
        reset: 200,
        status: 200,
        sessions: 1,
      });
    });
  });
});
