/**
 * One account per inbox (ADR-221): refused when an account already holds the inbox, unless the
 * domain is exempt. Every door asks it; invitations and SCIM never do. Fails closed. After the fact
 * (v11) the oldest keeps it; SCIM is exempt. Spec: specs/auth/sign-up-one-account-per-inbox.feature
 */
import { SYSTEM_ACTORS } from "@langwatch/authorization";
import type { LicensingApi } from "@langwatch/enterprise-licensing-contract";
import {
  canonicalPlusAddressDomain,
  inboxOf,
  type OrganizationInboxClaimRefusedEventData,
  type PlusAddressVerdict,
} from "@langwatch/organization-contract";
import type { UserApi } from "@langwatch/user-contract";

import type { PlusAddressDomainRepository } from "../repositories/plus-address-domain.repository.ts";
import { addressDomain, plusAddressDomainCandidates } from "../rules/plus-address.rules.ts";

/** An account the rule refuses after the fact, the oldest account on its inbox, and its domain. */
export type InboxClaimRefusal = Pick<
  OrganizationInboxClaimRefusedEventData,
  "userId" | "holderUserId" | "domain"
>;

type PlusAddressPolicyDependencies = Readonly<{
  /** The exemption list Ops manage: on a listed domain, plus addresses may share an inbox. */
  allowlist: Pick<PlusAddressDomainRepository, "findAnyOf">;
  /** The user module's answers: an account by id, and an inbox's holders, oldest first. */
  accounts: Pick<UserApi, "findById" | "findInboxHolders">;
  /** `IS_SAAS`: on Cloud the rule always applies and no licence is read. */
  isSaas: boolean;
  /** `SIGN_UP_RESTRICT_EMAIL_ALIASES`: a self-hosted installation's opt-in, off by default. */
  restrictEmailAliases: boolean;
  /** Asked only once a self-hosted installation opts in; throws when it cannot tell. */
  licensing: Pick<LicensingApi, "getPlatformSsoLicence">;
  /** `SIGN_UP_ALLOWED_DOMAINS`: the installation named them as its own, so they are exempt. */
  allowedDomains: readonly string[];
  /** `ADMIN_EMAILS`: an exact address passes the rule unasked. */
  adminEmails: readonly string[];
}>;

export class PlusAddressPolicyService {
  /** Each entry in the ASCII form the allowlist stores, so a Unicode entry matches too. */
  private readonly allowedDomains: readonly string[];
  private readonly adminEmails: readonly string[];

  private constructor(private readonly deps: PlusAddressPolicyDependencies) {
    this.allowedDomains = deps.allowedDomains.map((raw) => canonicalPlusAddressDomain({ raw }));
    this.adminEmails = deps.adminEmails.map((email) => email.trim().toLowerCase());
  }

  static create(deps: PlusAddressPolicyDependencies): PlusAddressPolicyService {
    return new PlusAddressPolicyService(deps);
  }

  /** Refused only when an account already holds the inbox and the domain is not exempt. */
  async check({ email }: { email: string }): Promise<PlusAddressVerdict> {
    if (this.isAdminEmail({ email })) return { allowed: true, via: "exempt" };
    const inbox = inboxOf({ email });
    if (inbox.kind === "no_inbox") return { allowed: true, via: "free" };
    if (!(await this.enforced())) return { allowed: true, via: "not_enforced" };
    const [holder] = await this.deps.accounts.findInboxHolders({ inbox: inbox.inbox });
    if (holder === undefined) return { allowed: true, via: "free" };
    if (await this.isExempt({ email })) return { allowed: true, via: "exempt" };
    return {
      allowed: false,
      reason: "inbox_taken",
      domain: addressDomain({ email }),
      holderEmail: holder.email,
      holderUserId: holder.userId,
    };
  }

  /**
   * After the fact (ADR-221 v11): once a new account is committed, it and every account created
   * after it on its inbox are refused when an older account holds it. Older accounts, an exact
   * `ADMIN_EMAILS` address and a directory (SCIM) account are never named. A failed read throws.
   */
  async findRefusedClaims({ userId }: { userId: string }): Promise<InboxClaimRefusal[]> {
    if (!(await this.enforced())) return [];
    const email = (await this.deps.accounts.findById({ id: userId }))?.email;
    if (!email) return [];
    const inbox = inboxOf({ email });
    if (inbox.kind === "no_inbox") return [];
    const holders = await this.deps.accounts.findInboxHolders({ inbox: inbox.inbox });
    const [oldest] = holders;
    const position = holders.findIndex((holder) => holder.userId === userId);
    if (oldest === undefined || position === -1 || holders.length === 1) return [];
    if (await this.isExempt({ email })) return [];
    return holders
      .slice(Math.max(position, 1))
      .filter((holder) => holder.createdBy !== SYSTEM_ACTORS.scim)
      .filter((holder) => !this.isAdminEmail({ email: holder.email }))
      .map((holder) => ({
        userId: holder.userId,
        holderUserId: oldest.userId,
        domain: addressDomain({ email: holder.email }),
      }));
  }

  private isAdminEmail({ email }: { email: string }): boolean {
    return this.adminEmails.includes(email.trim().toLowerCase());
  }

  /** Cloud always; a self-hosted installation only once it opts in and holds a licence. */
  async enforced(): Promise<boolean> {
    if (this.deps.isSaas) return true;
    if (!this.deps.restrictEmailAliases) return false;
    return (await this.deps.licensing.getPlatformSsoLicence()) === "licensed";
  }

  /** A domain the installation names, or that the allowlist lists with a parent. */
  private async isExempt({ email }: { email: string }): Promise<boolean> {
    const candidates = plusAddressDomainCandidates({ email });
    const typed = addressDomain({ email });
    const domain = candidates[0] ?? typed;
    if (this.allowedDomains.some((allowed) => allowed === typed || allowed === domain)) {
      return true;
    }
    if (candidates.length === 0) return false;
    return (await this.deps.allowlist.findAnyOf({ domains: candidates })).length > 0;
  }
}
