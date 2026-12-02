/**
 * The sign-up email domains platform operators ban (ADR-210): list, ban 1 to 25 at once, unban.
 * An approved agent's ban arrives through staff access naming the operator who approved it.
 * Spec: modules/organization/specs/banned-email-domains.feature
 */
import { generate } from "@langwatch/ksuid";
import {
  BannedEmailDomainDuplicateError,
  BannedEmailDomainNotFoundError,
  type BanEmailDomainsActor,
  type BannedEmailDomain,
} from "@langwatch/organization-contract";
import type { Instant } from "@langwatch/time";

import type {
  BannedEmailDomainRepository,
  BannedEmailDomainRow,
} from "../repositories/banned-email-domain.repository.ts";
import type { OrganizationUserDirectoryRepository } from "../repositories/organization-user-directory.repository.ts";
import { normaliseBannedDomain } from "../rules/banned-email-domain.rules.ts";

type BannedEmailDomainDependencies = Readonly<{
  repository: BannedEmailDomainRepository;
  users: Pick<OrganizationUserDirectoryRepository, "findEmailsByIds">;
  now: () => Instant;
}>;

export class BannedEmailDomainService {
  private constructor(private readonly deps: BannedEmailDomainDependencies) {}

  static create(deps: BannedEmailDomainDependencies): BannedEmailDomainService {
    return new BannedEmailDomainService(deps);
  }

  /** Every banned domain, newest first, each with its operator's email. */
  async find(): Promise<BannedEmailDomain[]> {
    const rows = await this.deps.repository.findAll();
    return viewsOf({ rows, emailOf: await this.emailsOf({ rows }) });
  }

  /**
   * Validates every domain and reads the operator's email first, then writes them all or none,
   * so nothing can fail after the write commits.
   * @throws {BannedEmailDomainInvalidError} for a name that is not a domain
   * @throws {BannedEmailDomainBareSuffixError} for one label alone
   * @throws {BannedEmailDomainDuplicateError} for a domain already banned
   */
  async ban({
    domains,
    reason,
    by,
  }: {
    domains: readonly string[];
    reason: string | null;
    by: BanEmailDomainsActor;
  }): Promise<BannedEmailDomain[]> {
    const normalised = [...new Set(domains.map((raw) => normaliseBannedDomain({ raw })))];
    const createdAt = this.deps.now();
    const rows: BannedEmailDomainRow[] = normalised.map((domain) => ({
      id: generate("bannedemaildomain").toString(),
      domain,
      reason: reason?.trim() ? reason.trim() : null,
      bannedById: by.kind === "operator" ? by.userId : by.operatorUserId,
      via: by.kind === "operator" ? "ops" : "agent",
      staffAccessRequestId: by.kind === "agent" ? by.requestId : null,
      createdAt,
    }));
    const emailOf = await this.emailsOf({ rows });
    const written = await this.deps.repository.createAll({ rows });
    if (!written.created) throw new BannedEmailDomainDuplicateError({ domain: written.duplicate });
    return viewsOf({ rows, emailOf });
  }

  /** @throws {BannedEmailDomainNotFoundError} when the domain is not banned */
  async unban({ domain }: { domain: string }): Promise<void> {
    const normalised = normaliseBannedDomain({ raw: domain });
    if (!(await this.deps.repository.deleteByDomain({ domain: normalised }))) {
      throw new BannedEmailDomainNotFoundError({ domain: normalised });
    }
  }

  private async emailsOf({
    rows,
  }: {
    rows: readonly BannedEmailDomainRow[];
  }): Promise<ReadonlyMap<string, string | null>> {
    const userIds = [...new Set(rows.map((row) => row.bannedById))];
    const emails = await this.deps.users.findEmailsByIds({ userIds });
    return new Map(emails.map(({ userId, email }) => [userId, email]));
  }
}

function viewsOf({
  rows,
  emailOf,
}: {
  rows: readonly BannedEmailDomainRow[];
  emailOf: ReadonlyMap<string, string | null>;
}): BannedEmailDomain[] {
  return rows.map((row) => ({
    domain: row.domain,
    reason: row.reason,
    bannedBy: { userId: row.bannedById, email: emailOf.get(row.bannedById) ?? null },
    via: row.via,
    staffAccessRequestId: row.staffAccessRequestId,
    createdAt: row.createdAt.epochMilliseconds,
  }));
}
