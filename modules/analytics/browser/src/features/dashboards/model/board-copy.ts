/**
 * What a copy of a board takes from the stored one: who sees it, and what keeps it reading the
 * same data when it is stored in another project (ADR-002, decision 13; ADR-003). Pure.
 * @see modules/dashboard/specs/dashboards-v4.feature
 */

import type { BoardTemplateWidget } from "@langwatch/analytics-catalogue";
import {
  DEFAULT_DASHBOARD_HOME_PRODUCT,
  type DashboardDataFrom,
  type DashboardProduct,
  type DashboardScope,
  homeAllowsScope,
} from "@langwatch/dashboard-contract";

import { withNamedProject } from "./board-widgets.ts";

/** The project a board never picked reads where it is shown, and that project as a Data from. */
export type ShownSource = Readonly<{ projectId: string; dataFrom: DashboardDataFrom }>;

/** Why a Coding agents copy can't be kept: my personal project failed to load, or I have none. */
export type CopyHold = "failed" | "none";

/** What each hold says; a copy is never kept in a team's project in its place (ADR-004). */
export const COPY_HOLD_NOTICES: Readonly<
  Record<CopyHold, Readonly<{ title: string; description: string }>>
> = {
  failed: {
    title: "Couldn't load your personal project",
    description: "Coding agents dashboards are kept there, so nothing was copied. Try again.",
  },
  none: {
    title: "You have no personal project to keep this in",
    description:
      "Coding agents dashboards are kept in your own personal project. Ask an admin for one you can create dashboards in.",
  },
};

/** What is said of a new board that failed part way and could not be removed. */
export function halfMadeNotice({ name }: { name: string }) {
  return {
    title: `"${name}" is incomplete`,
    description:
      "It's missing widgets and couldn't be removed. Delete it from your dashboards, or ask an admin to.",
  };
}

/**
 * Who sees a copy: whoever sees its source. From an org-level page, one stored outside the source's
 * project is Only me; from a project's, an Organization board's is Project where its product has
 * projects (ADR-002, decision 13).
 */
export function copyScope({
  source: { projectId, scope, homeProduct = DEFAULT_DASHBOARD_HOME_PRODUCT },
  atOrganization,
  storedIn,
}: {
  source: { projectId: string; scope: DashboardScope; homeProduct?: DashboardProduct };
  atOrganization: boolean;
  storedIn: string;
}): DashboardScope {
  if (atOrganization) return projectId === storedIn ? scope : "PRIVATE";
  const hasProjects = homeAllowsScope({ homeProduct, scope: "PROJECT" });
  return hasProjects && scope === "ORGANIZATION" ? "PROJECT" : scope;
}

/**
 * The project a board never picked reads: the one it is shown in, or with no product the one that
 * stores it (ADR-004). Undefined for Gateway and Governance, which read all of mine.
 */
export function neverPickedReads({
  source: { projectId, homeProduct },
  shownIn,
}: {
  source: { projectId: string; homeProduct: DashboardProduct };
  shownIn: string;
}): string | undefined {
  if (homeProduct === null) return projectId;
  return homeProduct === "gateway" || homeProduct === "governance" ? void 0 : shownIn;
}

/** A personal project is never a Data from: my own is picked as my coding agents. */
export function shownSource({
  projectId,
  personalProjectId,
  userId,
}: {
  projectId: string;
  /** My own personal project; null with none. */
  personalProjectId: string | null;
  userId: string | undefined;
}): ShownSource {
  const isMine = userId !== void 0 && projectId === personalProjectId;
  const dataFrom: DashboardDataFrom = isMine
    ? { kind: "coding-agents", userId }
    : { kind: "project", projectId };
  return { projectId, dataFrom };
}

/**
 * Keeps a copy on the project its source was shown in: as its Data from, or named on each query
 * that names none where a widget names another project or the board has no product, whose widgets
 * always name theirs (ADR-004).
 */
export function keepShownSource({
  widgets,
  shown: { projectId, dataFrom },
  homeProduct,
}: {
  widgets: readonly BoardTemplateWidget[];
  shown: ShownSource;
  homeProduct: DashboardProduct | undefined;
}): { widgets: readonly BoardTemplateWidget[]; dataFrom: DashboardDataFrom | undefined } {
  const namesAnother = widgets.some(({ definition }) =>
    definition.queries.some(({ projects }) => projects?.some((id) => id !== projectId)),
  );
  if (!namesAnother && homeProduct !== null) return { widgets, dataFrom };
  return { widgets: withNamedProject({ widgets, projectId }), dataFrom: void 0 };
}
