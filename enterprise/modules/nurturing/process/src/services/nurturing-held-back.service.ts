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

  /** A claim that succeeds means there was no mark, so it is given straight back. */
  async isMarked(send: HeldBack): Promise<boolean> {
    if (!(await this.claims.claim(keyOf(send), HELD_BACK_WINDOW_SECONDS))) return true;
    await this.claims.release(keyOf(send));
    return false;
  }

  /** Called once the send was taken. */
  async clear(send: HeldBack): Promise<void> {
    await this.claims.release(keyOf(send));
  }
}

function keyOf({ kind, userId, organizationId }: HeldBack): string {
  return `nurturing:held_back:${kind}:${userId}:${organizationId}`;
}
