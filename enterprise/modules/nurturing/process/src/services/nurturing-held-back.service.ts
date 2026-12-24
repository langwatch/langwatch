// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import type { NurturingClaimRepository } from "../repositories/nurturing-claim.repository.ts";

/** A wait for review has no set end, so the mark outlives any realistic one. */
const HELD_BACK_WINDOW_SECONDS = 365 * 24 * 60 * 60;

/** A send that happens once per person and organization, and was not made. */
export type HeldBack = Readonly<{
  kind: "signed_up" | "invite_accepted" | "sso_auto_added";
  userId: string;
  organizationId: string;
}>;

/**
 * Remembers, in the claim store, the one-off sends not made for a held sign-up, so staff's
 * Accept makes exactly those and never one that had already gone out.
 */
export class NurturingHeldBackService {
  static create(claims: NurturingClaimRepository): NurturingHeldBackService {
    return new NurturingHeldBackService(claims);
  }

  private constructor(private readonly claims: NurturingClaimRepository) {}

  async mark(send: HeldBack): Promise<void> {
    await this.claims.claim(keyOf(send), HELD_BACK_WINDOW_SECONDS);
  }

  isMarked(send: HeldBack): Promise<boolean> {
    return this.claims.exists(keyOf(send));
  }

  /** Something about this person was withheld, so staff's Accept has someone to greet. */
  async markPerson({ userId }: { userId: string }): Promise<void> {
    await this.claims.claim(personKeyOf(userId), HELD_BACK_WINDOW_SECONDS);
  }

  wasPersonHeld({ userId }: { userId: string }): Promise<boolean> {
    return this.claims.exists(personKeyOf(userId));
  }

  async clearPerson({ userId }: { userId: string }): Promise<void> {
    await this.claims.release(personKeyOf(userId));
  }

  /** Called once the send was taken. */
  async clear(send: HeldBack): Promise<void> {
    await this.claims.release(keyOf(send));
  }
}

function keyOf({ kind, userId, organizationId }: HeldBack): string {
  return `nurturing:held_back:${kind}:${userId}:${organizationId}`;
}

function personKeyOf(userId: string): string {
  return `nurturing:held_back:person:${userId}`;
}
