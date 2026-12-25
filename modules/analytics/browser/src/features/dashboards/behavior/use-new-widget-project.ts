/**
 * Which project a widget added here reads (ADR-004): the one the person is in, or the one they pick
 * when adding it, on a board with no product or whose saved Data from they can't use. The pick is
 * kept while the board stays open.
 * @see modules/dashboard/specs/dashboards-where-you-make-them.feature
 */

import type { DashboardWidgetQuery } from "@langwatch/analytics-contract/dashboard-widget-definition";
import { useState } from "react";

import {
  type ReadableProjectsStatus,
  useReadableProjectsRead,
} from "../../../behavior/use-readable-projects.ts";
import { useAnalyticsHost } from "../../../model/analytics-host.ts";
import {
  isCombinedProject,
  type PickableProject,
} from "../../dashboard-widget/model/query-projects.ts";
import { type DataFromReading, newWidgetProject } from "../model/board-data-from.ts";
import { isRefused } from "../model/widget-refusal.ts";
import { readingProjects } from "../model/widget-sources.ts";
import type { SavedBoard } from "./use-saved-dashboards.ts";

/** The choice of a project, put to the person before a widget or a template can be added. */
export type ProjectPick = {
  readonly projects: readonly PickableProject[];
  /** Whether `projects` is known: none while loading or failed says nothing of what there is. */
  readonly status: ReadableProjectsStatus;
  readonly onRetry: () => void;
  /** Undefined until picked, while nothing can be added. */
  readonly pickedId: string | undefined;
  readonly onPick: (projectId: string) => void;
};

/** The queries a widget from the catalogue or a template stores, its project named where needed. */
export type ProjectsFor = (input: {
  queries: readonly DashboardWidgetQuery[];
}) => DashboardWidgetQuery[];

/** Leaves each query to what its board reads: where nothing else is known of the board. */
export const AS_WRITTEN: ProjectsFor = ({ queries }) => [...queries];

/**
 * The projects to pick from, the only one already picked where there is just one. A combined one
 * is left out: its own data is empty.
 */
export function useProjectPick({ enabled }: { enabled: boolean }): ProjectPick | undefined {
  const projectId = useAnalyticsHost().project()?.id ?? "";
  const {
    projects: readable,
    status,
    retry,
  } = useReadableProjectsRead({
    projectId: enabled ? projectId : "",
  });
  const [pickedId, setPickedId] = useState<string | undefined>();
  if (!enabled) return void 0;
  const projects = readable.filter((project) => !isCombinedProject(project));
  const only = projects.length === 1 ? projects[0]?.id : void 0;
  return { projects, status, pickedId: pickedId ?? only, onPick: setPickedId, onRetry: retry };
}

export function useNewWidgetProject({
  board,
  reading,
}: {
  board: Pick<SavedBoard, "homeProduct" | "dataFrom">;
  /** How the reader stands to what the board reads. */
  reading: DataFromReading | undefined;
}): {
  /** Set where the person picks: no product, or a saved Data from they can't use. */
  pick: ProjectPick | undefined;
  /** What Langy is told of a widget it adds here; undefined, it reads the project it is in. */
  project: "pick" | { projectId: string } | undefined;
  projectsFor: ProjectsFor;
} {
  const inViewId = useAnalyticsHost().project()?.id;
  const project = newWidgetProject({ board, isSourceRefused: isRefused(reading), inViewId });
  const pick = useProjectPick({ enabled: project === "pick" });

  const namedId = project === "pick" ? pick?.pickedId : project?.projectId;
  const projectsFor: ProjectsFor = ({ queries }) =>
    readingProjects({ queries, projects: namedId === void 0 ? void 0 : [namedId] });

  return { pick, project, projectsFor };
}
