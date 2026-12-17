/**
 * Who may create an account here, and who may found an organization, from the sign-up settings,
 * `ADMIN_EMAILS`, the banned domains (ADR-218) and one account per inbox (ADR-221). Specs:
 * specs/auth/sign-up-{restriction,disposable-email,banned-domains,one-account-per-inbox}.feature
 */
import type { AuthzApi } from "@langwatch/authz-contract";
import {
  OrganizationCreationRestrictedError,
  type OrganizationCreationVerdict,
  type PendingInvitationForCaller,
  type SignUpMode,
  type SignUpVerdict,
} from "@langwatch/organization-contract";

import type { BannedEmailDomainRepository } from "../repositories/banned-email-domain.repository.ts";
import type { SignUpPolicyRepository } from "../repositories/sign-up-policy.repository.ts";
import { bannedDomainCandidates } from "../rules/banned-email-domain.rules.ts";
import { isDisposableEmailDomain } from "../rules/disposable-email.rules.ts";
import type { SignUpScreeningFacts } from "../rules/sign-up-screening.rules.ts";
import type { PlusAddressPolicyService } from "./plus-address-policy.service.ts";

export interface SignUpPolicySettings {
  mode: SignUpMode;
  /** Lowercased, without a leading `@`; empty means any domain. */
  allowedDomains: readonly string[];
  /** `ADMIN_EMAILS`, as written. */
  adminEmails: readonly string[];
  /** Whether a new address on a disposable email domain is refused. */
  refuseDisposableEmails: boolean;
}

interface SignUpPolicyDependencies {
  settings: SignUpPolicySettings;
  repository: SignUpPolicyRepository;
  /** The domains platform operators banned (ADR-218), read once per sign-up. */
  bannedDomains: Pick<BannedEmailDomainRepository, "findAnyOf">;
  /** One account per inbox (ADR-221), asked before every other branch. */
  plusAddresses: Pick<PlusAddressPolicyService, "check">;
  /** Whether an account holds the platform-operator grant: `ops:manage` on the platform. */
  authorization: Pick<AuthzApi, "can">;
  /** The addresses the caller has proven, read only on an invite-only installation. */
  findProvenAddresses(input: { userId: string }): Promise<readonly string[]>;
}

/** A ban the store confirmed reads "banned" (ADR-228); a failed read fell back to the floor. */
function throwawayReasonOf(ban: { banned: boolean }): "banned_domain" | "disposable_email" {
  return ban.banned && !("failure" in ban) ? "banned_domain" : "disposable_email";
}

function domainOf(email: string): string {
  const at = email.lastIndexOf("@");
  return at === -1 ? "" : email.slice(at + 1);
}

export class SignUpPolicyService {
  private readonly adminEmails: readonly string[];

  static create(dependencies: SignUpPolicyDependencies): SignUpPolicyService {
    return new SignUpPolicyService(dependencies);
  }

  private constructor(private readonly dependencies: SignUpPolicyDependencies) {
    this.adminEmails = dependencies.settings.adminEmails.map((email) => email.toLowerCase());
  }

  /** Whether `email` may create a new account here; `hasAnyAccount` comes from the caller. */
  async checkSignUp({
    email,
    hasAnyAccount,
  }: {
    email: string;
    hasAnyAccount: boolean;
  }): Promise<SignUpVerdict> {
    // First, before the open-mode answer; an exact `ADMIN_EMAILS` address passes it (ADR-221).
    const ruled = await this.dependencies.plusAddresses.check({
      email: email.trim().toLowerCase(),
    });
    if (ruled.allowed) return this.checkSettings({ email, hasAnyAccount });
    // The settings answer first, so a taken and a free inbox get one refusal (ADR-117).
    const settled = await this.checkSettings({ email, hasAnyAccount });
    if (!settled.allowed) return settled;
    return {
      allowed: false,
      reason: "inbox_taken",
      holderEmail: ruled.holderEmail,
      holderUserId: ruled.holderUserId,
    };
  }

  private async checkSettings({
    email,
    hasAnyAccount,
  }: {
    email: string;
    hasAnyAccount: boolean;
  }): Promise<SignUpVerdict> {
    const { mode, allowedDomains, refuseDisposableEmails } = this.dependencies.settings;
    const address = email.trim().toLowerCase();
    const domain = domainOf(address);
    // A domain the operator lists in SIGN_UP_ALLOWED_DOMAINS is their decision, not a throwaway.
    const floor =
      refuseDisposableEmails &&
      !allowedDomains.includes(domain) &&
      isDisposableEmailDomain({ domain });
    // Past the code floor, an operator's ban applies whatever the throwaway setting (ADR-218).
    // A failed read still lets the exemptions below answer, then fails as the store's own error.
    const ban = allowedDomains.length === 0 ? await this.readBan({ domain }) : { banned: false };
    const disposable = floor || ban.banned;

    // The default configuration answers a permanent address after the one banned-domain read.
    const inviteOnly = mode === "invite_only";
    if (!inviteOnly && allowedDomains.length === 0 && !disposable) {
      return { allowed: true, via: "open" };
    }
    if (this.adminEmails.includes(address)) {
      return { allowed: true, via: "instance_admin" };
    }
    // An invited address may sign up whatever its domain.
    const invited = await this.dependencies.repository.findPendingInviteCodes({ email: address });
    if (invited.length > 0) {
      return { allowed: true, via: "invitation" };
    }
    if (allowedDomains.length > 0 && !allowedDomains.includes(domain)) {
      return { allowed: false, reason: "domain_not_allowed" };
    }
    if ("failure" in ban && !floor) throw ban.failure;
    if (disposable) {
      return { allowed: false, reason: throwawayReasonOf(ban) };
    }
    if (!inviteOnly) {
      return { allowed: true, via: "open" };
    }
    // With no `ADMIN_EMAILS`, the first account bootstraps the installation.
    if (this.adminEmails.length === 0 && !hasAnyAccount) {
      return { allowed: true, via: "first_account" };
    }
    return { allowed: false, reason: "invite_only" };
  }

  /**
   * The facts a sign-up screening decides over (ADR-223): the let-in list, the throwaway and
   * banned-domain rules {@link checkSignUp} applies, and a pending invitation. A failed read
   * throws.
   */
  async readScreeningFacts({ email }: { email: string }): Promise<SignUpScreeningFacts> {
    const { allowedDomains, refuseDisposableEmails } = this.dependencies.settings;
    const address = email.trim().toLowerCase();
    const domain = domainOf(address);
    const ownDomain = allowedDomains.includes(domain);
    const ban = ownDomain ? { banned: false } : await this.readBan({ domain });
    if ("failure" in ban) throw ban.failure;
    const invited = await this.dependencies.repository.findPendingInviteCodes({ email: address });
    return {
      letIn: this.adminEmails.includes(address),
      throwaway: refuseDisposableEmails && !ownDomain && isDisposableEmailDomain({ domain }),
      banned: ban.banned,
      invited: invited.length > 0,
    };
  }

  /** Whether an operator banned the domain or a parent; a failed read counts as banned, kept. */
  private async readBan({
    domain,
  }: {
    domain: string;
  }): Promise<{ banned: boolean } | { banned: true; failure: unknown }> {
    const domains = bannedDomainCandidates({ domain });
    if (domains.length === 0) return { banned: false };
    try {
      return { banned: (await this.dependencies.bannedDomains.findAnyOf({ domains })).length > 0 };
    } catch (failure) {
      return { banned: true, failure };
    }
  }

  /**
   * Whether the signed-in caller may found a new organization. In
   * `invite_only` mode that is an instance administrator, or anyone while the
   * installation has no organization yet.
   */
  async checkOrganizationCreation({
    userId,
    email,
  }: {
    userId: string;
    email: string | null | undefined;
  }): Promise<OrganizationCreationVerdict> {
    if (this.dependencies.settings.mode !== "invite_only") return { allowed: true, via: "open" };

    const address = (email ?? "").trim().toLowerCase();
    if (address && this.adminEmails.includes(address)) {
      return { allowed: true, via: "instance_admin" };
    }
    const operator = await this.dependencies.authorization.can({
      principal: { type: "user", id: userId },
      permission: "ops:manage",
      scope: { type: "platform" },
    });
    if (operator) {
      return { allowed: true, via: "instance_admin" };
    }
    if (!(await this.dependencies.repository.hasAnyOrganization())) {
      return { allowed: true, via: "first_organization" };
    }
    return { allowed: false, reason: "invite_only" };
  }

  /** {@link checkOrganizationCreation}, throwing the handled refusal when it says no. */
  async assertOrganizationCreation(input: {
    userId: string;
    email: string | null | undefined;
  }): Promise<void> {
    const verdict = await this.checkOrganizationCreation(input);
    if (!verdict.allowed) throw new OrganizationCreationRestrictedError();
  }

  /**
   * The invitation a signed-in person with no organization should be sent to.
   * Answered only in `invite_only` mode, over addresses the account has proven.
   */
  async getPendingInvitation({
    userId,
    email,
  }: {
    userId: string;
    email: string | null | undefined;
  }): Promise<PendingInvitationForCaller> {
    if (this.dependencies.settings.mode !== "invite_only") return { inviteCode: null };

    const proven = await this.dependencies.findProvenAddresses({ userId });
    const fallback = email ? [email] : [];
    for (const address of proven.length > 0 ? proven : fallback) {
      const [inviteCode] = await this.dependencies.repository.findPendingInviteCodes({
        email: address.trim().toLowerCase(),
      });
      if (inviteCode) return { inviteCode };
    }
    return { inviteCode: null };
  }
}
