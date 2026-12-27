/**
 * The port the inbox screen and everything insight lends read: scope, the release flag,
 * grants, the address, notices, the clipboard and Langy's ask. Mounted above the routed tree,
 * so the bell in the topbar and a board's header find it too.
 */

import type { LangyAskRequest } from "@langwatch/langy-contract";
import { createContext, useContext } from "react";

export type InsightHostProject = {
  id: string;
  slug: string;
  /** The project's kind (`application`, `aggregate`, ...), when the scope has read it. */
  kind?: string;
  /** Whether it is a member's personal project, which has no Team feed (ADR-006). */
  isPersonal?: boolean;
};

export type InsightSuccessNotice = { title: string; description?: string };

/** Raw errors travel so the host resolves the words from the error's code. */
export type InsightFailureNotice = { error: unknown; fallbackTitle: string };

export abstract class InsightHostApi {
  /** The project in scope, or undefined outside one or before it resolves. */
  abstract project(): InsightHostProject | undefined;

  /** `release_insights`: undefined while not answered yet. */
  abstract isEnabled(): boolean | undefined;

  /**
   * `release_insight_actions`: a card's agent actions, comment, postpone and the directions for
   * an outside agent. Off or unanswered, the page draws as it did without them.
   */
  abstract isActionsEnabled(): boolean | undefined;

  /** `release_dashboards`: with it off the Dashboards address answers not-found. */
  abstract isDashboardsEnabled(): boolean | undefined;

  abstract hasPermission(permission: string): boolean;

  abstract query(): Readonly<Record<string, string | undefined>>;

  abstract setQuery(next: Readonly<Record<string, string | undefined>>): void;

  abstract navigate(to: string): void;

  abstract succeeded(notice: InsightSuccessNotice): void;

  /** A plain fact about what happened, neither a success nor a failure. */
  abstract informed(notice: InsightSuccessNotice): void;

  abstract failed(failure: InsightFailureNotice): void;

  /** Writes plain text to the clipboard; false where the browser refuses or has none. */
  abstract copyToClipboard(text: string): Promise<boolean>;

  /** Opens Langy with a question or a draft; does nothing where Langy is not installed. */
  abstract askLangy(request: LangyAskRequest): void;
}

const InsightHostContext = createContext<InsightHostApi | undefined>(void 0);

export const InsightHostProvider = InsightHostContext.Provider;

export function useInsightHost(): InsightHostApi {
  const host = useContext(InsightHostContext);
  if (!host) {
    throw new Error(
      "No insight host is mounted above this component; render it inside the insight browser module.",
    );
  }
  return host;
}
