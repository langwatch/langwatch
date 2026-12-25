import type { RefObject } from "react";

/**
 * Whether an instruction came from a turn another person started. The tab still shows that
 * turn's words, but its navigation and page actions are for its starter's own tabs only.
 * Spec: specs/langy/langy-ui-actions.feature
 */
export function isFollowingAnotherPersonsTurn({
  foreignTurnIdRef,
  turnId,
}: {
  /** The adopted turn whose opening message another person wrote, if any. */
  foreignTurnIdRef: RefObject<string | null> | undefined;
  /** The turn whose stream delivered the instruction, not the turn the store tracks now. */
  turnId: string;
}): boolean {
  const foreignTurnId = foreignTurnIdRef?.current ?? null;
  return foreignTurnId !== null && foreignTurnId === turnId;
}
