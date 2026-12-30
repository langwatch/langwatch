import type { OrganizationMemberSeats } from "./organization.api.ts";

// Where a provisioned or joining person lands (specs/licensing/seat-limit-at-provisioning.feature):
// the requested role while a full seat is free, else Lite (EXTERNAL), else Lite held pending.
// A Developer is its own seat (ADR-171), so the full seats never move it.
export type AdmissionSeat<Requested extends string> = Readonly<{
  role: Requested | "EXTERNAL";
  /** No access until an admin frees a seat: the membership is written disabled. */
  pending: boolean;
  /** Held for a Lite Member seat only: a freed full seat never admits this person. */
  waitsForLite?: true;
}>;

/** The seat a directory arrival (SCIM create, first single sign-on) lands on while one is free. */
export const DIRECTORY_SEATS = ["FULL", "LITE"] as const;
export type DirectorySeat = (typeof DIRECTORY_SEATS)[number];
export const DEFAULT_DIRECTORY_SEAT: DirectorySeat = "FULL";

/** A stored value read as a seat: anything but LITE is the default. */
export function readDirectorySeat(stored: string | null | undefined): DirectorySeat {
  return stored === "LITE" ? "LITE" : DEFAULT_DIRECTORY_SEAT;
}

export function admissionSeat<Requested extends "ADMIN" | "MEMBER" | "DEVELOPER">({
  requested,
  fullSeatFree,
  liteSeatFree,
  directorySeat = DEFAULT_DIRECTORY_SEAT,
}: Readonly<{
  requested: Requested;
  fullSeatFree: boolean;
  liteSeatFree: boolean;
  /** Only a directory arrival passes it; an asserted ADMIN still takes a free full seat. */
  directorySeat?: DirectorySeat;
}>): AdmissionSeat<Requested> {
  if (requested === "DEVELOPER") return { role: requested, pending: false };
  const wantsLite = directorySeat === "LITE" && requested === "MEMBER";
  if (fullSeatFree && !wantsLite) return { role: requested, pending: false };
  if (liteSeatFree) return { role: "EXTERNAL", pending: false };
  return wantsLite
    ? { role: "EXTERNAL", pending: true, waitsForLite: true }
    : { role: "EXTERNAL", pending: true };
}

/** What `OrganizationApi.createMembership` answers: the row's seat, and whether it waits. */
export type OrganizationAdmission = Readonly<{
  outcome: "created" | "already-present";
  seat: "MEMBER" | "DEVELOPER" | "EXTERNAL";
  pending: boolean;
}>;

/**
 * Whether one more full and one more lite member fit the plan (PC-SCIM-SEAT): an override
 * lifts both caps, else each pool must sit below its allowance. Developers are never capped.
 */
export function seatsFree({
  plan,
  seats,
}: Readonly<{
  plan: Readonly<{
    overrideAddingLimitations?: boolean;
    maxMembers: number;
    maxMembersLite: number;
  }>;
  seats: OrganizationMemberSeats;
}>): Readonly<{ fullSeatFree: boolean; liteSeatFree: boolean }> {
  const lifted = plan.overrideAddingLimitations === true;
  return {
    fullSeatFree: lifted || seats.fullMembers < plan.maxMembers,
    liteSeatFree: lifted || seats.liteMembers < plan.maxMembersLite,
  };
}
