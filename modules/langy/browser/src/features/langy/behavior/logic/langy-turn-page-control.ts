import type { RefObject } from "react";

import { useLangyStore } from "../../../../behavior/langy.store.ts";

/**
 * Whether this tab is following a turn another person started. It still shows the turn's words,
 * but the turn's navigation and page actions are for its starter's own tabs only.
 * Spec: specs/langy/langy-ui-actions.feature
 */
export function isFollowingAnotherPersonsTurn({
  foreignTurnIdRef,
}: {
  /** The adopted turn whose opening message another person wrote, if any. */
  foreignTurnIdRef: RefObject<string | null> | undefined;
}): boolean {
  const foreignTurnId = foreignTurnIdRef?.current ?? null;
  return foreignTurnId !== null && foreignTurnId === useLangyStore.getState().activeTurnId;
}
