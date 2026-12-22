import {
  adoptByFederatedSignInInputSchema,
  markEmailConfirmedInputSchema,
  type AdoptByFederatedSignInInput,
  type EmailConfirmationOutcome,
  type MarkEmailConfirmedInput,
  type ProofAdoption,
} from "@langwatch/user-contract";

import type { UserRepository } from "../repositories/user.repository.ts";

/**
 * Confirming in place keeps every method; a reset's adoption keeps only the password it set, a
 * single sign-on's only the link that vouched. Both drop two-step enrolments made before the proof.
 */
export class UserEmailConfirmationService {
  static create(options: {
    repository: Pick<
      UserRepository,
      | "markEmailConfirmed"
      | "adoptByPasswordReset"
      | "adoptByFederatedSignIn"
      | "countFederatedAdoptionDrops"
    >;
  }): UserEmailConfirmationService {
    return new UserEmailConfirmationService(options.repository);
  }

  private constructor(
    private readonly repository: Pick<
      UserRepository,
      | "markEmailConfirmed"
      | "adoptByPasswordReset"
      | "adoptByFederatedSignIn"
      | "countFederatedAdoptionDrops"
    >,
  ) {}

  markEmailConfirmed(input: MarkEmailConfirmedInput): Promise<EmailConfirmationOutcome> {
    const parsed = markEmailConfirmedInputSchema.parse(input);

    return this.repository.markEmailConfirmed({ id: parsed.userId, email: parsed.email });
  }

  adoptByPasswordReset(input: MarkEmailConfirmedInput): Promise<ProofAdoption> {
    const parsed = markEmailConfirmedInputSchema.parse(input);

    return this.repository.adoptByPasswordReset({ id: parsed.userId, email: parsed.email });
  }

  adoptByFederatedSignIn(input: AdoptByFederatedSignInInput): Promise<ProofAdoption> {
    const parsed = adoptByFederatedSignInInputSchema.parse(input);

    return this.repository.adoptByFederatedSignIn({
      id: parsed.userId,
      email: parsed.email,
      vouchedBy: parsed.vouchedBy,
      vouchingLinkWritten: parsed.vouchingLinkWritten,
    });
  }

  countFederatedAdoptionDrops(input: AdoptByFederatedSignInInput): Promise<number> {
    const parsed = adoptByFederatedSignInInputSchema.parse(input);

    return this.repository.countFederatedAdoptionDrops({
      id: parsed.userId,
      email: parsed.email,
      vouchedBy: parsed.vouchedBy,
    });
  }
}
