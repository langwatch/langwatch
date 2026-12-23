/**
 * An automation in a personal project sends nothing unless whoever saved it last may look inside
 * (ADR-272). It is answered as paused for this reason, which is worked out and never stored.
 */
export const OWNER_HOLD_REASON = "owner_must_save";

/** What the owner, the one person who can open the project, reads about it. */
export const OWNER_HOLD_EXPLANATION =
  "This is a personal project and there is no record that you saved this automation last, " +
  "so it sends nothing. " +
  "Save this automation again to turn it back on.";
