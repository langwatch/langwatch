/**
 * The editor's draft of one widget, or of a new one, and its debounced preview. Taken when the
 * editor opens with any default project in it, so the preview and Save both use it as it stands.
 * @see modules/dashboard/specs/dashboards-widget-flow.feature
 */

import type { DashboardWidgetQuery } from "@langwatch/analytics-contract/dashboard-widget-definition";
import { useUiAnalytics } from "@langwatch/browser-host/analytics";
import { useEffect, useMemo, useRef, useState } from "react";

import { useWidgetDraft } from "../../dashboard-widget/behavior/use-widget-draft.ts";
import { useWidgetPreview } from "../../dashboard-widget/behavior/use-widget-preview.ts";
import { BLANK_WIDGET } from "../model/blank-widget.ts";
import type { BoardPeriod } from "../model/board-period.ts";
import type { BoardWidget } from "../model/board-widgets.ts";
import { editorOpened, queryRan } from "../model/dashboard-usage-events.ts";
import { readingProjects } from "../model/widget-sources.ts";
import type { ProjectPick } from "./use-new-widget-project.ts";

export function useBoardWidgetEditor({
  widget,
  projectPick,
  projectId,
  projectSlug,
  dashboardId,
  period: { periodStart, periodEnd, granularitySeconds },
}: {
  /** The saved widget, or null for a new one. */
  widget: BoardWidget | null;
  /** Set where a project is picked for a new widget: the one its queries name from the start. */
  projectPick?: Pick<ProjectPick, "pickedId"> | undefined;
  projectId: string;
  projectSlug: string;
  dashboardId: string;
  period: BoardPeriod;
}) {
  // Held as it was when the editor opened, as the draft is: a later answer changes neither.
  const [startsOn] = useState(() =>
    widget === null && projectPick?.pickedId !== void 0 ? [projectPick.pickedId] : void 0,
  );
  const seed = widget
    ? { name: widget.name, code: widget.definition.code, queries: widget.definition.queries }
    : {
        ...BLANK_WIDGET,
        queries: readingProjects({ queries: BLANK_WIDGET.queries, projects: startsOn }),
      };
  const draft = useWidgetDraft({ widget: seed, isFrozen: true });
  const namesNewQueries = !!projectPick || !!startsOn;
  const siblingReads = draft.draftQueries.find((query) => query.projects)?.projects;
  const timeWindow = useMemo(
    () => ({ start: periodStart, end: periodEnd }),
    [periodStart, periodEnd],
  );
  const preview = useWidgetPreview({
    code: draft.draftCode,
    queries: draft.draftQueries,
    projectId,
    projectSlug,
    timeWindow,
    granularitySeconds,
    dashboardId,
    ...(widget ? { widgetId: widget.id, widgetName: widget.name } : {}),
  });

  const analytics = useUiAnalytics();
  // The editor's LangWatchQL events: it mounts once per open, so one open sends one.
  const opened = useRef(false);
  const widgetIs = widget ? "existing" : "new";
  useEffect(() => {
    if (opened.current) return;
    opened.current = true;
    analytics.track(editorOpened({ widgetIs }));
  }, [analytics, widgetIs]);
  const runStandalone = (query: DashboardWidgetQuery) => {
    analytics.track(queryRan());
    return preview.runStandalone(query);
  };

  return {
    ...draft,
    ...preview,
    runStandalone,
    /** With no board project to read, a query added here starts on its siblings', else the pick. */
    newQueryProjects: namesNewQueries ? (siblingReads ?? startsOn) : void 0,
    /** A new widget can always be saved; a saved one once something changed. */
    canSave: widget === null || draft.isDirty,
    /** What Save writes. */
    edited: { name: draft.draftName, code: draft.draftCode, queries: draft.draftQueries },
  };
}
