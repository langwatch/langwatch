import { CURATED_BOARD_SEGMENT, curatedBoardWidgetById } from "@langwatch/analytics-catalogue";
import {
  type DashboardWidget,
  DashboardWidgetNotFoundError,
  langWatchQLKeyReachSchema,
} from "@langwatch/analytics-contract";
import { dashboardWidgetSourceSchema } from "@langwatch/analytics-contract/dashboard-widget-definition";
/**
 * Dashboard widgets under `/api/v1/projects/:projectId/analytics/dashboard-widgets`,
 * the `CustomGraph`-playground twin of saved-workbench-chart. This feature owns the
 * wire shapes and the rows; this file only declares the routes.
 */
import {
  apiErrorSchema,
  canonicalBaseResponses,
  defineMiddlewareContext,
  defineRestRouter,
  MANAGEMENT_API_VERSION,
  resolver,
  type RouteResponse,
  nameUnlessMissing,
} from "@langwatch/api/rest";
import {
  assignDashboardWidgetToDashboardSchema,
  createDashboardWidgetSchema,
  DashboardApi,
  dashboardWidgetListSchema,
  dashboardWidgetParamsSchema,
  dashboardWidgetProjectParamsSchema,
  dashboardWidgetResourceSchema,
  updateDashboardWidgetSchema,
} from "@langwatch/dashboard-contract";
import { z } from "zod";

import { readerOfCaller, readerOfKey } from "../rules/dashboard-viewer.rules.ts";

/**
 * The deep link back into the dashboards page for the project this credential
 * resolved. Middleware context, because the deployment's own origin is the process's
 * answer and not a module's — the same reasoning as `savedWorkbenchChartUrl`.
 */
export const dashboardWidgetUrl = defineMiddlewareContext("dashboardWidgetUrl", z.string());

/**
 * Who a widget write comes from: the source it records when its body names none, and the API
 * key it arrives with, so the projects it names are judged as a run of that key would be.
 */
export const dashboardWidgetCaller = defineMiddlewareContext(
  "dashboardWidgetCaller",
  z.object({
    source: dashboardWidgetSourceSchema,
    keyReach: langWatchQLKeyReachSchema.optional(),
  }),
);

/** The tags every operation in this file carries in the published document. */
const WIDGET_TAGS = ["Analytics / LangWatchQL"];

/**
 * The not-found answer every resource operation can give — a missing id and
 * another project's widget alike, deliberately indistinguishable.
 */
const widgetNotFoundResponse: Record<404, RouteResponse> = {
  404: {
    description: "No dashboard widget with this id in this project",
    content: { "application/json": { schema: resolver(apiErrorSchema) } },
  },
};

/** The not-found answer of adding a widget to a board, which either id can cause. */
const widgetOrBoardNotFoundResponse: Record<404, RouteResponse> = {
  404: {
    description:
      "No dashboard widget with this id, or no dashboard with this id, in this project. A dashboard made by POST /api/v1/analytics/reports is an Analytics Report and is not found here.",
    content: { "application/json": { schema: resolver(apiErrorSchema) } },
  },
};

/** A From LangWatch widget links to its board's `curated` page; a stored one to its board. */
function widgetPlatformUrl({
  widget,
  platformUrl,
}: {
  widget: DashboardWidget;
  platformUrl: string;
}): string {
  const curated = curatedBoardWidgetById(widget.id);
  if (curated) {
    return `${platformUrl}/${CURATED_BOARD_SEGMENT}/${encodeURIComponent(curated.templateId)}`;
  }
  return widget.dashboardId
    ? `${platformUrl}/${encodeURIComponent(widget.dashboardId)}`
    : platformUrl;
}

/**
 * The widget as the API publishes it. `platformUrl` is the Dashboards list; a widget on a board
 * links to that board's page.
 */
export function widgetResource(
  widget: DashboardWidget,
  platformUrl: string,
): z.infer<typeof dashboardWidgetResourceSchema> {
  return {
    id: widget.id,
    name: widget.name,
    definition: { ...widget.definition, queries: [...widget.definition.queries] },
    createdAt: widget.createdAt.toString(),
    updatedAt: widget.updatedAt.toString(),
    platformUrl: widgetPlatformUrl({ widget, platformUrl }),
    dashboardId: widget.dashboardId,
    gridColumn: widget.gridColumn,
    gridRow: widget.gridRow,
    colSpan: widget.colSpan,
    rowSpan: widget.rowSpan,
  };
}

/** The project analytics paths stay in project's namespace for good (§8, ruling 2026-10-05). */
const PROJECT_ANALYTICS = {
  owner: "project",
  reason: "dashboard serves the project's analytics sub-resource under its project path",
  permanent: true,
} as const;

export const dashboardWidgetRest = defineRestRouter(DashboardApi)
  .withNamespace("dashboard-widgets")
  .withVersion(MANAGEMENT_API_VERSION)
  .withAddressing("literal", { v1Twin: false })

  .get(
    "/api/v1/projects/:projectId/analytics/dashboard-widgets",
    "getApiV1ProjectsByProjectIdAnalyticsDashboardWidgets",
  )
  .withSharedPath(PROJECT_ANALYTICS)
  .withParams(dashboardWidgetProjectParamsSchema)
  .withCredential("project", { key: true })
  .withPermission("analytics:view")
  .withMiddlewareContext(dashboardWidgetUrl)
  .withOutput(dashboardWidgetListSchema)
  .withDocs({
    summary: "List dashboard widgets",
    description:
      "Lists every dashboard widget in this project, each with the React source file it renders and the named LangWatchQL queries it may run. Saved workbench charts and builder charts are different kinds and are not listed here.",
    tags: WIDGET_TAGS,
    responses: {
      ...canonicalBaseResponses,
      200: { description: "The project's dashboard widgets" },
    },
  })
  .handle(async ({ app, scope, actor, key }, platformUrl) => {
    const projectId = scope.id;
    const widgets = await app.listDashboardWidgets({
      projectId,
      ...readerOfCaller({ actor, key }),
    });

    return { data: widgets.map((widget) => widgetResource(widget, platformUrl)) };
  })

  .post(
    "/api/v1/projects/:projectId/analytics/dashboard-widgets",
    "postApiV1ProjectsByProjectIdAnalyticsDashboardWidgets",
  )
  .keepsRecords()
  .withAudit("dashboardWidgets.create")
  .withSharedPath(PROJECT_ANALYTICS)
  .withParams(dashboardWidgetProjectParamsSchema)
  .withInput(createDashboardWidgetSchema)
  .withCredential("project", { key: true })
  .withPermission("analytics:create")
  .withMiddlewareContext(dashboardWidgetUrl, dashboardWidgetCaller)
  .withOutput(dashboardWidgetResourceSchema)
  .withStatus(201)
  .withDocs({
    summary: "Create a dashboard widget",
    description:
      "Saves a React source file and the named LangWatchQL queries it runs as one dashboard widget, with an optional description the card shows behind its info icon and an optional prompt Langy is drafted with when asked about it. `source` records where the widget came from; without it, the widget is recorded as made through the API. The queries' shape is validated against the widget schema, and their SQL runs only when the widget renders, through LW.query inside the sandbox. While release_lwql_require_time_bound is on for every project a query reads, a query that reads a whole-history view with no usable lower bound on its time column is refused here with the TIME_RANGE_REQUIRED violation its run would get.",
    tags: WIDGET_TAGS,
    responses: {
      ...canonicalBaseResponses,
      201: { description: "The widget was saved" },
    },
  })
  .handle(async ({ app, input, scope, actor, key }, platformUrl, caller) => {
    const projectId = scope.id;
    const widget = await app.createDashboardWidget({
      projectId,
      ...readerOfCaller({ actor, key }),
      ...(caller.keyReach ? { keyReach: caller.keyReach } : {}),
      name: input.name,
      code: input.code,
      queries: input.queries,
      ...(input.description === undefined ? {} : { description: input.description }),
      ...(input.prompt === undefined ? {} : { prompt: input.prompt }),
      source: input.source ?? caller.source,
    });

    return widgetResource(widget, platformUrl);
  })

  .get(
    "/api/v1/projects/:projectId/analytics/dashboard-widgets/:widgetId",
    "getApiV1ProjectsByProjectIdAnalyticsDashboardWidgetsByWidgetId",
  )
  .withSharedPath(PROJECT_ANALYTICS)
  .withParams(dashboardWidgetParamsSchema)
  .withCredential("project", { key: true })
  .withPermission("analytics:view")
  .withMiddlewareContext(dashboardWidgetUrl)
  .withOutput(dashboardWidgetResourceSchema)
  .withDocs({
    summary: "Get a dashboard widget",
    description:
      "Returns one dashboard widget with its React source and named queries. A widget saved in another project is reported as not found. It also answers the read-only template:<templateId>:<key> ids of the From LangWatch boards, which the list route never lists and on which PATCH and DELETE answer 404.",
    tags: WIDGET_TAGS,
    responses: {
      ...canonicalBaseResponses,
      ...widgetNotFoundResponse,
      200: { description: "The dashboard widget" },
    },
  })
  .handle(async ({ app, input, scope, actor, key }, platformUrl) => {
    const projectId = scope.id;
    const widget = await app.getDashboardWidget({
      id: input.widgetId,
      projectId,
      ...readerOfCaller({ actor, key }),
    });

    return widgetResource(widget, platformUrl);
  })

  .patch(
    "/api/v1/projects/:projectId/analytics/dashboard-widgets/:widgetId",
    "patchApiV1ProjectsByProjectIdAnalyticsDashboardWidgetsByWidgetId",
  )
  .keepsRecords()
  .withAudit("dashboardWidgets.update")
  .withSharedPath(PROJECT_ANALYTICS)
  .withParams(dashboardWidgetParamsSchema)
  .withInput(updateDashboardWidgetSchema)
  .withCredential("project", { key: true })
  .withPermission("analytics:update")
  .withMiddlewareContext(dashboardWidgetUrl, dashboardWidgetCaller)
  .withOutput(dashboardWidgetResourceSchema)
  .withDocs({
    summary: "Update a dashboard widget",
    description:
      "Changes a dashboard widget's name, code, queries, description or source. A field the body leaves out keeps its stored value, so code alone keeps the queries and the source is kept unless the body names one. A body with none of these fields is refused. While release_lwql_require_time_bound is on for every project a query reads, a sent query that reads a whole-history view with no usable lower bound on its time column is refused here with the TIME_RANGE_REQUIRED violation its run would get.",
    tags: WIDGET_TAGS,
    responses: {
      ...canonicalBaseResponses,
      ...widgetNotFoundResponse,
      200: { description: "The updated widget" },
    },
  })
  .handle(async ({ app, input, scope, actor, key }, platformUrl, caller) => {
    const projectId = scope.id;
    const { name, code, queries, description, source } = input;
    const widget = await app.updateDashboardWidget({
      id: input.widgetId,
      projectId,
      ...(caller.keyReach ? { keyReach: caller.keyReach } : {}),
      ...readerOfCaller({ actor, key }),
      ...(name === undefined ? {} : { name }),
      ...(code === undefined ? {} : { code }),
      ...(queries === undefined ? {} : { queries }),
      ...(description === undefined ? {} : { description }),
      ...(source === undefined ? {} : { source }),
    });

    return widgetResource(widget, platformUrl);
  })

  .post(
    "/api/v1/projects/:projectId/analytics/dashboard-widgets/:widgetId/dashboard",
    "postApiV1ProjectsByProjectIdAnalyticsDashboardWidgetsByWidgetIdDashboard",
  )
  .keepsRecords()
  .withAudit("dashboardWidgets.assignDashboard")
  .withSharedPath(PROJECT_ANALYTICS)
  .withParams(dashboardWidgetParamsSchema)
  .withInput(assignDashboardWidgetToDashboardSchema)
  .withCredential("project", { key: true })
  .withPermission("analytics:update")
  .withMiddlewareContext(dashboardWidgetUrl)
  .withOutput(dashboardWidgetResourceSchema)
  .withDocs({
    summary: "Add a dashboard widget to a dashboard",
    description:
      "Assigns a dashboard widget to a dashboard. The widget is repositioned to the next free row on that dashboard; its size (colSpan/rowSpan) is preserved.",
    tags: WIDGET_TAGS,
    responses: {
      ...canonicalBaseResponses,
      ...widgetOrBoardNotFoundResponse,
      200: { description: "The widget was added to the dashboard" },
    },
  })
  .handle(async ({ app, input, scope, actor, key }, platformUrl) => {
    const projectId = scope.id;
    const widget = await app.assignDashboardWidgetToDashboard({
      id: input.widgetId,
      projectId,
      dashboardId: input.dashboardId,
      ...readerOfCaller({ actor, key }),
    });

    return widgetResource(widget, platformUrl);
  })

  .delete(
    "/api/v1/projects/:projectId/analytics/dashboard-widgets/:widgetId",
    "deleteApiV1ProjectsByProjectIdAnalyticsDashboardWidgetsByWidgetId",
  )
  .withAudit("dashboardWidgets.delete")
  .withSharedPath(PROJECT_ANALYTICS)
  .withParams(dashboardWidgetParamsSchema)
  .withCredential("project", { key: true })
  .withPermission("analytics:delete")
  .withConfirmation({
    resource: "dashboard widget",
    action: "delete",
    idParam: "widgetId",
    name: async ({ app, projectId, id, ownerUserId, apiKeyId }) =>
      nameUnlessMissing({
        read: app.getDeletableDashboardWidget({
          projectId,
          id,
          ...readerOfKey({ ownerUserId, apiKeyId }),
        }),
        missing: DashboardWidgetNotFoundError,
        nameOf: (widget) => widget.name,
      }),
  })
  .withOutput(z.void())
  .withDocs({
    summary: "Delete a dashboard widget",
    description:
      "Deletes one dashboard widget. Answers 204 with no body; deleting a widget that is not in this project is reported as not found.",
    tags: WIDGET_TAGS,
    responses: {
      ...canonicalBaseResponses,
      ...widgetNotFoundResponse,
      204: { description: "The widget was deleted", content: {} },
    },
  })
  .handle(async ({ app, input, scope, actor, key }) => {
    const projectId = scope.id;

    await app.deleteDashboardWidget({
      id: input.widgetId,
      projectId,
      ...readerOfCaller({ actor, key }),
    });
  })
  .build();
