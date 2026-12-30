/**
 * The organizations a person signed up into or joined, with what each was told at sign-up: what a
 * sign-up accepted after review is replayed from.
 */
import type { SignUpMembership } from "@langwatch/organization-contract";

import type { OrganizationMembershipRepository } from "../repositories/organization-membership.repository.ts";

export class SignUpMembershipService {
  static create(
    repository: Pick<OrganizationMembershipRepository, "findSignUpMemberships">,
  ): SignUpMembershipService {
    return new SignUpMembershipService(repository);
  }

  private constructor(
    private readonly repository: Pick<OrganizationMembershipRepository, "findSignUpMemberships">,
  ) {}

  findSignUpMemberships({ userId }: Readonly<{ userId: string }>): Promise<SignUpMembership[]> {
    return this.repository.findSignUpMemberships(userId);
  }
}
