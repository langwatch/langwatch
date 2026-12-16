/**
 * The whole address, as a string — `UiRoute` answers only path and
 * query, but Deja View keeps its workspace state in the URL FRAGMENT, so
 * the ops host reads `asPath()` from here instead.
 */

import { NavigationType, useLocation, useNavigationType } from "react-router";

export function useUiAddress(): string {
  const location = useLocation();
  return `${location.pathname}${location.search}${location.hash}`;
}

/** How the reader reached this address: a new entry, one replaced in place, or Back/Forward. */
export type UiHistoryAction = "push" | "replace" | "pop";

/** The router's navigation type for the address drawn now, as push, replace or pop. */
export function useUiHistoryAction(): UiHistoryAction {
  const type = useNavigationType();
  if (type === NavigationType.Replace) return "replace";
  return type === NavigationType.Pop ? "pop" : "push";
}
