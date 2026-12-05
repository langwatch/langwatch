/**
 * The one plus-address and Gmail-mailbox rule every account-creation path asks (ADR-221,
 * decisions 4 and 10). Invitations and SCIM ask the plus tag alone, by domain, never an account.
 * A failed read throws, never admits. Specs: specs/auth/sign-up-{plus-address,gmail-alias}.feature
 */
import type { LicensingApi } from "@langwatch/enterprise-licensing-contract";
import {
  canonicalPlusAddressDomain,
  gmailMailbox,
  type PlusAddressVerdict,
} from "@langwatch/organization-contract";
import type { UserApi } from "@langwatch/user-contract";

import type { PlusAddressDomainRepository } from "../repositories/plus-address-domain.repository.ts";
import {
  addressDomain,
  isPlusAddress,
  plusAddressDomainCandidates,
} from "../rules/plus-address.rules.ts";

type PlusAddressPolicyDependencies = Readonly<{
  allowlist: Pick<PlusAddressDomainRepository, "findAnyOf">;
  /** The user module's answer: the accounts already holding a Gmail mailbox, oldest first. */
  accounts: Pick<UserApi, "findGmailMailboxHolders">;
  /** Cloud always, a self-hosted installation with a valid licence; throws when it cannot tell. */
  licensing: Pick<LicensingApi, "getPlatformSsoLicence">;
  /** `SIGN_UP_ALLOWED_DOMAINS`: the installation named them as its own. */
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

  /** The plus tag first, then a Gmail mailbox an existing account already holds. */
  async check({ email }: { email: string }): Promise<PlusAddressVerdict> {
    if (this.isAdminEmail({ email })) return { allowed: true, via: "allowlisted" };
    const plus = isPlusAddress({ email });
    const gmail = gmailMailbox({ email });
    if (!plus && gmail.kind === "not_gmail") return { allowed: true, via: "not_plus" };
    if (!(await this.enforced())) return { allowed: true, via: "not_enforced" };
    const tagged: PlusAddressVerdict = plus
      ? await this.checkTag({ email })
      : { allowed: true, via: "not_plus" };
    if (!tagged.allowed || gmail.kind === "not_gmail") return tagged;
    const [holder] = await this.deps.accounts.findGmailMailboxHolders({ mailbox: gmail.mailbox });
    if (holder === undefined) return tagged;
    return {
      allowed: false,
      reason: "gmail_alias",
      domain: addressDomain({ email }),
      holderEmail: holder.email,
    };
  }

  /** The plus tag alone, by its domain: what an invitation and SCIM ask, reading no account. */
  async checkPlusAddress({ email }: { email: string }): Promise<PlusAddressVerdict> {
    if (this.isAdminEmail({ email })) return { allowed: true, via: "allowlisted" };
    if (!isPlusAddress({ email })) return { allowed: true, via: "not_plus" };
    if (!(await this.enforced())) return { allowed: true, via: "not_enforced" };
    return this.checkTag({ email });
  }

  private isAdminEmail({ email }: { email: string }): boolean {
    return this.adminEmails.includes(email.trim().toLowerCase());
  }

  private async enforced(): Promise<boolean> {
    return (await this.deps.licensing.getPlatformSsoLicence()) === "licensed";
  }

  /** A plus address is admitted on a domain the installation or the allowlist names. */
  private async checkTag({ email }: { email: string }): Promise<PlusAddressVerdict> {
    const candidates = plusAddressDomainCandidates({ email });
    const typed = addressDomain({ email });
    const domain = candidates[0] ?? typed;
    if (this.allowedDomains.some((allowed) => allowed === typed || allowed === domain)) {
      return { allowed: true, via: "allowlisted" };
    }
    if (candidates.length > 0) {
      const listed = await this.deps.allowlist.findAnyOf({ domains: candidates });
      if (listed.length > 0) return { allowed: true, via: "allowlisted" };
    }
    return { allowed: false, reason: "plus_address", domain };
  }
}
