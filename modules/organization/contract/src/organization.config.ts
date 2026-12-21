import {
  adminEmails,
  Config,
  environmentBooleanSchema,
  environmentOneOrTrueSchema,
  gatewayInternalUrl,
  gatewayLegacyUrl,
  gatewayPublicUrl,
  isSaas,
  publicBaseUrl,
  signUpAllowedDomains,
  signUpMode,
  slackApiBase,
  type ConfigOf,
} from "@langwatch/config";
import { z } from "zod";

import { signUpDisposableEmailsSchema } from "./organization.ts";
import { signUpScreeningModeSchema } from "./sign-up-screening.ts";

/**
 * The sign-up policy's settings: `SIGN_UP_MODE`, `SIGN_UP_ALLOWED_DOMAINS`, the addresses
 * `ADMIN_EMAILS` names, which may always sign up, and the email-alias opt-in (ADR-221).
 * `publicBaseUrl` is the shared deployment origin the invitation links and announcement use.
 */
const blankIsUnset = (value: unknown): unknown => (value === "" ? undefined : value);

export const organizationServerConfig = Config.define((c) => ({
  /** Slack's Web API, or the stand-in a dev stack names: the #new-signups bot (ADR-228). */
  slackApiBase,
  signUp: {
    mode: signUpMode,
    allowedDomains: signUpAllowedDomains,
    adminEmails,
    /** `refuse` or `allow`; unset, the cloud refuses and a self-hosted installation allows. */
    disposableEmails: c.env(
      "SIGN_UP_DISPOSABLE_EMAILS",
      z.preprocess(
        (value) => (value === "" ? undefined : value),
        signUpDisposableEmailsSchema.optional(),
      ),
    ),
    /** `off`, `watch` or `enforce` (ADR-223); unset, the cloud watches and self-hosted is off. */
    screening: c.env(
      "SIGN_UP_SCREENING",
      z.preprocess(
        (value) => (value === "" ? undefined : value),
        signUpScreeningModeSchema.optional(),
      ),
    ),
    /**
     * The decision model's switch (ADR-223): Claude on Bedrock EU through our AI gateway on the
     * key; `watch` asks it and records its answer, `enforce` lets the answer decide.
     */
    screeningModel: c.env(
      "SIGN_UP_SCREENING_MODEL",
      z.preprocess(
        (value) => (value === "" ? undefined : value),
        signUpScreeningModeSchema.optional(),
      ),
    ),
    /**
     * The project holding the model's question, the prompt `screening/account-question` tagged
     * `production` (ADR-223 decision 6); unset, the cloud reads its own and self-hosted is off.
     */
    screeningPromptProject: c.env(
      "SIGN_UP_SCREENING_PROMPT_PROJECT",
      z.preprocess(blankIsUnset, z.string().trim().min(1).optional()),
    ),
    /**
     * The runner gate (ADR-223): while screening watches or enforces, a free account the screening
     * refused or was unsure of is refused at the doors that reach the workflow runner. On unless
     * set to `false` or `0`.
     */
    runnerGate: c.env(
      "SIGN_UP_RUNNER_GATE",
      z.preprocess(blankIsUnset, environmentBooleanSchema.default(true)),
    ),
    /**
     * The #new-signups channel id the internal Slack bot posts each person's card to (ADR-228);
     * with the bot token it edits and threads, unset the webhook posts without either.
     */
    slackChannelId: c.env(
      "SLACK_SIGNUPS_CHANNEL_ID",
      z.preprocess(blankIsUnset, z.string().trim().min(1).optional()),
    ),
    /** Other founders' company names screened inside this many hours count (ADR-223 8). */
    companySeriesWindowHours: c.env(
      "SIGN_UP_COMPANY_SERIES_WINDOW_HOURS",
      z.preprocess(blankIsUnset, z.coerce.number().int().positive().default(48)),
    ),
    /** How many of them differing from a company name only by its number make it a series. */
    companySeriesMinMatches: c.env(
      "SIGN_UP_COMPANY_SERIES_MIN_MATCHES",
      z.preprocess(blankIsUnset, z.coerce.number().int().positive().default(2)),
    ),
    /** Self-hosted only: with a valid licence, turns on one account per inbox (ADR-221). */
    restrictEmailAliases: c.env("SIGN_UP_RESTRICT_EMAIL_ALIASES", environmentOneOrTrueSchema),
  },
  publicBaseUrl,
  /** Where the screening reaches our own AI gateway: the control plane's address first. */
  gateway: {
    internalUrl: gatewayInternalUrl,
    publicUrl: gatewayPublicUrl,
    legacyUrl: gatewayLegacyUrl,
  },
  /** Whether this is LangWatch Cloud: decides how a seat request is approved (ruling R6). */
  isSaas,
}));

export type OrganizationServerConfig = ConfigOf<typeof organizationServerConfig>;
