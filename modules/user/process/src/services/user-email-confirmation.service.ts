import { createLogger } from "@langwatch/observability";
import {
  adoptByFederatedSignInInputSchema,
  markEmailConfirmedInputSchema,
  type AdoptByFederatedSignInInput,
  type EmailConfirmationOutcome,
  type MarkEmailConfirmedInput,
  type ProofAdoption,
} from "@langwatch/user-contract";

import type { UserRepository } from "../repositories/user.repository.ts";

const logger = createLogger("langwatch:user:email-confirmation");

type EmailConfirmationRepository = Pick<
  UserRepository,
  | "markEmailConfirmed"
  | "appendEmailVerifiedFact"
  | "adoptByPasswordReset"
  | "adoptByFederatedSignIn"
  | "countFederatedAdoptionDrops"
>;

/**
 * Confirming in place keeps every method; a reset's adoption keeps only the password it set, a
 * single sign-on's only the link that vouched. Both drop two-step enrolments made before the proof.
 */
export class UserEmailConfirmationService {
  static create(options: {
    repository: EmailConfirmationRepository;
  }): UserEmailConfirmationService {
    return new UserEmailConfirmationService(options.repository);
  }

  private constructor(private readonly repository: EmailConfirmationRepository) {}

  /**
   * Asked only after an adoption answered `adopted`, so the confirmation is new even when
   * identity's projection flipped the row first. Its fact is durable: a failed append fails the
   * proof, whose retry restates it.
   */
  async markEmailConfirmed(input: MarkEmailConfirmedInput): Promise<EmailConfirmationOutcome> {
    const parsed = markEmailConfirmedInputSchema.parse(input);
    const outcome = await this.repository.markEmailConfirmed({
      id: parsed.userId,
      email: parsed.email,
    });
    if (outcome === "already_confirmed") {
      await this.repository.appendEmailVerifiedFact({ id: parsed.userId });
    }

    return outcome;
  }

  async adoptByPasswordReset(input: MarkEmailConfirmedInput): Promise<ProofAdoption> {
    const parsed = markEmailConfirmedInputSchema.parse(input);
    const adoption = await this.repository.adoptByPasswordReset({
      id: parsed.userId,
      email: parsed.email,
    });
    await this.restateWhenAlreadyConfirmed({ outcome: adoption.outcome, id: parsed.userId });

    return adoption;
  }

  async adoptByFederatedSignIn(input: AdoptByFederatedSignInInput): Promise<ProofAdoption> {
    const parsed = adoptByFederatedSignInInputSchema.parse(input);
    const adoption = await this.repository.adoptByFederatedSignIn({
      id: parsed.userId,
      email: parsed.email,
      vouchedBy: parsed.vouchedBy,
      vouchingLinkWritten: parsed.vouchingLinkWritten,
    });
    await this.restateWhenAlreadyConfirmed({ outcome: adoption.outcome, id: parsed.userId });

    return adoption;
  }

  countFederatedAdoptionDrops(input: AdoptByFederatedSignInInput): Promise<number> {
    const parsed = adoptByFederatedSignInInputSchema.parse(input);

    return this.repository.countFederatedAdoptionDrops({
      id: parsed.userId,
      email: parsed.email,
      vouchedBy: parsed.vouchedBy,
    });
  }

  /**
   * An adoption that finds the row confirmed before the proof began restates the email verified
   * fact. Best-effort: nothing new was confirmed, and a failed restate must not fail the reset or
   * the sign-in that proved it.
   */
  private async restateWhenAlreadyConfirmed({
    outcome,
    id,
  }: {
    outcome: ProofAdoption["outcome"];
    id: string;
  }): Promise<void> {
    if (outcome !== "already_confirmed") return;
    try {
      await this.repository.appendEmailVerifiedFact({ id });
    } catch (err) {
      logger.warn({ err, userId: id }, "email verified restate not recorded");
    }
  }
}
