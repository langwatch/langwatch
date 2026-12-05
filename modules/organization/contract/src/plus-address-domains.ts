/**
 * The domains that allow plus-addressed sign-ups (ADR-221): a listed domain allows itself and
 * every subdomain; anywhere else a new account with a plus address is refused.
 * Spec: modules/organization/specs/plus-address-domains.feature
 */
import { HandledError, remediation } from "@langwatch/handled-error";
import { defineTrpcContract, type Named } from "@langwatch/module";
import { z } from "zod";

import {
  BANNED_EMAIL_DOMAIN_MAX_LENGTH,
  canonicalBannedDomain,
  domainNameVerdict,
} from "./banned-email-domains.ts";

/** The most domains one change names: what one agent approval may sign. */
export const PLUS_ADDRESS_DOMAINS_PER_CHANGE = 25;
export const PLUS_ADDRESS_DOMAIN_REASON_MAX_LENGTH = 500;

/** How a domain arrived: the Ops screen, an approved agent, or the migration's seed. */
export const plusAddressDomainViaSchema = z.enum(["ops", "agent", "seed"]);
export type PlusAddressDomainVia = z.infer<typeof plusAddressDomainViaSchema>;

/** Which way a change goes: allow plus addresses on the domains, or stop allowing them. */
export const plusAddressChangeSchema = z.enum(["allow", "remove"]);
export type PlusAddressChange = z.infer<typeof plusAddressChangeSchema>;

const plusAddressDomainSchemaDefinition = z.object({
  domain: z.string(),
  reason: z.string().nullable(),
  /** The operator who allowed it, or who approved the agent that did; null for the seed. */
  allowedBy: z.object({ userId: z.string(), email: z.string().nullable() }).nullable(),
  via: plusAddressDomainViaSchema,
  /** The staff access request an agent's change ran under; null otherwise. */
  staffAccessRequestId: z.string().nullable(),
  /** Epoch milliseconds. */
  createdAt: z.number().int().nonnegative(),
});
export interface PlusAddressDomainSchema extends Named<typeof plusAddressDomainSchemaDefinition> {}
export const plusAddressDomainSchema: PlusAddressDomainSchema = plusAddressDomainSchemaDefinition;
export type PlusAddressDomain = z.infer<typeof plusAddressDomainSchema>;

/** The list, and whether this installation enforces it (Cloud, or a licensed self-hosted one). */
const plusAddressDomainsOverviewSchemaDefinition = z.object({
  enforced: z.boolean(),
  domains: z.array(plusAddressDomainSchema),
});
export interface PlusAddressDomainsOverviewSchema extends Named<
  typeof plusAddressDomainsOverviewSchemaDefinition
> {}
export const plusAddressDomainsOverviewSchema: PlusAddressDomainsOverviewSchema =
  plusAddressDomainsOverviewSchemaDefinition;
export type PlusAddressDomainsOverview = z.infer<typeof plusAddressDomainsOverviewSchema>;

/** A domain as typed; the service normalises it and refuses it by code when it is not one. */
export const plusAddressDomainInputSchema = z
  .string()
  .trim()
  .min(1)
  .max(BANNED_EMAIL_DOMAIN_MAX_LENGTH + 4);

/** 1 to 25 domains, each once, as one change (and one agent approval) names them. */
const plusAddressDomainListSchemaDefinition = z
  .array(plusAddressDomainInputSchema)
  .min(1)
  .max(PLUS_ADDRESS_DOMAINS_PER_CHANGE)
  .refine(
    (domains) => new Set(domains.map((domain) => domain.toLowerCase())).size === domains.length,
    { message: "Each domain once." },
  );
export interface PlusAddressDomainListSchema extends Named<
  typeof plusAddressDomainListSchemaDefinition
> {}
export const plusAddressDomainListSchema: PlusAddressDomainListSchema =
  plusAddressDomainListSchemaDefinition;

/** What an operator signs on the Ops screen: the change, the domains and an optional reason. */
const plusAddressDomainDecisionSchemaDefinition = z
  .object({
    change: plusAddressChangeSchema,
    domains: plusAddressDomainListSchema,
    reason: z.string().trim().max(PLUS_ADDRESS_DOMAIN_REASON_MAX_LENGTH).optional(),
  })
  .strict();
export interface PlusAddressDomainDecisionSchema extends Named<
  typeof plusAddressDomainDecisionSchemaDefinition
> {}
export const plusAddressDomainDecisionSchema: PlusAddressDomainDecisionSchema =
  plusAddressDomainDecisionSchemaDefinition;
export type PlusAddressDomainDecision = z.infer<typeof plusAddressDomainDecisionSchema>;

/** Who changed the list: an operator whose signature carried a one-use nonce, or their agent. */
export type PlusAddressDomainsActor =
  | Readonly<{ kind: "operator"; userId: string; nonce: string }>
  | Readonly<{ kind: "agent"; operatorUserId: string; requestId: string }>;

/** What a change did: the domains it changed and those already in that state, left alone. */
const plusAddressDomainsChangedSchemaDefinition = z.object({
  change: plusAddressChangeSchema,
  changed: z.array(z.string()),
  unchanged: z.array(z.string()),
});
export interface PlusAddressDomainsChangedSchema extends Named<
  typeof plusAddressDomainsChangedSchemaDefinition
> {}
export const plusAddressDomainsChangedSchema: PlusAddressDomainsChangedSchema =
  plusAddressDomainsChangedSchemaDefinition;
export type PlusAddressDomainsChanged = z.infer<typeof plusAddressDomainsChangedSchema>;

/**
 * What the rule answers for one address. A Gmail refusal carries the holding account's stored
 * address for the caller's own use; it never goes into an error, its message or its meta.
 */
export type PlusAddressVerdict =
  | Readonly<{ allowed: true; via: "not_plus" | "not_enforced" | "allowlisted" }>
  | Readonly<{ allowed: false; reason: "plus_address"; domain: string }>
  | Readonly<{ allowed: false; reason: "gmail_alias"; domain: string; holderEmail: string }>;

/**
 * The domain as stored, with no policy applied: the same canonical form as a ban, so the rule
 * reads both lists by the same candidates.
 */
export function canonicalPlusAddressDomain({ raw }: { raw: string }): string {
  return canonicalBannedDomain({ raw });
}

/**
 * The domain as a new allowlist entry stores it, with the shared name checks.
 * @throws {PlusAddressDomainInvalidError} for anything that is not a domain name
 * @throws {PlusAddressDomainBareSuffixError} for one label or a common public suffix
 * @throws {PlusAddressDomainMailProviderError} for a consumer mail provider like `gmail.com`
 */
export function normalisePlusAddressDomain({ raw }: { raw: string }): string {
  const domain = canonicalPlusAddressDomain({ raw });
  const verdict = domainNameVerdict({ domain });
  if (verdict === "invalid") throw new PlusAddressDomainInvalidError({ domain: raw.trim() });
  if (verdict === "bare_suffix") throw new PlusAddressDomainBareSuffixError({ domain });
  if (verdict === "mail_provider") throw new PlusAddressDomainMailProviderError({ domain });
  return domain;
}

/** `plusAddressDomains.find`: the Ops section's read; changes go through the signed Ops door. */
export const organizationPlusAddressDomainsTrpc = defineTrpcContract("plusAddressDomains")
  .query("find")
  .withInput(z.void())
  .withOutput(plusAddressDomainsOverviewSchema)
  .build();

export class PlusAddressDomainInvalidError extends HandledError {
  declare readonly code: "plus_address_domain_invalid";

  constructor({ domain }: { domain: string }) {
    super("plus_address_domain_invalid", "That is not a valid domain name.", {
      httpStatus: 422,
      fault: "customer",
      ...remediation("plus_address_domain_invalid"),
      meta: { domain: domain.slice(0, BANNED_EMAIL_DOMAIN_MAX_LENGTH) },
    });
    this.name = "PlusAddressDomainInvalidError";
  }
}

/** A consumer mail provider: allowing it would admit plus addresses for everyone there. */
export class PlusAddressDomainMailProviderError extends HandledError {
  declare readonly code: "plus_address_domain_mail_provider";

  constructor({ domain }: { domain: string }) {
    super("plus_address_domain_mail_provider", `${domain} is a consumer mail provider.`, {
      httpStatus: 422,
      fault: "customer",
      ...remediation("plus_address_domain_mail_provider"),
      meta: { domain },
    });
    this.name = "PlusAddressDomainMailProviderError";
  }
}

export class PlusAddressDomainBareSuffixError extends HandledError {
  declare readonly code: "plus_address_domain_bare_suffix";

  constructor({ domain }: { domain: string }) {
    super("plus_address_domain_bare_suffix", `"${domain}" is a bare suffix.`, {
      httpStatus: 422,
      fault: "customer",
      ...remediation("plus_address_domain_bare_suffix"),
      meta: { domain },
    });
    this.name = "PlusAddressDomainBareSuffixError";
  }
}

export class PlusAddressDomainDuplicateError extends HandledError {
  declare readonly code: "plus_address_domain_duplicate";

  constructor({ domain }: { domain: string }) {
    super("plus_address_domain_duplicate", `${domain} already allows plus addresses.`, {
      httpStatus: 409,
      fault: "customer",
      ...remediation("plus_address_domain_duplicate"),
      meta: { domain },
    });
    this.name = "PlusAddressDomainDuplicateError";
  }
}

export class PlusAddressDomainNotFoundError extends HandledError {
  declare readonly code: "plus_address_domain_not_found";

  constructor({ domain }: { domain: string }) {
    super("plus_address_domain_not_found", `${domain} is not on the list.`, {
      httpStatus: 404,
      fault: "customer",
      ...remediation("plus_address_domain_not_found"),
      meta: { domain },
    });
    this.name = "PlusAddressDomainNotFoundError";
  }
}

/** The signed change's nonce was already claimed: one signature, one change. */
export class PlusAddressDomainDecisionUsedError extends HandledError {
  declare readonly code: "plus_address_domain_decision_used";

  constructor() {
    super("plus_address_domain_decision_used", "This signed change was already used.", {
      httpStatus: 409,
      fault: "customer",
      ...remediation("plus_address_domain_decision_used"),
    });
    this.name = "PlusAddressDomainDecisionUsedError";
  }
}
