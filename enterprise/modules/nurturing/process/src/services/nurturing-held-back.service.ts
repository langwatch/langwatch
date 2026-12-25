// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import type { CioBatchCall } from "@langwatch/enterprise-nurturing-contract";

import type { NurturingClaimRepository } from "../repositories/nurturing-claim.repository.ts";

/** A wait for review has no set end, so the mark outlives any realistic one. */
const HELD_BACK_WINDOW_SECONDS = 365 * 24 * 60 * 60;

/** A send that happens once per person and organization, and was not made. */
export type HeldBack = Readonly<{
  kind: "signed_up" | "invite_accepted" | "sso_auto_added";
  userId: string;
  organizationId: string;
}>;

/** Person traits only ever sent true by a one-off fact, which no current read rebuilds. */
export const HELD_PERSON_FLAGS = ["has_app_request", "has_virtual_key"] as const;
/** Organization traits only ever sent true by a one-off fact, which no current read rebuilds. */
export const HELD_ORGANIZATION_FLAGS = ["has_governance_source", "has_governance_data"] as const;

/** A true flag not sent to a held person: on their profile, or on one organization of theirs. */
export type HeldFlag = Readonly<{
  trait: (typeof HELD_PERSON_FLAGS)[number] | (typeof HELD_ORGANIZATION_FLAGS)[number];
  userId: string;
  organizationId?: string;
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

  /** Marks the person as well: a failed person mark earlier must not leave the Accept no one. */
  async mark(send: HeldBack): Promise<void> {
    await this.claims.claim(keyOf(send), HELD_BACK_WINDOW_SECONDS);
    await this.markPerson(send);
  }

  /** The true flags of a call not made for a held person, so the Accept sends them. True: any. */
  async markCall(call: CioBatchCall): Promise<boolean> {
    const flags = heldFlagsOf(call);
    for (const flag of flags) await this.claims.claim(flagKeyOf(flag), HELD_BACK_WINDOW_SECONDS);
    if (flags.length > 0) await this.markPerson(call);
    return flags.length > 0;
  }

  /** Called once the call goes after all: its flags are no longer owed. */
  async clearCall(call: CioBatchCall): Promise<void> {
    for (const flag of heldFlagsOf(call)) await this.clearFlag(flag);
  }

  isFlagMarked(flag: HeldFlag): Promise<boolean> {
    return this.claims.exists(flagKeyOf(flag));
  }

  /** Called once the flag was taken. */
  async clearFlag(flag: HeldFlag): Promise<void> {
    await this.claims.release(flagKeyOf(flag));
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

function heldFlagsOf(call: CioBatchCall): HeldFlag[] {
  const { userId } = call;
  if (call.type === "identify") {
    const traits: Record<string, unknown> = call.traits;
    return HELD_PERSON_FLAGS.filter((trait) => traits[trait] === true).map((trait) => ({
      trait,
      userId,
    }));
  }
  if (call.type === "group") {
    const traits: Record<string, unknown> = call.traits ?? {};
    return HELD_ORGANIZATION_FLAGS.filter((trait) => traits[trait] === true).map((trait) => ({
      trait,
      userId,
      organizationId: call.groupId,
    }));
  }
  return [];
}

function flagKeyOf({ trait, userId, organizationId }: HeldFlag): string {
  const subject = organizationId ? `${userId}:${organizationId}` : userId;
  return `nurturing:held_back:flag:${trait}:${subject}`;
}
