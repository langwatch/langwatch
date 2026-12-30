/**
 * @see modules/auth/specs/auth-refusal-codes.feature
 * @see modules/auth/specs/forced-password-reset.feature
 */
import { createErrorHandler } from "@langwatch/api";
import { betterAuth } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";

import { findRegisteredRefusals } from "../../../rules/better-auth-error-code.rules.ts";
import { PASSWORD_RESET_REQUIRED_CODE } from "../http.better-auth-hooks.channel.ts";
import {
  answerAuthRefusalByRegisteredCode,
  answeringReleasedRefusals,
  refuseMistypedProfile,
  releaseHandledRefusal,
} from "../http.better-auth.channel.ts";

const BASE = "http://localhost:3000/api/auth";

/** Postgres's refusal of a text holding a NUL, as Prisma raises it. */
const UNSTORABLE = "Database error. Code: `22021`. Message: `invalid byte sequence`";

function refusalHarness({
  passwordResetRequired = false,
  storeFailure,
  isCallback = false,
}: { passwordResetRequired?: boolean; storeFailure?: string; isCallback?: boolean } = {}) {
  const auth = betterAuth({
    baseURL: "http://localhost:3000",
    secret: "test-secret-test-secret-test-secret",
    database: memoryAdapter({ user: [], session: [], account: [], verification: [] }),
    emailAndPassword: { enabled: true },
    onAPIError: { onError: releaseHandledRefusal },
    databaseHooks: {
      session: {
        create: {
          // Stands in for the session-create hook's forced-reset refusal.
          before: async (_session, context) => {
            if (storeFailure !== undefined && context?.path === "/sign-in/email") {
              throw new Error(storeFailure);
            }
            if (passwordResetRequired && context?.path === "/sign-in/email") {
              throw APIError.from("FORBIDDEN", {
                code: PASSWORD_RESET_REQUIRED_CODE,
                message: PASSWORD_RESET_REQUIRED_CODE,
              });
            }
          },
        },
      },
    },
    hooks: {
      after: createAuthMiddleware(async (ctx) => {
        answerAuthRefusalByRegisteredCode(ctx);
      }),
    },
  });

  const host = new Hono();
  host.onError(createErrorHandler());
  host.all("/api/auth/*", (context) =>
    answeringReleasedRefusals(() => auth.handler(context.req.raw), { isCallback }),
  );

  return async function post(path: string, body: unknown): Promise<Response> {
    return host.fetch(
      new Request(`${BASE}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: "http://localhost:3000" },
        body: JSON.stringify(body),
      }),
    );
  };
}

function answered({ path, refused }: { path: string; refused: APIError }): unknown {
  try {
    answerAuthRefusalByRegisteredCode({
      request: { url: `${BASE}${path}` },
      context: { returned: refused },
    });
    return refused;
  } catch (error) {
    return error;
  }
}

const HOLDER = { email: "holder@company.test", password: "correct-horse-battery", name: "Holder" };

describe("sign-in refusals", () => {
  /** @scenario "A wrong password on sign-in is refused as identity_sign_in_refused" */
  it("answers a wrong password under identity_sign_in_refused", async () => {
    const post = refusalHarness();
    await post("/sign-up/email", HOLDER);

    const response = await post("/sign-in/email", {
      email: HOLDER.email,
      password: "wrong-guess-1",
    });

    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({
      code: "identity_sign_in_refused",
      message: "identity_sign_in_refused",
      retryable: false,
    });
  });

  /** @scenario "An address nobody holds is refused on sign-in exactly as a wrong password" */
  it("answers an unknown address under the same code and status", async () => {
    const post = refusalHarness();

    const response = await post("/sign-in/email", {
      email: "nobody@company.test",
      password: "wrong-guess-1",
    });

    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({ code: "identity_sign_in_refused" });
  });
});

describe("a password marked as requiring a reset", () => {
  /** @scenario "The refusal reaches the browser as identity_password_reset_required" */
  it("answers the correct password under identity_password_reset_required", async () => {
    const post = refusalHarness({ passwordResetRequired: true });
    await post("/sign-up/email", HOLDER);

    const response = await post("/sign-in/email", {
      email: HOLDER.email,
      password: HOLDER.password,
    });

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ code: "identity_password_reset_required" });
  });

  /** @scenario "A wrong password for a marked user is refused like any wrong password" */
  it("answers a wrong password exactly as for an unmarked account", async () => {
    const post = refusalHarness({ passwordResetRequired: true });
    await post("/sign-up/email", HOLDER);

    const response = await post("/sign-in/email", {
      email: HOLDER.email,
      password: "wrong-guess-1",
    });

    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({ code: "identity_sign_in_refused" });
  });
});

describe("a refused credential", () => {
  /** @scenario "A refused credential still refuses in one way" */
  it("refuses a wrong password and an unheld address with one code and one body", async () => {
    const post = refusalHarness();
    await post("/sign-up/email", HOLDER);

    const wrongPassword = await post("/sign-in/email", {
      email: HOLDER.email,
      password: "wrong-guess-1",
    });
    const unheldAddress = await post("/sign-in/email", {
      email: "nobody@company.test",
      password: "wrong-guess-1",
    });

    expect(wrongPassword.status).toBe(unheldAddress.status);
    const refusal = await wrongPassword.json();
    expect(refusal).toMatchObject({ code: "identity_sign_in_refused" });
    expect(await unheldAddress.json()).toEqual(refusal);
  });
});

describe("sign-up refusals", () => {
  /** @scenario "Signing up with an address already registered is refused as email_already_registered" */
  it("answers a taken address under email_already_registered", async () => {
    const post = refusalHarness();
    await post("/sign-up/email", HOLDER);

    const response = await post("/sign-up/email", HOLDER);

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: "email_already_registered" });
  });

  /** @scenario "Signing up with a password that is too short is refused as identity_password_rejected" */
  it("answers a too-short password under identity_password_rejected", async () => {
    const post = refusalHarness();

    const response = await post("/sign-up/email", { ...HOLDER, password: "short" });

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: "identity_password_rejected" });
  });
});

describe("password reset refusals", () => {
  /** @scenario "A password reset link that will not spend is refused as identity_reset_link_invalid" */
  it("answers an unissued token under identity_reset_link_invalid", async () => {
    const post = refusalHarness();

    const response = await post("/reset-password", {
      token: "never-issued",
      newPassword: "a-long-enough-password",
    });

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: "identity_reset_link_invalid" });
  });
});

describe("answerAuthRefusalByRegisteredCode", () => {
  /** @scenario "An expired verification link is refused as identity_verification_expired" */
  it("re-answers an expired verification token as its handled error", () => {
    const refused = APIError.from("UNAUTHORIZED", { code: "TOKEN_EXPIRED", message: "expired" });

    expect(answered({ path: "/verify-email?token=t", refused })).toMatchObject({
      code: "identity_verification_expired",
      httpStatus: 410,
    });
  });

  /** @scenario "A passkey nobody holds is refused as identity_passkey_not_recognized" */
  it("re-answers an unknown passkey as its handled error", () => {
    const refused = APIError.from("UNAUTHORIZED", { code: "PASSKEY_NOT_FOUND", message: "gone" });

    expect(answered({ path: "/passkey/verify-authentication", refused })).toMatchObject({
      code: "identity_passkey_not_recognized",
      httpStatus: 400,
    });
  });

  /** @scenario "A passkey already on the account is refused as identity_passkey_already_registered" */
  it("re-answers a previously registered passkey", () => {
    const refused = APIError.from("BAD_REQUEST", {
      code: "PREVIOUSLY_REGISTERED",
      message: "already",
    });

    expect(answered({ path: "/passkey/verify-registration", refused })).toMatchObject({
      code: "identity_passkey_already_registered",
      httpStatus: 409,
    });
  });

  /** @scenario "A refusal on an endpoint main left untranslated keeps better-auth's code" */
  it("leaves a refusal on the password reset request as it was", () => {
    const refused = APIError.from("BAD_REQUEST", { code: "INVALID_TOKEN", message: "no" });

    expect(answered({ path: "/request-password-reset", refused })).toBe(refused);
  });

  it("reads a code by the family it arrived on, not by the code alone", () => {
    const refused = APIError.from("BAD_REQUEST", { code: "INVALID_TOKEN", message: "no" });

    expect(answered({ path: "/verify-email?token=t", refused })).toMatchObject({
      code: "identity_verification_invalid",
    });
  });
});

describe("given a passkey ceremony fails for a reason nothing anticipated", () => {
  describe("when it arrives on a translated path", () => {
    /** @scenario "A failure we cannot name stays unnamed" */
    it("passes through byte for byte rather than getting a code invented for it", () => {
      const refused = APIError.from("INTERNAL_SERVER_ERROR", {
        code: "SOME_FUTURE_BETTER_AUTH_FAILURE",
        message: "unexpected",
      });

      expect(answered({ path: "/passkey/verify-registration", refused })).toBe(refused);
      expect(
        findRegisteredRefusals({
          pathname: "/api/auth/passkey/verify-registration",
          betterAuthCode: "SOME_FUTURE_BETTER_AUTH_FAILURE",
        }),
      ).toEqual([]);
    });

    /** @scenario "A failure we cannot name stays unnamed" */
    it("stays unnamed even where the same code IS named on another family", () => {
      const refused = APIError.from("BAD_REQUEST", { code: "INVALID_TOKEN", message: "no" });

      expect(answered({ path: "/passkey/verify-authentication", refused })).toBe(refused);
    });
  });

  describe("given a path outside the families we translate", () => {
    /** @scenario "A failure we cannot name stays unnamed" */
    it("is left alone even when the code is one we know elsewhere", () => {
      const refused = APIError.from("BAD_REQUEST", { code: "CHALLENGE_NOT_FOUND", message: "no" });

      expect(answered({ path: "/sign-in/email", refused })).toBe(refused);
    });
  });
});

describe("when the store cannot hold a value the caller sent", () => {
  const signInWith = async (failing: Parameters<typeof refusalHarness>[0]) => {
    const post = refusalHarness(failing);
    await post("/sign-up/email", HOLDER);
    return post("/sign-in/email", { email: HOLDER.email, password: HOLDER.password });
  };

  /** @scenario "A value the store cannot hold is refused as invalid on an auth endpoint" */
  it("answers 422 validation_error", async () => {
    const response = await signInWith({ storeFailure: UNSTORABLE });

    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ code: "validation_error" });
  });

  it("keeps any other store failure a server error", async () => {
    const response = await signInWith({ storeFailure: "Database error. Code: `57P01`." });

    expect(response.status).toBe(500);
  });

  /** @scenario "A value the store cannot hold on a sign-in callback still lands on the error screen" */
  it("keeps the server error a sign-in callback lands on its error screen with", async () => {
    const response = await signInWith({ storeFailure: UNSTORABLE, isCallback: true });

    expect(response.status).toBe(500);
  });
});

describe("refuseMistypedProfile", () => {
  const pathname = "/api/auth/update-user";
  const answerTo = (input: { pathname: string; body: unknown }) => {
    try {
      refuseMistypedProfile(input);
      return "accepted";
    } catch (error) {
      return error;
    }
  };

  /** @scenario "A profile update whose name is not text is refused as a bad request" */
  it.each([{ name: 1 }, { name: {} }, { image: ["x"] }])("refuses %j with 400", (body) => {
    expect(answerTo({ pathname, body })).toMatchObject({
      statusCode: 400,
      body: { code: "VALIDATION_ERROR" },
    });
  });

  it.each([{ name: "Holder" }, { name: null }, { image: null }, {}])("accepts %j", (body) => {
    expect(answerTo({ pathname, body })).toBe("accepted");
  });

  it("asks nothing of another endpoint's body", () => {
    expect(answerTo({ pathname: "/api/auth/sign-in/email", body: { name: 1 } })).toBe("accepted");
  });
});

describe("releaseHandledRefusal", () => {
  /** @scenario "A refusal better-auth answers itself keeps better-auth's answer" */
  it("keeps an untranslated refusal inside better-auth's own answer", async () => {
    const post = refusalHarness();

    const response = await post("/request-password-reset", { email: "not-an-address" });

    expect(response.status).toBe(400);
    expect(await response.json()).not.toHaveProperty("retryable");
  });
});
