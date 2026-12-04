import { SignUpChallengeUnavailableError } from "@langwatch/auth-contract";
import { createLogger } from "@langwatch/observability";
import { captcha } from "better-auth/plugins/captcha";
import { z } from "zod";

import {
  SignUpChallengeChannel,
  type SignUpChallengeVerdict,
} from "../sign-up-challenge.channel.ts";

const logger = createLogger("langwatch:auth:sign-up-challenge");

/**
 * The one path the verifier guards and the request it is handed names. The plugin passes any
 * path outside its `endpoints` unchecked, so both read this constant (ADR-211).
 */
export const SIGN_UP_CHALLENGE_PATH = "/sign-up/address-link";

const BASE_PATH = "/api/auth";
/** Never fetched: the plugin reads only the path and the header off this request. */
const CHALLENGED_URL = new URL(`${BASE_PATH}${SIGN_UP_CHALLENGE_PATH}`, "http://localhost");
/** The plugin's own header for the token. */
const CAPTCHA_HEADER = "x-captcha-response";
/** Logged once per outage refusal; an alert keys on these exact words (ADR-211). */
const UNAVAILABLE_LOG_MESSAGE =
  "sign-up challenge unavailable: Turnstile siteverify did not answer";

type CaptchaPlugin = ReturnType<typeof captcha>;
type CaptchaContext = Parameters<CaptchaPlugin["onRequest"]>[1];

/**
 * The plugin reads only `options` (the base path and IP settings) and `logger` off better-auth's
 * request context; the channel's integration test fails if it starts reading more.
 */
const CAPTCHA_CONTEXT: Pick<CaptchaContext, "options" | "logger"> = {
  // No caller address rides along: siteverify's remote address is optional.
  options: { basePath: BASE_PATH, advanced: { ipAddress: { disableIpTracking: true } } },
  logger: {
    get level() {
      return "warn" as const;
    },
    debug: () => undefined,
    info: () => undefined,
    success: () => undefined,
    warn: (message, ...details) => logger.warn({ details }, message),
    error: (message, ...details) => logger.error({ details }, message),
  },
};

/** The plugin's refusal body: `MISSING_RESPONSE`, `VERIFICATION_FAILED` or `UNKNOWN_ERROR`. */
const refusalBody = z.object({ code: z.string().optional() }).catch({});

/** Verifies through better-auth's captcha plugin, never a siteverify call of our own. */
export class HttpSignUpChallengeChannel extends SignUpChallengeChannel {
  private constructor(private readonly plugin: CaptchaPlugin) {
    super();
  }

  static create({
    secretKey,
    siteVerifyUrl,
  }: {
    secretKey: string;
    /** A test's local siteverify; unset is Cloudflare's. */
    siteVerifyUrl?: string;
  }): HttpSignUpChallengeChannel {
    return new HttpSignUpChallengeChannel(
      captcha({
        provider: "cloudflare-turnstile",
        secretKey,
        endpoints: [SIGN_UP_CHALLENGE_PATH],
        ...(siteVerifyUrl === undefined ? {} : { siteVerifyURLOverride: siteVerifyUrl }),
      }),
    );
  }

  async verify({
    token,
  }: Readonly<{ token: string | undefined }>): Promise<SignUpChallengeVerdict> {
    const headers = new Headers(token ? { [CAPTCHA_HEADER]: token } : {});
    const refusal = await this.plugin.onRequest(
      new Request(CHALLENGED_URL, { method: "POST", headers }),
      CAPTCHA_CONTEXT as CaptchaContext,
    );
    if (!refusal) return "passed";

    const { code } = refusalBody.parse(await refusal.response.json().catch(() => ({})));
    if (code === "MISSING_RESPONSE") return "missing";
    if (code === "VERIFICATION_FAILED") return "failed";
    logger.error(
      {
        code: "auth_sign_up_challenge_unavailable",
        pluginCode: code,
        status: refusal.response.status,
      },
      UNAVAILABLE_LOG_MESSAGE,
    );
    throw new SignUpChallengeUnavailableError();
  }
}
