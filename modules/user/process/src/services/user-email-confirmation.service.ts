import {
  markEmailConfirmedInputSchema,
  type EmailConfirmationOutcome,
  type MarkEmailConfirmedInput,
} from "@langwatch/user-contract";

import type { UserRepository } from "../repositories/user.repository.ts";

/**
 * Confirming in place keeps every method; a reset's adoption keeps only the password it set, a
 * single sign-on's only the federated links.
 */
export class UserEmailConfirmationService {
  static create(options: {
    repository: Pick<
      UserRepository,
      "markEmailConfirmed" | "adoptByPasswordReset" | "adoptByFederatedSignIn"
    >;
  }): UserEmailConfirmationService {
    return new UserEmailConfirmationService(options.repository);
  }

  private constructor(
    private readonly repository: Pick<
      UserRepository,
      "markEmailConfirmed" | "adoptByPasswordReset" | "adoptByFederatedSignIn"
    >,
  ) {}

  markEmailConfirmed(input: MarkEmailConfirmedInput): Promise<EmailConfirmationOutcome> {
    const parsed = markEmailConfirmedInputSchema.parse(input);

    return this.repository.markEmailConfirmed({ id: parsed.userId, email: parsed.email });
  }

  adoptByPasswordReset(input: MarkEmailConfirmedInput): Promise<EmailConfirmationOutcome> {
    const parsed = markEmailConfirmedInputSchema.parse(input);

    return this.repository.adoptByPasswordReset({ id: parsed.userId, email: parsed.email });
  }

  adoptByFederatedSignIn(input: MarkEmailConfirmedInput): Promise<EmailConfirmationOutcome> {
    const parsed = markEmailConfirmedInputSchema.parse(input);

    return this.repository.adoptByFederatedSignIn({ id: parsed.userId, email: parsed.email });
  }
}
