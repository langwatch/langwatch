/**
 * Every refusal this feature names, with the code a client renders copy
 * from. Each replaces a branch a door used to own — a hand-built `TRPCError`,
 * an `error.name` check, or a recognised `Error` — keeping that branch's status.
 */
import { HandledError, remediation, ValidationError } from "@langwatch/handled-error";

import type { DashboardDataFrom } from "./dashboard.ts";

type DashboardValidationErrorSource = Readonly<{
  message: string;
  flatten(): {
    formErrors: string[];
    fieldErrors: Record<string, string[] | undefined> | string;
  };
}>;

/** Where a board was looked for: a project, or the organization's area (ADR-002). */
export type DashboardNotFoundPlace =
  | Readonly<{ projectId: string }>
  | Readonly<{ organizationId: string }>;

/**
 * A dashboard the project does not have, or, named by its organization, one the organization's
 * area does not show the reader (ADR-002): either answers exactly as a board that never existed.
 */
export class DashboardNotFoundError extends HandledError {
  declare readonly code: "dashboard_not_found";

  constructor(place: DashboardNotFoundPlace) {
    super("dashboard_not_found", "Dashboard not found", {
      httpStatus: 404,
      meta: { ...place },
    });
    this.name = "DashboardNotFoundError";
  }
}

/**
 * A write to an Organization board from a project that does not own it. The reader can see the
 * board there, so not-found would be a lie; the owning project alone edits it.
 */
export class DashboardReadOnlyHereError extends HandledError {
  declare readonly code: "dashboard_read_only_here";

  constructor(projectId: string) {
    super("dashboard_read_only_here", "This dashboard is read-only in this project", {
      httpStatus: 403,
      meta: { projectId },
    });
    this.name = "DashboardReadOnlyHereError";
  }
}

/** A change of scope by anyone but the board's author; a project administrator is refused too. */
export class DashboardScopeAuthorOnlyError extends HandledError {
  declare readonly code: "dashboard_scope_author_only";

  constructor() {
    super("dashboard_scope_author_only", "Only the dashboard's author can change its scope", {
      httpStatus: 403,
    });
    this.name = "DashboardScopeAuthorOnlyError";
  }
}

/** What a project that combines others is refused with: as a Data from, and on a widget. */
const COMBINED_REFUSALS = {
  aggregate: "A dashboard can't show a project that combines other projects",
  "aggregate-widget": "A widget can't read a project that combines other projects",
} as const;

/**
 * A Data from the member may not pick, so nothing is written: data they can't read (ADR-003,
 * decision 5), or `aggregate`, a project they read that holds no data of its own;
 * `aggregate-widget`: one a widget names.
 */
export class DashboardDataFromRefusedError extends HandledError {
  declare readonly code: "dashboard_data_from_refused";

  constructor(kind: DashboardDataFrom["kind"] | keyof typeof COMBINED_REFUSALS) {
    const message =
      kind === "aggregate" || kind === "aggregate-widget"
        ? COMBINED_REFUSALS[kind]
        : "You can't read that data";
    super("dashboard_data_from_refused", message, {
      httpStatus: 403,
      fault: "customer",
      meta: { kind },
    });
    this.name = "DashboardDataFromRefusedError";
  }
}

/** A board outside LLM Ops, or in no product, made or set to Project: no project lists it. */
export class DashboardHomeNeedsOrgScopeError extends HandledError {
  declare readonly code: "dashboard_home_needs_org_scope";

  constructor(homeProduct: string | null) {
    super(
      "dashboard_home_needs_org_scope",
      "Only an LLM Ops dashboard can be shared with its project",
      { httpStatus: 422, fault: "customer", meta: { homeProduct } },
    );
    this.name = "DashboardHomeNeedsOrgScopeError";
  }
}

/**
 * A Dashboards-area procedure called while `release_dashboards` is off for the project, or, for
 * the organization's library, off in every project of the organization.
 */
export class DashboardsNotEnabledError extends HandledError {
  declare readonly code: "dashboards_not_enabled";

  constructor({ scope = "project" }: { scope?: "project" | "organization" } = {}) {
    super("dashboards_not_enabled", `Dashboards are not enabled for this ${scope}`, {
      httpStatus: 403,
    });
    this.name = "DashboardsNotEnabledError";
  }
}

/** `/api/v1/dashboards` while `release_dashboards` is off for the key's project: as if absent. */
export class DashboardsNotReleasedError extends HandledError {
  declare readonly code: "dashboards_not_released";

  constructor() {
    super("dashboards_not_released", "Not found", { httpStatus: 404, fault: "customer" });
    this.name = "DashboardsNotReleasedError";
  }
}

/** A graph the project does not have. */
export class GraphNotFoundError extends HandledError {
  declare readonly code: "graph_not_found";

  constructor(projectId: string) {
    super("graph_not_found", "Graph not found", { httpStatus: 404, meta: { projectId } });
    this.name = "GraphNotFoundError";
  }
}

/**
 * A reorder naming dashboards the project does not have. 404, not 400: what
 * the tRPC surface has always answered. REST answers 400 for the same
 * refusal — predates this contract; reconciling would change a published status.
 */
export class DashboardReorderUnknownIdsError extends HandledError {
  declare readonly code: "dashboard_reorder_unknown_ids";

  constructor(readonly missingIds: readonly string[]) {
    super("dashboard_reorder_unknown_ids", `Dashboards not found: ${missingIds.join(", ")}`, {
      httpStatus: 404,
      meta: { ids: [...missingIds] },
    });
    this.name = "DashboardReorderUnknownIdsError";
  }
}

/** A saved view the project — or the caller — does not have. */
export class SavedViewNotFoundError extends HandledError {
  declare readonly code: "saved_view_not_found";

  constructor() {
    super("saved_view_not_found", "Saved view not found", { httpStatus: 404 });
    this.name = "SavedViewNotFoundError";
  }
}

/** A reorder naming saved views that are not there. */
export class SavedViewReorderUnknownIdsError extends HandledError {
  declare readonly code: "saved_view_reorder_unknown_ids";

  constructor(readonly missingIds: readonly string[]) {
    super("saved_view_reorder_unknown_ids", `Saved views not found: ${missingIds.join(", ")}`, {
      httpStatus: 404,
      meta: { ids: [...missingIds] },
    });
    this.name = "SavedViewReorderUnknownIdsError";
  }
}

export class SavedWorkbenchChartNotFoundError extends HandledError {
  declare readonly code: "saved_workbench_chart_not_found";

  constructor() {
    super("saved_workbench_chart_not_found", "Saved chart not found.", {
      httpStatus: 404,
      fault: "customer",
      ...remediation("saved_workbench_chart_not_found"),
    });
    this.name = "SavedWorkbenchChartNotFoundError";
  }
}

export class SavedWorkbenchChartAlreadyExistsError extends HandledError {
  declare readonly code: "saved_workbench_chart_already_exists";

  constructor() {
    super("saved_workbench_chart_already_exists", "A saved chart with this id already exists.", {
      httpStatus: 409,
      fault: "customer",
      ...remediation("saved_workbench_chart_already_exists"),
    });
    this.name = "SavedWorkbenchChartAlreadyExistsError";
  }
}

export class SavedWorkbenchChartDashboardNotFoundError extends HandledError {
  declare readonly code: "saved_workbench_chart_dashboard_not_found";

  constructor() {
    super("saved_workbench_chart_dashboard_not_found", "Dashboard not found.", {
      httpStatus: 404,
      fault: "customer",
      ...remediation("saved_workbench_chart_dashboard_not_found"),
    });
    this.name = "SavedWorkbenchChartDashboardNotFoundError";
  }
}

/** One rule the visualization policy refused, as the workbench reports it. */
export type SavedWorkbenchChartSpecificationRefusal = Readonly<{
  rule: string;
  path: string;
  message: string;
}>;

export class SavedWorkbenchChartSpecificationRefusedError extends HandledError {
  declare readonly code: "saved_workbench_chart_specification_refused";

  constructor(errors: readonly SavedWorkbenchChartSpecificationRefusal[]) {
    super(
      "saved_workbench_chart_specification_refused",
      "The chart specification was refused by the visualization policy.",
      {
        httpStatus: 400,
        fault: "customer",
        meta: {
          errors: errors.map((error) => ({
            rule: error.rule,
            path: error.path,
            message: error.message,
          })),
        },
        ...remediation("saved_workbench_chart_specification_refused"),
      },
    );
    this.name = "SavedWorkbenchChartSpecificationRefusedError";
  }
}

/** A widget definition the service refuses to write; the stored one stays. */
export class DashboardWidgetDefinitionRefusedError extends HandledError {
  declare readonly code: "dashboard_widget_definition_refused";

  constructor(widgetId: string, options: { reasons?: readonly Error[] } = {}) {
    super("dashboard_widget_definition_refused", "This dashboard widget's definition is invalid.", {
      httpStatus: 422,
      fault: "customer",
      meta: { widgetId },
      ...options,
    });
    this.name = "DashboardWidgetDefinitionRefusedError";
  }
}

export class SavedWorkbenchChartDefinitionInvalidError extends HandledError {
  declare readonly code: "saved_workbench_chart_definition_invalid";

  constructor(
    readonly chartId: string,
    options: { reasons?: readonly Error[] } = {},
  ) {
    super(
      "saved_workbench_chart_definition_invalid",
      "This saved chart's definition could not be read.",
      {
        httpStatus: 500,
        fault: "platform",
        meta: { chartId },
        ...remediation("saved_workbench_chart_definition_invalid"),
        ...options,
      },
    );
    this.name = "SavedWorkbenchChartDefinitionInvalidError";
  }
}

/** Preserves the shared 422 validation envelope at the Dashboard boundary. */
export class SavedWorkbenchChartValidationError extends ValidationError {
  constructor(error: DashboardValidationErrorSource) {
    const flattened = error.flatten();
    const fieldErrors =
      typeof flattened.fieldErrors === "string"
        ? { form: [flattened.fieldErrors] }
        : flattened.fieldErrors;
    super(error.message, {
      meta: {
        fieldErrors,
        formErrors: flattened.formErrors,
      },
    });
    this.name = "SavedWorkbenchChartValidationError";
  }
}
