import type { BlockedSignUp } from "@langwatch/auth-contract";

/**
 * Auth's own refusals (a rate limit, a failed human check), read once by `blockId` for the person's
 * card (ADR-228 decision 1): the fact carries no address, auth keeps it for 24 hours.
 */
export abstract class BlockedSignUpChannel {
  abstract findBlockedSignUp(input: Readonly<{ blockId: string }>): Promise<BlockedSignUp[]>;
}
