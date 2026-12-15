/**
 * The email domains a platform operator banned from signing up (ADR-218). A listed domain bans
 * itself and every subdomain; sign-up refuses it as a throwaway address.
 * Spec: modules/organization/specs/banned-email-domains.feature
 */
import { HandledError, remediation } from "@langwatch/handled-error";
import { isPublicEmailDomain } from "@langwatch/identity-contract";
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

const LABEL = /^(?!-)[a-z0-9-]{1,63}(?<!-)$/;

/** Common two-label public suffixes: banning one would refuse a whole country's registrations. */
const PUBLIC_SUFFIXES: ReadonlySet<string> = new Set(
  [
    "ac.uk co.uk gov.uk ltd.uk me.uk net.uk nhs.uk org.uk plc.uk sch.uk",
    "asn.au com.au edu.au gov.au id.au net.au org.au",
    "ac.nz co.nz geek.nz gen.nz govt.nz net.nz org.nz school.nz",
    "ac.jp co.jp go.jp ne.jp or.jp ac.kr co.kr go.kr or.kr ne.kr",
    "ac.za co.za gov.za net.za org.za ac.in co.in gov.in net.in org.in firm.in",
    "com.ar com.br net.br org.br com.mx org.mx com.co com.pe com.ve com.uy",
    "com.cn net.cn org.cn gov.cn com.hk org.hk com.tw org.tw com.sg edu.sg com.my",
    "co.id or.id co.th in.th com.ph com.vn com.pk com.bd com.np com.lk",
    "co.il org.il com.tr org.tr com.sa com.eg com.ng co.ke co.tz co.ug",
    "com.ua org.ua com.pl net.pl org.pl co.at or.at com.gr com.cy com.mt com.es",
  ].flatMap((group) => group.split(" ")),
);

type HostnameOf = new (url: string) => { hostname: string };

/**
 * A domain's ASCII form through the platform's UTS-46 mapping (`URL`, in Node and the browser), so
 * `ｓpam-one。example` matches `spam-one.example`. A name with URL syntax in it is left as it is.
 */
export function asciiDomain({ domain }: { domain: string }): string {
  if (/^[\x20-\x7e]*$/.test(domain) || /[\s/?#@:\\%]/.test(domain)) return domain;
  const Url = (globalThis as { URL?: HostnameOf }).URL;
  try {
    return Url ? new Url(`http://${domain}`).hostname : domain;
  } catch {
    return domain;
  }
}

/**
 * The domain as stored, with no policy applied: trimmed, lowercased, in ASCII, without a leading
 * `@`, `*.` or dot or a trailing dot. Unban finds a row by this, so a later rule never strands it.
 */
export function canonicalBannedDomain({ raw }: { raw: string }): string {
  const domain = raw
    .trim()
    .toLowerCase()
    .replace(/^@/, "")
    .replace(/^\*\./, "")
    .replace(/^\./, "")
    .replace(/\.$/, "");
  return asciiDomain({ domain });
}

/** A canonical domain as a list entry: a domain, or the first refusal it earns. */
export type DomainNameVerdict = "domain" | "invalid" | "bare_suffix" | "mail_provider";

/** The verdict on a canonical domain as a list entry, shared by bans and the plus allowlist. */
export function domainNameVerdict({ domain }: { domain: string }): DomainNameVerdict {
  const labels = domain.split(".");
  if (
    domain.length === 0 ||
    domain.length > BANNED_EMAIL_DOMAIN_MAX_LENGTH ||
    !labels.every((label) => LABEL.test(label))
  ) {
    return "invalid";
  }
  if (labels.length < 2 || PUBLIC_SUFFIXES.has(domain)) return "bare_suffix";
  if (isPublicEmailDomain(domain)) return "mail_provider";
  return "domain";
}

/**
 * The domain as a new ban stores it: {@link canonicalBannedDomain}, then the ban's refusals.
 * @throws {BannedEmailDomainInvalidError} for anything that is not a domain name
 * @throws {BannedEmailDomainBareSuffixError} for one label or a common public suffix (`co.uk`)
 * @throws {BannedEmailDomainMailProviderError} for a consumer mail provider like `gmail.com`
 */
export function normaliseBannedDomain({ raw }: { raw: string }): string {
  const domain = canonicalBannedDomain({ raw });
  const verdict = domainNameVerdict({ domain });
  if (verdict === "invalid") throw new BannedEmailDomainInvalidError({ domain: raw.trim() });
  if (verdict === "bare_suffix") throw new BannedEmailDomainBareSuffixError({ domain });
  if (verdict === "mail_provider") throw new BannedEmailDomainMailProviderError({ domain });
  return domain;
}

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

/** What a ban does with a listed domain: refuse the batch, or leave it and write the rest. */
export type BannedEmailDomainOnListed = "refuse" | "skip";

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

/** A consumer mail provider, such as `gmail.com`: banning it would refuse its every user. */
export class BannedEmailDomainMailProviderError extends HandledError {
  declare readonly code: "banned_email_domain_mail_provider";

  constructor({ domain }: { domain: string }) {
    super("banned_email_domain_mail_provider", `${domain} is a consumer mail provider.`, {
      httpStatus: 422,
      fault: "customer",
      ...remediation("banned_email_domain_mail_provider"),
      meta: { domain },
    });
    this.name = "BannedEmailDomainMailProviderError";
  }
}

/** One label (`com`) or a common public suffix (`co.uk`): it would refuse a whole registry. */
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
