// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise

/** The last week the plan walked; whom it sends to is each organization's release flag (ADR-006). */
export type DigestSettingsRecord = Readonly<{ lastPlannedWeek: string | null }>;

/** Who is sent to: everyone but the people who opted out, and which week was last planned. */
export interface DigestAudienceRepository {
  /** The subset of these people who opted out of the digest. */
  findUnsubscribed(input: { userIds: readonly string[] }): Promise<string[]>;
  /** Opts the person out, recording the send whose link they used. */
  unsubscribe(input: { userId: string; sendId: string; at: number }): Promise<void>;
  resubscribe(input: { userId: string }): Promise<void>;
  /** Deletes the person's subscription row; a second call finds nothing and changes nothing. */
  forgetUser(input: { userId: string }): Promise<void>;
  getSettings(): Promise<DigestSettingsRecord>;
  markPlanned(input: { isoWeek: string }): Promise<void>;
}
