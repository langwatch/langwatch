import {
  adminEmails,
  Config,
  environmentOneOrTrueSchema,
  isSaas,
  publicBaseUrl,
  signUpAllowedDomains,
  signUpMode,
  type ConfigOf,
} from "@langwatch/config";
import { z } from "zod";

import { signUpDisposableEmailsSchema } from "./organization.ts";

/**
 * The sign-up policy's settings: `SIGN_UP_MODE`, `SIGN_UP_ALLOWED_DOMAINS`, the addresses
 * `ADMIN_EMAILS` names, which may always sign up, and the email-alias opt-in (ADR-221).
 * `publicBaseUrl` is the shared deployment origin the invitation links and announcement use.
 */
export const organizationServerConfig = Config.define((c) => ({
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
    /** Self-hosted only: with a valid licence, turns on one account per inbox (ADR-221). */
    restrictEmailAliases: c.env("SIGN_UP_RESTRICT_EMAIL_ALIASES", environmentOneOrTrueSchema),
  },
  publicBaseUrl,
  /** Whether this is LangWatch Cloud: decides how a seat request is approved (ruling R6). */
  isSaas,
}));

export type OrganizationServerConfig = ConfigOf<typeof organizationServerConfig>;
