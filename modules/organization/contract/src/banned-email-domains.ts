/**
 * The email domains a platform operator banned from signing up (ADR-210). A listed domain bans
 * itself and every subdomain; sign-up refuses it as a throwaway address.
 * Spec: modules/organization/specs/banned-email-domains.feature
 */
import { HandledError, remediation } from "@langwatch/handled-error";
import { defineTrpcContract, type Named } from "@langwatch/module";
import { z } from "zod";

/** The most domains one ban names: what one agent approval may sign. */
export const BANNED_EMAIL_DOMAINS_PER_BAN = 25;
export const BANNED_EMAIL_DOMAIN_MAX_LENGTH = 253;
export const BANNED_EMAIL_DOMAIN_REASON_MAX_LENGTH = 500;

/** How a ban arrived: an operator on the Ops screen, or their agent after a passkey approval. */
export const bannedEmailDomainViaSchema = z.enum(["ops", "agent"]);
export type BannedEmailDomainVia = z.infer<typeof bannedEmailDomainViaSchema>;

const bannedEmailDomainSchemaDefinition = z.object({
  domain: z.string(),
  reason: z.string().nullable(),
  /** The operator who banned it, or who approved the agent that did. */
  bannedBy: z.object({ userId: z.string(), email: z.string().nullable() }),
  via: bannedEmailDomainViaSchema,
  /** The staff access request an agent's ban ran under; null for the Ops screen. */
  staffAccessRequestId: z.string().nullable(),
  /** Epoch milliseconds. */
  createdAt: z.number().int().nonnegative(),
});
export interface BannedEmailDomainSchema extends Named<typeof bannedEmailDomainSchemaDefinition> {}
export const bannedEmailDomainSchema: BannedEmailDomainSchema = bannedEmailDomainSchemaDefinition;
export type BannedEmailDomain = z.infer<typeof bannedEmailDomainSchema>;

/** A domain as typed; the service normalises it and refuses it by code when it is not one. */
export const bannedEmailDomainInputSchema = z
  .string()
  .trim()
  .min(1)
  .max(BANNED_EMAIL_DOMAIN_MAX_LENGTH + 4);

/** 1 to 25 domains, each once, as one agent approval names them. */
const bannedEmailDomainListSchemaDefinition = z
  .array(bannedEmailDomainInputSchema)
  .min(1)
  .max(BANNED_EMAIL_DOMAINS_PER_BAN)
  .refine(
    (domains) => new Set(domains.map((domain) => domain.toLowerCase())).size === domains.length,
    { message: "Each domain once." },
  );
export interface BannedEmailDomainListSchema extends Named<
  typeof bannedEmailDomainListSchemaDefinition
> {}
export const bannedEmailDomainListSchema: BannedEmailDomainListSchema =
  bannedEmailDomainListSchemaDefinition;

const banEmailDomainInputSchemaDefinition = z.object({
  domain: bannedEmailDomainInputSchema,
  reason: z.string().trim().max(BANNED_EMAIL_DOMAIN_REASON_MAX_LENGTH).optional(),
});
export interface BanEmailDomainInputSchema extends Named<
  typeof banEmailDomainInputSchemaDefinition
> {}
export const banEmailDomainInputSchema: BanEmailDomainInputSchema =
  banEmailDomainInputSchemaDefinition;

const unbanEmailDomainInputSchemaDefinition = z.object({ domain: bannedEmailDomainInputSchema });
export interface UnbanEmailDomainInputSchema extends Named<
  typeof unbanEmailDomainInputSchemaDefinition
> {}
export const unbanEmailDomainInputSchema: UnbanEmailDomainInputSchema =
  unbanEmailDomainInputSchemaDefinition;

/** Who asked for a ban: the operator in Ops, or the operator whose agent ran an approved one. */
export type BanEmailDomainsActor =
  | Readonly<{ kind: "operator"; userId: string }>
  | Readonly<{ kind: "agent"; operatorUserId: string; requestId: string }>;

/** `bannedEmailDomains.*`: the Ops page's list, ban and unban, declared once. */
export const organizationBannedEmailDomainsTrpc = defineTrpcContract("bannedEmailDomains")
  .query("find")
  .withInput(z.void())
  .withOutput(z.array(bannedEmailDomainSchema))
  .mutation("ban")
  .withInput(banEmailDomainInputSchema)
  .withOutput(z.array(bannedEmailDomainSchema))
  .mutation("unban")
  .withInput(unbanEmailDomainInputSchema)
  .withOutput(z.object({ ok: z.literal(true) }))
  .build();

/** Not a domain name: a character, label or length a domain cannot have. */
export class BannedEmailDomainInvalidError extends HandledError {
  declare readonly code: "banned_email_domain_invalid";

  constructor({ domain }: { domain: string }) {
    super("banned_email_domain_invalid", "That is not a valid domain name.", {
      httpStatus: 422,
      fault: "customer",
      ...remediation("banned_email_domain_invalid"),
      meta: { domain: domain.slice(0, BANNED_EMAIL_DOMAIN_MAX_LENGTH) },
    });
    this.name = "BannedEmailDomainInvalidError";
  }
}

/** One label alone, such as `com`: banning it would refuse a whole top-level domain. */
export class BannedEmailDomainBareSuffixError extends HandledError {
  declare readonly code: "banned_email_domain_bare_suffix";

  constructor({ domain }: { domain: string }) {
    super("banned_email_domain_bare_suffix", `"${domain}" is a bare suffix.`, {
      httpStatus: 422,
      fault: "customer",
      ...remediation("banned_email_domain_bare_suffix"),
      meta: { domain },
    });
    this.name = "BannedEmailDomainBareSuffixError";
  }
}

export class BannedEmailDomainDuplicateError extends HandledError {
  declare readonly code: "banned_email_domain_duplicate";

  constructor({ domain }: { domain: string }) {
    super("banned_email_domain_duplicate", `${domain} is already banned.`, {
      httpStatus: 409,
      fault: "customer",
      ...remediation("banned_email_domain_duplicate"),
      meta: { domain },
    });
    this.name = "BannedEmailDomainDuplicateError";
  }
}

export class BannedEmailDomainNotFoundError extends HandledError {
  declare readonly code: "banned_email_domain_not_found";

  constructor({ domain }: { domain: string }) {
    super("banned_email_domain_not_found", `${domain} is not banned.`, {
      httpStatus: 404,
      fault: "customer",
      ...remediation("banned_email_domain_not_found"),
      meta: { domain },
    });
    this.name = "BannedEmailDomainNotFoundError";
  }
}
