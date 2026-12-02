import {
  markEmailConfirmedInputSchema,
  type EmailConfirmationOutcome,
  type MarkEmailConfirmedInput,
} from "@langwatch/user-contract";

import type { UserRepository } from "../repositories/user.repository.ts";

/** Never deletes a sign-in method or a passkey: unlike an adoption, nothing predates it. */
export class UserEmailConfirmationService {
  static create(options: {
    repository: Pick<UserRepository, "markEmailConfirmed">;
  }): UserEmailConfirmationService {
    return new UserEmailConfirmationService(options.repository);
  }

  private constructor(private readonly repository: Pick<UserRepository, "markEmailConfirmed">) {}

  markEmailConfirmed(input: MarkEmailConfirmedInput): Promise<EmailConfirmationOutcome> {
    const parsed = markEmailConfirmedInputSchema.parse(input);

    return this.repository.markEmailConfirmed({ id: parsed.userId, email: parsed.email });
  }
}
