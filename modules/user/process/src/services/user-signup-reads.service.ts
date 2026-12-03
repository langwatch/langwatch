import { domainToASCII, domainToUnicode } from "node:url";

import type { UserAccountOnDomain, UserProfile } from "@langwatch/user-contract";

import type { UserRepository } from "../repositories/user.repository.ts";

const READ_LIMIT_MAX = 500;

/** The install-wide sign-up reads an operator's lease asks (ADR-219): recent and same-domain. */
export class UserSignupReadsService {
  static create(options: {
    repository: Pick<UserRepository, "findCreatedSince" | "findAccountsOnDomain">;
  }): UserSignupReadsService {
    return new UserSignupReadsService(options.repository);
  }

  private constructor(
    private readonly repository: Pick<UserRepository, "findCreatedSince" | "findAccountsOnDomain">,
  ) {}

  findCreatedSince(input: { since: number; limit: number }): Promise<UserProfile[]> {
    return this.repository.findCreatedSince({ since: input.since, limit: clampLimit(input.limit) });
  }

  /** An empty domain, a wildcard or an address matches nobody; both spellings are asked for. */
  async findAccountsOnDomain(input: {
    domain: string;
    limit: number;
  }): Promise<UserAccountOnDomain[]> {
    const domain = input.domain.trim().toLowerCase();
    if (!domain || /[%_@\s]/.test(domain)) return [];
    const domains = [...new Set([domainToASCII(domain), domainToUnicode(domain)])].filter(Boolean);
    if (domains.length === 0) return [];
    return this.repository.findAccountsOnDomain({ domains, limit: clampLimit(input.limit) });
  }
}

function clampLimit(limit: number): number {
  return Math.min(READ_LIMIT_MAX, Math.max(1, Math.trunc(limit)));
}
