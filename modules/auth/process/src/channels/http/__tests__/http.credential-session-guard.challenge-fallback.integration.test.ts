/**
 * The guard's challenge step called outside Better Auth's own two-factor flow, on the endpoint
 * context a real `/sign-in/email` request built: with nothing saved for the request, or a row
 * saved for another person, it checks the password again before it records a credential row.
 * @see modules/auth/specs/email-confirmation.feature
 */
import { fromDate, nowInstant } from "@langwatch/time";
import { betterAuth, type GenericEndpointContext } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";
import { createAuthMiddleware } from "better-auth/api";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { CredentialSessionGuard } from "../http.credential-session-guard.channel.ts";

const ORIGIN = "http://localhost:3000";
const ANA = { email: "ana@company.test", password: "ana-password-1", name: "Ana" };
const BEA = { email: "bea@company.test", password: "bea-password-1", name: "Bea" };
const SIGNED_UP = z.object({ user: z.object({ id: z.string() }) });
const COMPANION = z.object({ userId: z.string(), credential: z.looseObject({}) });
const CREDENTIAL_ROW = z.object({ id: z.string(), updatedAt: z.date() });

const request = (path: string, body: Record<string, unknown>) =>
  new Request(`${ORIGIN}/api/auth${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

/** Real Better Auth over memory; `afterSessionCreate` saves rows only when `saving` is on. */
async function harness({ saving }: { saving: boolean }) {
  const guard = CredentialSessionGuard.create({ canSignIn: async () => true });
  const db: Record<"user" | "session" | "account" | "verification", Record<string, unknown>[]> = {
    user: [],
    session: [],
    account: [],
    verification: [],
  };
  const contexts: GenericEndpointContext[] = [];
  const auth = betterAuth({
    baseURL: ORIGIN,
    secret: "test-secret-test-secret-test-secret",
    database: memoryAdapter(db),
    emailAndPassword: { enabled: true },
    hooks: {
      before: createAuthMiddleware(async (context) => {
        if (context.path === "/sign-in/email") contexts.push(context);
      }),
    },
    databaseHooks: {
      session: {
        create: {
          after: async (session, context) => {
            if (saving) await guard.afterSessionCreate({ session, context });
          },
        },
      },
    },
  });
  const signUp = async (person: typeof ANA) => {
    const response = await auth.handler(request("/sign-up/email", person));
    return SIGNED_UP.parse(await response.json()).user.id;
  };
  const ids = { ana: await signUp(ANA), bea: await signUp(BEA) };
  /** The endpoint context of one real sign-in, as the guard's hooks receive it. */
  const signIn = async (body: { email: string; password: string }) => {
    await auth.handler(request("/sign-in/email", body));
    const context = contexts.at(-1);
    if (!context) throw new Error("the sign-in built no endpoint context");
    return context;
  };
  /** The challenge Better Auth's two-factor plugin would create for `userId` on that context. */
  const challenge = ({ userId, context }: { userId: string; context: GenericEndpointContext }) =>
    guard.beforeVerificationCreate({
      verification: {
        identifier: "2fa-challenge",
        value: userId,
        expiresAt: nowInstant().add({ minutes: 10 }),
      },
      context,
    });
  const companions = () =>
    db.verification
      .filter((row) => String(row.identifier).startsWith("sso-credential:"))
      .map((row) => COMPANION.parse(JSON.parse(String(row.value))));
  const credentialOf = (userId: string) => {
    const row = CREDENTIAL_ROW.parse(db.account.find((account) => account.userId === userId));
    return { accountId: row.id, updatedAtMs: fromDate(row.updatedAt).epochMilliseconds };
  };
  return { ids, signIn, challenge, companions, credentialOf };
}

describe("a second-factor challenge the guard records", () => {
  describe("given nothing was saved for the request", () => {
    /** @scenario "A second-factor challenge its own sign-in did not prove checks the password again" */
    it("refuses a password that does not verify and writes no companion", async () => {
      const { ids, signIn, challenge, companions } = await harness({ saving: false });
      const context = await signIn({ email: ANA.email, password: "not-ana-password" });

      await expect(challenge({ userId: ids.ana, context })).rejects.toMatchObject({
        body: { code: "INVALID_EMAIL_OR_PASSWORD" },
      });
      expect(companions()).toEqual([]);
    });

    /** @scenario "A second-factor challenge its own sign-in did not prove checks the password again" */
    it("records the person's credential row once the password verifies", async () => {
      const { ids, signIn, challenge, companions, credentialOf } = await harness({
        saving: false,
      });
      const context = await signIn(ANA);

      await challenge({ userId: ids.ana, context });

      expect(companions()).toEqual([{ userId: ids.ana, credential: credentialOf(ids.ana) }]);
    });
  });

  describe("given the request's saved row belongs to another person", () => {
    /** @scenario "A second-factor challenge its own sign-in did not prove checks the password again" */
    it("does not reuse it and refuses the password that is not that person's", async () => {
      const { ids, signIn, challenge, companions } = await harness({ saving: true });
      const anaSignedIn = await signIn(ANA);

      await expect(challenge({ userId: ids.bea, context: anaSignedIn })).rejects.toMatchObject({
        body: { code: "INVALID_EMAIL_OR_PASSWORD" },
      });
      expect(companions()).toEqual([]);
    });
  });
});
