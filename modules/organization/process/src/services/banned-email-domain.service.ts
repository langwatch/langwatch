/**
 * The sign-up email domains platform operators ban (ADR-218): list, ban 1 to 25 at once, unban.
 * An approved agent's ban arrives through staff access naming the operator who approved it.
 * Spec: modules/organization/specs/banned-email-domains.feature
 */
import { generate } from "@langwatch/ksuid";
import {
  BannedEmailDomainDuplicateError,
  BannedEmailDomainNotFoundError,
  type BanEmailDomainsActor,
  type BannedEmailDomain,
  type BannedEmailDomainOnListed,
  canonicalBannedDomain,
  normaliseBannedDomain,
} from "@langwatch/organization-contract";
import type { Instant } from "@langwatch/time";
import type { UserApi } from "@langwatch/user-contract";

import type {
  BannedEmailDomainRepository,
  BannedEmailDomainRow,
} from "../repositories/banned-email-domain.repository.ts";

type BannedEmailDomainDependencies = Readonly<{
  repository: BannedEmailDomainRepository;
  /** The user module answers for each operator's email (it owns the `User` table). */
  users: Pick<UserApi, "getProfiles">;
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

  /** Which of these stored names are banned now, by exact domain. */
  async findListed({ domains }: { domains: readonly string[] }): Promise<string[]> {
    return (await this.deps.repository.findAnyOf({ domains })).map(({ domain }) => domain);
  }

  /**
   * Validates every domain and reads the operator's email first, then writes, so nothing can fail
   * after the write commits: all or none, or with `onListed: "skip"` every unlisted one.
   * @throws {BannedEmailDomainInvalidError} for a name that is not a domain
   * @throws {BannedEmailDomainBareSuffixError} for one label or a common public suffix
   * @throws {BannedEmailDomainMailProviderError} for a consumer mail provider
   * @throws {BannedEmailDomainDuplicateError} for a domain already banned, unless skipped
   */
  async ban({
    domains,
    reason,
    by,
    onListed = "refuse",
  }: {
    domains: readonly string[];
    reason: string | null;
    by: BanEmailDomainsActor;
    onListed?: BannedEmailDomainOnListed;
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
    if (onListed === "skip") {
      return viewsOf({ rows: await this.deps.repository.createUnlisted({ rows }), emailOf });
    }
    const written = await this.deps.repository.createAll({ rows });
    if (!written.created) throw new BannedEmailDomainDuplicateError({ domain: written.duplicate });
    return viewsOf({ rows, emailOf });
  }

  /**
   * Looks the row up by its stored name with no ban refusal, so a later rule never strands it.
   * @throws {BannedEmailDomainNotFoundError} when the domain is not banned
   */
  async unban({ domain }: { domain: string }): Promise<void> {
    const normalised = canonicalBannedDomain({ raw: domain });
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
    if (userIds.length === 0) return new Map();
    const profiles = await this.deps.users.getProfiles({ userIds });
    return new Map(profiles.map(({ id, email }) => [id, email]));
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
