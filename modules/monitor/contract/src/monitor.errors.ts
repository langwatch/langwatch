import { HandledError, remediation, ValidationError } from "@langwatch/handled-error";
import type { ZodError } from "zod";

import type { MonitorQueryIssue } from "./monitor-query.ts";

export class MonitorNotFoundError extends HandledError {
  declare readonly code: "monitor_not_found";

  constructor(readonly monitorId: string) {
    super("monitor_not_found", "Monitor not found.", {
      httpStatus: 404,
      fault: "customer",
      meta: { monitorId },
      ...remediation("monitor_not_found"),
    });
    this.name = "MonitorNotFoundError";
  }
}

/** The monitor was written since the caller read it, so a change made on that is refused. */
export class MonitorChangedError extends HandledError {
  declare readonly code: "monitor_changed";

  constructor(monitorId: string) {
    super("monitor_changed", "This online evaluation was changed since it was read.", {
      httpStatus: 409,
      fault: "customer",
      meta: { monitorId },
      ...remediation("monitor_changed"),
    });
    this.name = "MonitorChangedError";
  }
}

export class MonitorEvaluatorRequiredError extends HandledError {
  declare readonly code: "monitor_evaluator_required";

  constructor() {
    super(
      "monitor_evaluator_required",
      "An evaluator is required to create an online evaluation.",
      { httpStatus: 400, fault: "customer", ...remediation("monitor_evaluator_required") },
    );
    this.name = "MonitorEvaluatorRequiredError";
  }
}

/** A workflow or code evaluator input the monitor leaves unmapped, which would read empty. */
export class MonitorEvaluatorInputsUnmappedError extends HandledError {
  declare readonly code: "monitor_evaluator_inputs_unmapped";

  constructor(readonly fields: readonly string[]) {
    super(
      "monitor_evaluator_inputs_unmapped",
      `This evaluator reads ${fields.join(", ")}, which the online evaluation does not map, so it would run on empty values. Map each input, then save.`,
      {
        meta: { fields: [...fields] },
        httpStatus: 422,
        fault: "customer",
        ...remediation("monitor_evaluator_inputs_unmapped"),
      },
    );
    this.name = "MonitorEvaluatorInputsUnmappedError";
  }
}

/**
 * The evaluator's own settings win at run time, so `parameters` that disagree
 * with them would save cleanly and never run. Refused instead.
 */
export class MonitorParametersUnusedError extends HandledError {
  declare readonly code: "monitor_parameters_unused";

  constructor(readonly evaluatorId: string) {
    super(
      "monitor_parameters_unused",
      "This monitor runs with its evaluator's settings, so these parameters would never be used. " +
        "Change the evaluator's settings instead, or send parameters as an empty object.",
      {
        meta: { field: "parameters", evaluatorId },
        httpStatus: 422,
        fault: "customer",
        ...remediation("monitor_parameters_unused"),
      },
    );
    this.name = "MonitorParametersUnusedError";
  }
}

/** The monitor names a check this platform runs no evaluator for. */
export class MonitorCheckTypeUnknownError extends HandledError {
  declare readonly code: "monitor_check_type_unknown";

  constructor(readonly checkType: string) {
    super("monitor_check_type_unknown", "Invalid checkType.", {
      httpStatus: 400,
      fault: "customer",
      meta: { checkType },
      ...remediation("monitor_check_type_unknown"),
    });
    this.name = "MonitorCheckTypeUnknownError";
  }
}

/** The settings do not match the schema the named evaluator declares. */
export class MonitorCheckSettingsInvalidError extends HandledError {
  declare readonly code: "monitor_check_settings_invalid";

  constructor(checkType: string, cause: ZodError) {
    super("monitor_check_settings_invalid", "Invalid settings for this evaluator.", {
      httpStatus: 400,
      fault: "customer",
      meta: { checkType, fields: cause.issues.map((issue) => issue.path.join(".")) },
      ...remediation("monitor_check_settings_invalid"),
    });
    this.name = "MonitorCheckSettingsInvalidError";
  }
}

/** The caller may manage evaluations here, but not in the project copied from. */
export class MonitorSourceProjectForbiddenError extends HandledError {
  declare readonly code: "monitor_source_project_forbidden";

  constructor(readonly sourceProjectId: string) {
    super(
      "monitor_source_project_forbidden",
      "You do not have permission to manage evaluations in the source project.",
      {
        httpStatus: 403,
        fault: "customer",
        meta: { sourceProjectId },
        ...remediation("monitor_source_project_forbidden"),
      },
    );
    this.name = "MonitorSourceProjectForbiddenError";
  }
}

/** A capability this deployment did not compose, refused by name. */
export class MonitorCapabilityUnavailableError extends HandledError {
  declare readonly code: "service_unavailable";

  constructor(capability: string) {
    super("service_unavailable", `This deployment has no ${capability}.`, {
      httpStatus: 503,
      fault: "platform",
    });
    this.name = "MonitorCapabilityUnavailableError";
  }
}

/**
 * A query, level, end rule, schedule or cap that cannot be saved, each reason on its field in
 * `meta.issues`. A 422 `validation_error`, as a body the schema refused would be. ADR-235.
 */
export class MonitorQueryInvalidError extends ValidationError {
  constructor(readonly issues: readonly MonitorQueryIssue[]) {
    super(issues[0]?.message ?? "This online evaluation query cannot be saved.", {
      fault: "customer",
      meta: {
        issues,
        fieldErrors: Object.fromEntries(
          [...new Set(issues.map((issue) => issue.field))].map((field) => [
            field,
            issues.filter((issue) => issue.field === field).map((issue) => issue.message),
          ]),
        ),
        // What a page without these fields on screen shows, such as the list's status switch.
        formErrors: issues.slice(0, 1).map((issue) => issue.message),
      },
      ...remediation("validation_error"),
    });
    this.name = "MonitorQueryInvalidError";
  }
}

/** A ticked template names a span and the request named none. ADR-265. */
export class MonitorTemplateNeedsSpanError extends HandledError {
  declare readonly code: "monitor_template_needs_span";

  constructor(templateId: string) {
    super(
      "monitor_template_needs_span",
      "This template reads a span. Name the span, or open the template in the editor.",
      { httpStatus: 422, meta: { templateId }, fault: "customer" },
    );
    this.name = "MonitorTemplateNeedsSpanError";
  }
}

/** Templates turn on only where the project has the online evaluation editor. ADR-265. */
export class MonitorTemplatesNotEnabledError extends HandledError {
  declare readonly code: "monitor_templates_not_enabled";

  constructor() {
    super(
      "monitor_templates_not_enabled",
      "Online evaluation templates are not available for this project.",
      { httpStatus: 403, fault: "customer" },
    );
    this.name = "MonitorTemplatesNotEnabledError";
  }
}
