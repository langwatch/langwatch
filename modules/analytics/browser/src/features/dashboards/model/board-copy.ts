/**
 * What a copy of a board takes from the stored one: who sees it, and what keeps it reading the
 * same data when it is stored in another project (ADR-002, decision 13; ADR-003). Pure.
 * @see modules/dashboard/specs/dashboards-v4.feature
 */

import type { BoardTemplateWidget } from "@langwatch/analytics-catalogue";
import {
  DEFAULT_DASHBOARD_HOME_PRODUCT,
  type DashboardDataFrom,
  type DashboardHomeProduct,
  type DashboardScope,
  homeAllowsScope,
} from "@langwatch/dashboard-contract";

/** The project a board never picked reads where it is shown, and that project as a Data from. */
export type ShownSource = Readonly<{ projectId: string; dataFrom: DashboardDataFrom }>;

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
  source: { projectId: string; scope: DashboardScope; homeProduct?: DashboardHomeProduct };
  atOrganization: boolean;
  storedIn: string;
}): DashboardScope {
  if (atOrganization) return projectId === storedIn ? scope : "PRIVATE";
  const hasProjects = homeAllowsScope({ homeProduct, scope: "PROJECT" });
  return hasProjects && scope === "ORGANIZATION" ? "PROJECT" : scope;
}

/** Whether a board never picked reads the project it is shown in; the others read all of mine. */
export function readsShownProject(homeProduct: DashboardHomeProduct): boolean {
  return homeProduct !== "gateway" && homeProduct !== "governance";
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
 * Keeps a copy on the project its source was shown in. Data from is an outer limit, so where a
 * widget names another project the copy has none, and the widgets naming none name that project.
 */
export function keepShownSource({
  widgets,
  shown: { projectId, dataFrom },
}: {
  widgets: readonly BoardTemplateWidget[];
  shown: ShownSource;
}): { widgets: readonly BoardTemplateWidget[]; dataFrom: DashboardDataFrom | undefined } {
  const namesAnother = widgets.some(({ definition }) =>
    definition.queries.some(({ projects }) => projects?.some((id) => id !== projectId)),
  );
  if (!namesAnother) return { widgets, dataFrom };
  const named = widgets.map((widget) => ({
    ...widget,
    definition: {
      ...widget.definition,
      queries: widget.definition.queries.map((query) => ({
        ...query,
        projects: query.projects ?? [projectId],
      })),
    },
  }));
  return { widgets: named, dataFrom: void 0 };
}
