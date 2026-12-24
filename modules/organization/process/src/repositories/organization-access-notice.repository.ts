/** The things an access notice tells administrators about. */
export type AccessNoticeKind = "seat_request" | "idp_refused" | "team_access";

/** One notice in the outbox; timestamps are epoch milliseconds. */
export type AccessNoticeRow = Readonly<{
  id: string;
  organizationId: string;
  kind: AccessNoticeKind;
  email: string;
  name: string | null;
  idp: string | null;
  idpRefused: boolean;
  dayKey: string;
  createdAt: number;
  mailedAt: number | null;
  /** When the mail reached its recipients; mailed but not delivered is a send in flight. */
  deliveredAt: number | null;
  /** The project link a team access ask named when it was first recorded; null when none. */
  projectSlug: string | null;
  /** Recipients the mail already reached, so a retry mails only the rest. */
  mailedToUserIds: readonly string[];
}>;

/**
 * The mail log for seat requests and refused sign-ins (ruling R5): at most one row per
 * organization, kind, address and UTC day.
 */
export abstract class OrganizationAccessNoticeRepository {
  /**
   * Records the notice; an empty answer means this person was noticed already today. A row from
   * earlier today that was never mailed comes back, so a later arrival retries its mail; so does
   * one claimed before `reclaimBefore` and never delivered, a send that died midway.
   */
  abstract record(input: {
    id: string;
    organizationId: string;
    kind: AccessNoticeKind;
    email: string;
    name: string | null;
    idp: string | null;
    idpRefused: boolean;
    dayKey: string;
    at: number;
    projectSlug?: string | null;
    reclaimBefore?: number;
  }): Promise<AccessNoticeRow[]>;
  /**
   * Marks notices mailed, once each: answers the ids this call marked. A claim made before
   * `reclaimBefore` whose delivery was never marked may be taken over.
   */
  abstract markMailed(input: {
    ids: readonly string[];
    at: number;
    reclaimBefore?: number;
  }): Promise<string[]>;
  /** Records that one recipient's mail went, so no retry mails them again. */
  abstract markRecipientMailed(input: { id: string; userId: string }): Promise<void>;
  /** How many notices about refused sign-ins the organization recorded that UTC day. */
  abstract countRefusedForDay(input: { organizationId: string; dayKey: string }): Promise<number>;
  /** Clears the mailed mark of a notice whose mail never reached the mailer. */
  abstract releaseMailed(input: { id: string }): Promise<void>;
  /** Marks a claimed notice's mail as having reached its recipients. */
  abstract markDelivered(input: { id: string; at: number }): Promise<void>;
  /** The person's notice of this kind that UTC day, whatever its mail state. */
  abstract findForDay(input: {
    organizationId: string;
    kind: AccessNoticeKind;
    email: string;
    dayKey: string;
  }): Promise<AccessNoticeRow[]>;
}
