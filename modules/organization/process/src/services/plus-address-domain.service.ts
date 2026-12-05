/**
 * The domains that allow plus-addressed sign-ups (ADR-221). An operator's signed change claims its
 * nonce once, then is all or none; an approved agent's skips what is already so.
 * Spec: modules/organization/specs/plus-address-domains.feature
 */
import type { LicensingApi } from "@langwatch/enterprise-licensing-contract";
import { generate } from "@langwatch/ksuid";
import {
  canonicalPlusAddressDomain,
  normalisePlusAddressDomain,
  type PlusAddressChange,
  type PlusAddressDomain,
  PlusAddressDomainDecisionUsedError,
  PlusAddressDomainDuplicateError,
  PlusAddressDomainNotFoundError,
  type PlusAddressDomainsActor,
  type PlusAddressDomainsChanged,
  type PlusAddressDomainsOverview,
} from "@langwatch/organization-contract";
import type { Instant } from "@langwatch/time";
import type { UserApi } from "@langwatch/user-contract";

import type { PlusAddressDecisionClaimRepository } from "../repositories/plus-address-decision-claim.repository.ts";
import type {
  PlusAddressDomainRepository,
  PlusAddressDomainRow,
} from "../repositories/plus-address-domain.repository.ts";

type PlusAddressDomainDependencies = Readonly<{
  repository: PlusAddressDomainRepository;
  claims: PlusAddressDecisionClaimRepository;
  /** The user module answers for each operator's email (it owns the `User` table). */
  users: Pick<UserApi, "getProfiles">;
  /** Throws when the licence store does not answer, so the read fails rather than misreport. */
  licensing: Pick<LicensingApi, "getPlatformSsoLicence">;
  now: () => Instant;
}>;

export class PlusAddressDomainService {
  private constructor(private readonly deps: PlusAddressDomainDependencies) {}

  static create(deps: PlusAddressDomainDependencies): PlusAddressDomainService {
    return new PlusAddressDomainService(deps);
  }

  /** Every allowlisted domain, newest first, with its operator's email, and whether it applies. */
  async find(): Promise<PlusAddressDomainsOverview> {
    const [licence, rows] = await Promise.all([
      this.deps.licensing.getPlatformSsoLicence(),
      this.deps.repository.findAll(),
    ]);
    return {
      enforced: licence === "licensed",
      domains: viewsOf({ rows, emailOf: await this.emailsOf({ rows }) }),
    };
  }

  /** Which of these stored names are allowlisted now, by exact domain. */
  async findListed({ domains }: { domains: readonly string[] }): Promise<string[]> {
    return (await this.deps.repository.findAnyOf({ domains })).map(({ domain }) => domain);
  }

  /**
   * Checks every name before the nonce is claimed, so a refused name spends no signature.
   * @throws {PlusAddressDomainInvalidError} and the other name refusals, on an allow
   * @throws {PlusAddressDomainDecisionUsedError} when an operator's nonce was already claimed
   * @throws {PlusAddressDomainDuplicateError} or {PlusAddressDomainNotFoundError} for an operator
   */
  async change({
    change,
    domains,
    reason,
    by,
  }: {
    change: PlusAddressChange;
    domains: readonly string[];
    reason: string | null;
    by: PlusAddressDomainsActor;
  }): Promise<PlusAddressDomainsChanged> {
    const names = [
      ...new Set(
        domains.map((raw) =>
          change === "allow"
            ? normalisePlusAddressDomain({ raw })
            : canonicalPlusAddressDomain({ raw }),
        ),
      ),
    ];
    if (by.kind === "operator" && !(await this.deps.claims.claim({ nonce: by.nonce }))) {
      throw new PlusAddressDomainDecisionUsedError();
    }
    const changed =
      change === "allow"
        ? await this.allow({ names, reason, by })
        : await this.remove({ names, by });
    return { change, changed, unchanged: names.filter((name) => !changed.includes(name)) };
  }

  private async allow({
    names,
    reason,
    by,
  }: {
    names: readonly string[];
    reason: string | null;
    by: PlusAddressDomainsActor;
  }): Promise<string[]> {
    const createdAt = this.deps.now();
    const rows: PlusAddressDomainRow[] = names.map((domain) => ({
      id: generate("plusaddressdomain").toString(),
      domain,
      reason: reason?.trim() ? reason.trim() : null,
      allowedById: by.kind === "operator" ? by.userId : by.operatorUserId,
      via: by.kind === "operator" ? "ops" : "agent",
      staffAccessRequestId: by.kind === "agent" ? by.requestId : null,
      createdAt,
    }));
    if (by.kind === "agent") {
      return (await this.deps.repository.createUnlisted({ rows })).map(({ domain }) => domain);
    }
    const written = await this.deps.repository.createAll({ rows });
    if (!written.created) throw new PlusAddressDomainDuplicateError({ domain: written.duplicate });
    return [...names];
  }

  private async remove({
    names,
    by,
  }: {
    names: readonly string[];
    by: PlusAddressDomainsActor;
  }): Promise<string[]> {
    if (by.kind === "agent") return this.deps.repository.deleteListed({ domains: names });
    const removed = await this.deps.repository.deleteAll({ domains: names });
    if (!removed.deleted) throw new PlusAddressDomainNotFoundError({ domain: removed.missing });
    return [...names];
  }

  private async emailsOf({
    rows,
  }: {
    rows: readonly PlusAddressDomainRow[];
  }): Promise<ReadonlyMap<string, string | null>> {
    const userIds = [
      ...new Set(rows.flatMap((row) => (row.allowedById === null ? [] : [row.allowedById]))),
    ];
    if (userIds.length === 0) return new Map();
    const profiles = await this.deps.users.getProfiles({ userIds });
    return new Map(profiles.map(({ id, email }) => [id, email]));
  }
}

function viewsOf({
  rows,
  emailOf,
}: {
  rows: readonly PlusAddressDomainRow[];
  emailOf: ReadonlyMap<string, string | null>;
}): PlusAddressDomain[] {
  return rows.map((row) => ({
    domain: row.domain,
    reason: row.reason,
    allowedBy:
      row.allowedById === null
        ? null
        : { userId: row.allowedById, email: emailOf.get(row.allowedById) ?? null },
    via: row.via,
    staffAccessRequestId: row.staffAccessRequestId,
    createdAt: row.createdAt.epochMilliseconds,
  }));
}
