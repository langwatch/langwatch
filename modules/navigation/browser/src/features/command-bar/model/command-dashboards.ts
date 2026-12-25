/**
 * The dashboards Quick Search finds by name: the boards the person can open. Pure;
 * `use-dashboard-search.ts` reads the list and says when to offer any.
 * @see modules/navigation/specs/command-bar-products.feature
 */

import { areaBoardPath } from "@langwatch/analytics-client";
import { LayoutDashboard } from "lucide-react";

import type { SearchResult } from "./command-bar-types.ts";

/** What a row reads of a board in the organization's list. */
export type ListedBoard = {
  id: string;
  name: string;
  scope: "PRIVATE" | "PROJECT" | "ORGANIZATION";
  /** Null for a board made at the top of Dashboards, which belongs to no product. */
  homeProduct: string | null;
  /** The storing project, where the person may read it; no screen names it with no product. */
  project: { name: string } | null;
  /** Where the board opens; null when no project the person reads can show it. */
  openProject: { slug: string } | null;
  /** The author's display name; null when there is none to name. */
  ownerName: string | null;
};

/** Who sees a board beyond its project's team, in the Dashboards library's words. */
const SCOPE_NOTES: Readonly<Record<ListedBoard["scope"], string>> = {
  PRIVATE: " (Only me)",
  PROJECT: "",
  ORGANIZATION: " (Organization)",
};

/** Project and scope, so two boards of one name read apart; with no product, scope alone. */
function boardDescription({ homeProduct, project, scope }: ListedBoard): string {
  const place = project && homeProduct !== null ? ` in ${project.name}` : "";
  return `Dashboard${place}${SCOPE_NOTES[scope]}`;
}

/** Beyond this a longer query serves better than a longer list. */
const MAX_DASHBOARD_RESULTS = 10;

/** 0 for the very name typed, 1 for a name starting with it, 2 for one holding it further in. */
function matchRank({ name, lowerQuery }: { name: string; lowerQuery: string }): number {
  const lowerName = name.toLowerCase();
  if (lowerName === lowerQuery) return 0;
  return lowerName.startsWith(lowerQuery) ? 1 : 2;
}

/** The dashboards whose name holds the query, the closest names first. */
export function dashboardSearchResults({
  query,
  boards,
  hasOrganizationLibrary,
}: {
  query: string;
  boards: readonly ListedBoard[];
  /** Boards then open under `/dashboards`, as the library opens them. */
  hasOrganizationLibrary: boolean;
}): SearchResult[] {
  const lowerQuery = query.toLowerCase();
  const rows = boards.flatMap((board) => {
    const { name, openProject, ownerName } = board;
    if (!openProject || !name.toLowerCase().includes(lowerQuery)) return [];
    const path = areaBoardPath({
      area: hasOrganizationLibrary ? "dashboards" : "llm-ops",
      dashboardId: board.id,
      projectSlug: openProject.slug,
    });
    return [{ id: board.id, name, ownerName, description: boardDescription(board), path }];
  });

  // Twins are looked for in every row, so one the cap cuts still gets the other its author.
  const results = rows.map(({ id, name, ownerName, description, path }): SearchResult => {
    const hasTwin = rows.some(
      (row) => row.id !== id && row.name === name && row.description === description,
    );
    return {
      id: `dashboard-${id}`,
      label: name,
      description: hasTwin && ownerName ? `${description}, by ${ownerName}` : description,
      icon: LayoutDashboard,
      path,
      type: "dashboard",
    };
  });

  const rankOf = ({ label }: SearchResult) => matchRank({ name: label, lowerQuery });
  return results.toSorted((a, b) => rankOf(a) - rankOf(b)).slice(0, MAX_DASHBOARD_RESULTS);
}
