import {
  CODEX_OAUTH_CLIENT_ID,
  CODEX_OAUTH_ISSUER,
  CodexAuthError,
  type CodexTokenKeys,
} from "@langwatch/model-provider-contract";
import { createLogger } from "@langwatch/observability";
import { nowInstant } from "@langwatch/time";
import { z } from "zod";

/**
 * OpenAI's device-code flow (codex CLI's own client id) so requests bill the ChatGPT plan.
 * Spec: specs/model-providers/codex-account-provider.feature
 */

const logger = createLogger("langwatch:modelProviders:codexAccount");

export interface CodexDeviceCode {
  userCode: string;
  deviceAuthId: string;
  /** Seconds the caller should wait between polls. */
  intervalSeconds: number;
  verificationUrl: string;
}

/** One poll's outcome: still waiting, or the tokens and whether the issuer denies the email. */
export type CodexPollResult =
  | { status: "pending" }
  | { status: "complete"; keys: CodexTokenKeys; emailUnverified: boolean };

interface CodexOAuthTokens {
  idToken: string;
  accessToken: string;
  refreshToken: string;
}

/** An absent claim reads as verified; anything but a boolean reads as unverified. */
const emailVerifiedClaim = z
  .boolean()
  .optional()
  .transform((claim) => claim ?? true);

/**
 * The device-flow + token-lifecycle engine. Stateless: the pending sign-in's
 * identifiers travel to the client and come back on every poll, so a poll can
 * land on any server instance.
 */
export class CodexAccountService {
  /** Account id, email and plan from the id-token JWT (no verification —
   *  the token came straight from the issuer over TLS and is only used for
   *  display + the account-id request header, exactly as the codex CLI does). */
  static decodeCodexClaims(idToken: string): CodexClaims {
    const parts = idToken.split(".");
    const payload = parts[1];
    if (!payload) return { accountId: "", email: "", plan: "", emailUnverified: true };
    try {
      const json = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as Record<
        string,
        unknown
      >;
      const auth = (json["https://api.openai.com/auth"] ?? {}) as Record<string, unknown>;
      return {
        accountId: typeof auth.chatgpt_account_id === "string" ? auth.chatgpt_account_id : "",
        email: typeof json.email === "string" ? json.email : "",
        plan: typeof auth.chatgpt_plan_type === "string" ? auth.chatgpt_plan_type : "",
        emailUnverified: !emailVerifiedClaim.safeParse(json.email_verified).data,
      };
    } catch {
      return { accountId: "", email: "", plan: "", emailUnverified: true };
    }
  }

  private readonly issuer: string;

  static create(input: { fetchImpl?: typeof fetch; issuer?: string } = {}): CodexAccountService {
    return new CodexAccountService(input.fetchImpl ?? fetch, input.issuer);
  }

  private constructor(
    private readonly fetchImpl: typeof fetch,
    issuer: string | undefined,
  ) {
    // The deployment's configured issuer (haven's +outbound names outboundsim); absent is OpenAI.
    this.issuer = (issuer ?? CODEX_OAUTH_ISSUER).replace(/\/+$/, "");
  }

  async startDeviceSignIn(): Promise<CodexDeviceCode> {
    const json = await this.postJson(`${this.issuer}/api/accounts/deviceauth/usercode`, {
      client_id: CODEX_OAUTH_CLIENT_ID,
    });
    const deviceAuthId = json.device_auth_id;
    const userCode = json.user_code ?? json.usercode;
    if (typeof deviceAuthId !== "string" || typeof userCode !== "string") {
      throw new CodexAuthError("malformed", "device code fields missing");
    }
    const interval = pollIntervalOf(json.interval);
    return {
      userCode,
      deviceAuthId,
      intervalSeconds: Math.max(2, Number.isFinite(interval) ? interval : 5),
      verificationUrl: `${this.issuer}/codex/device`,
    };
  }

  /** 403/404 mean "not approved yet" and report as pending, never as failure. */
  async pollDeviceSignIn(args: {
    deviceAuthId: string;
    userCode: string;
  }): Promise<CodexPollResult> {
    let json: Record<string, unknown>;
    try {
      json = await this.postJson(`${this.issuer}/api/accounts/deviceauth/token`, {
        device_auth_id: args.deviceAuthId,
        user_code: args.userCode,
      });
    } catch (error) {
      if (
        error instanceof CodexAuthError &&
        error.kind === "http" &&
        /^HTTP (403|404)/.test(error.message)
      ) {
        return { status: "pending" };
      }
      throw deviceRefusalOf(error);
    }
    const code = json.authorization_code;
    const verifier = json.code_verifier;
    if (typeof code !== "string" || typeof verifier !== "string") {
      throw new CodexAuthError("malformed", "token poll fields missing");
    }
    const tokens = await this.exchangeCode(code, verifier);
    const { emailUnverified } = CodexAccountService.decodeCodexClaims(tokens.idToken);
    return { status: "complete", keys: this.toKeys(tokens), emailUnverified };
  }

  /**
   * Only a confirmed `invalid_grant` rejection becomes `refresh_rejected`; a timeout or 5xx
   * stays retryable so an OpenAI outage never forces the user to re-authenticate.
   */
  async refresh(keys: CodexTokenKeys): Promise<CodexTokenKeys> {
    const form = new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: keys.CODEX_REFRESH_TOKEN,
      client_id: CODEX_OAUTH_CLIENT_ID,
      scope: "openid profile email offline_access",
    });
    let json: Record<string, unknown>;
    try {
      json = await this.postForm(`${this.issuer}/oauth/token`, form);
    } catch (error) {
      if (isTerminalOAuthRejection(error)) {
        logger.warn({ error: error.message }, "codex token refresh rejected by the issuer");
        throw new CodexAuthError("refresh_rejected", "OpenAI session expired; sign in again");
      }
      logger.warn(
        { error: error instanceof Error ? error.message : String(error) },
        "codex token refresh failed transiently",
      );
      if (error instanceof CodexAuthError) throw error;
      // A raw fetch failure (DNS, timeout, reset) — wrap it so callers get
      // the same retryable HandledError shape as an issuer 5xx.
      throw new CodexAuthError("http", error instanceof Error ? error.message : String(error));
    }
    const tokens = this.parseTokens(json, {
      idToken: keys.CODEX_ID_TOKEN,
      refreshToken: keys.CODEX_REFRESH_TOKEN,
    });
    return this.toKeys(tokens);
  }

  private async exchangeCode(code: string, verifier: string): Promise<CodexOAuthTokens> {
    const form = new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: `${this.issuer}/deviceauth/callback`,
      client_id: CODEX_OAUTH_CLIENT_ID,
      code_verifier: verifier,
    });
    const json = await this.postForm(`${this.issuer}/oauth/token`, form);
    return this.parseTokens(json);
  }

  private parseTokens(
    json: Record<string, unknown>,
    fallback?: { idToken: string; refreshToken: string },
  ): CodexOAuthTokens {
    const accessToken = json.access_token;
    if (typeof accessToken !== "string" || accessToken.length === 0) {
      throw new CodexAuthError("malformed", "no access_token in response");
    }
    return {
      accessToken,
      idToken:
        typeof json.id_token === "string" && json.id_token.length > 0
          ? json.id_token
          : (fallback?.idToken ?? ""),
      refreshToken:
        typeof json.refresh_token === "string" && json.refresh_token.length > 0
          ? json.refresh_token
          : (fallback?.refreshToken ?? ""),
    };
  }

  private toKeys(tokens: CodexOAuthTokens): CodexTokenKeys {
    const claims = CodexAccountService.decodeCodexClaims(tokens.idToken);
    return {
      CODEX_ACCESS_TOKEN: tokens.accessToken,
      CODEX_REFRESH_TOKEN: tokens.refreshToken,
      CODEX_ID_TOKEN: tokens.idToken,
      CODEX_ACCOUNT_ID: claims.accountId,
      CODEX_PLAN: claims.plan,
      CODEX_EMAIL: claims.email,
      CODEX_TOKENS_SAVED_AT: nowInstant().toString({ fractionalSecondDigits: 3 }),
    };
  }

  private async postJson(
    url: string,
    body: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    return this.send(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  }

  private async postForm(url: string, form: URLSearchParams): Promise<Record<string, unknown>> {
    return this.send(url, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: form.toString(),
    });
  }

  private async send(url: string, init: RequestInit): Promise<Record<string, unknown>> {
    const response = await this.fetchImpl(url, init);
    const text = await response.text();
    if (!response.ok) {
      throw new CodexAuthError("http", `HTTP ${response.status}: ${text.slice(0, 200)}`, {
        status: response.status,
      });
    }
    try {
      return JSON.parse(text) as Record<string, unknown>;
    } catch {
      throw new CodexAuthError("malformed", "non-JSON auth response");
    }
  }
}

/**
 * True only for the issuer's own rejection of the grant: a 4xx answer whose body names
 * `invalid_grant` (revoked session / rotated-away refresh token). Everything else — 5xx,
 * 429, network failures, malformed bodies — is a provider problem, not a dead session.
 */
function isTerminalOAuthRejection(error: unknown): error is CodexAuthError {
  return (
    error instanceof CodexAuthError &&
    error.kind === "http" &&
    error.status !== undefined &&
    error.status >= 400 &&
    error.status < 500 &&
    error.message.includes("invalid_grant")
  );
}

/** The issuer's RFC 8628 answers that end a device code, named; anything else passes through. */
function deviceRefusalOf(error: unknown): unknown {
  if (!(error instanceof CodexAuthError) || error.kind !== "http" || error.status !== 400) {
    return error;
  }
  if (error.message.includes("expired_token")) {
    return new CodexAuthError("sign_in_expired", "the sign-in code expired before it was approved");
  }
  if (error.message.includes("access_denied")) {
    return new CodexAuthError("sign_in_denied", "the sign-in was not approved");
  }
  return error;
}

interface CodexClaims {
  accountId: string;
  email: string;
  plan: string;
  /** The id token says `email_verified: false`, or could not be read. */
  emailUnverified: boolean;
}

function pollIntervalOf(interval: unknown): number {
  if (typeof interval === "number") return interval;
  return typeof interval === "string" ? Number(interval) : 5;
}
