import type { AuthzStanding, AuthzStandingInput } from "@langwatch/authz-contract";
import type { Instant } from "@langwatch/time";

/**
 * Who authz treats as gone, from user's deactivation facts (or the stamp a deactivation hands
 * over) and identity's erasure; authz never reads the User table (ARCHITECTURE.md, "Platform
 * operators are a grant"). Every write is idempotent: an older fact than the last changes nothing.
 */
export abstract class AuthzUserStandingRepository {
  abstract recordDeactivated(input: { userId: string; at: Instant }): Promise<void>;
  abstract recordReactivated(input: { userId: string; at: Instant }): Promise<void>;
  /** Erasure is final: no later reactivation restores the user. */
  abstract recordErased(input: { userId: string; at: Instant }): Promise<void>;
  /** The users among these who are deactivated or erased. */
  abstract findInactiveUserIds(input: { userIds: readonly string[] }): Promise<string[]>;
  /** One person in one organisation, and the organisation itself, in one read (ADR-210). A person
   *  whose grant outlived their membership has left; an organisation with no member that ever held
   *  a grant has never had one. */
  abstract getStanding(input: AuthzStandingInput): Promise<AuthzStanding>;
}
