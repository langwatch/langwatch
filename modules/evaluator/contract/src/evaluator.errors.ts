import { HandledError, NotFoundError, remediation } from "@langwatch/handled-error";

export class EvaluatorNotFoundError extends NotFoundError {
  declare readonly code: "evaluator_not_found";
  constructor(id: string) {
    super("evaluator_not_found", { resource: "Evaluator", id: id });
    this.name = "EvaluatorNotFoundError";
  }
}

export class EvaluatorInvalidTypeError extends HandledError {
  declare readonly code: "evaluator_invalid_type";
  constructor(type: string, message = `Unsupported evaluator type: ${type}`) {
    super("evaluator_invalid_type", message, {
      httpStatus: 400,
      meta: { type },
      fault: "customer",
    });
    this.name = "EvaluatorInvalidTypeError";
  }
}

export class EvaluatorWorkflowAlreadyAssignedError extends HandledError {
  declare readonly code: "evaluator_workflow_already_assigned";
  constructor(workflowId: string) {
    super(
      "evaluator_workflow_already_assigned",
      "An evaluator is already assigned to this workflow.",
      {
        httpStatus: 409,
        meta: { workflowId },
        fault: "customer",
      },
    );
    this.name = "EvaluatorWorkflowAlreadyAssignedError";
  }
}

export class EvaluatorIsNotCopyError extends HandledError {
  declare readonly code: "evaluator_is_not_copy";
  constructor(evaluatorId: string) {
    super("evaluator_is_not_copy", "This evaluator is not a copy.", {
      httpStatus: 409,
      meta: { evaluatorId },
      fault: "customer",
    });
    this.name = "EvaluatorIsNotCopyError";
  }
}

export class EvaluatorSourceNotFoundError extends NotFoundError {
  declare readonly code: "evaluator_source_not_found";
  constructor(sourceEvaluatorId: string) {
    super("evaluator_source_not_found", { resource: "Source evaluator", id: sourceEvaluatorId });
    this.name = "EvaluatorSourceNotFoundError";
  }
}

export class EvaluatorCopySelectionError extends HandledError {
  declare readonly code: "evaluator_copy_selection_invalid";
  constructor(evaluatorId: string) {
    super("evaluator_copy_selection_invalid", "No valid evaluator copies were selected.", {
      httpStatus: 400,
      meta: { evaluatorId },
      fault: "customer",
    });
    this.name = "EvaluatorCopySelectionError";
  }
}

export class EvaluatorWorkflowNotFoundError extends HandledError {
  declare readonly code: "evaluator_workflow_not_found";

  constructor(idOrSlug: string, workflowId: string) {
    super("evaluator_workflow_not_found", `Workflow not found for evaluator: ${idOrSlug}`, {
      httpStatus: 404,
      meta: { idOrSlug, workflowId },
      fault: "customer",
    });
    this.name = "EvaluatorWorkflowNotFoundError";
  }
}

export class EvaluatorInvalidConfigError extends HandledError {
  declare readonly code: "evaluator_config_invalid";

  constructor(idOrSlug: string) {
    super("evaluator_config_invalid", `Code evaluator has an invalid config: ${idOrSlug}`, {
      httpStatus: 400,
      meta: { idOrSlug },
      fault: "customer",
    });
    this.name = "EvaluatorInvalidConfigError";
  }
}

/**
 * A workflow evaluator was asked to replicate before its workflow was ever
 * saved. The copy would be a structurally broken replica, so the refusal is
 * the caller's to act on: save a version first.
 */
export class EvaluatorWorkflowVersionRequiredError extends HandledError {
  declare readonly code: "evaluator_workflow_version_required";

  constructor(evaluatorId: string) {
    super("evaluator_workflow_version_required", "This evaluator's workflow has no saved version", {
      httpStatus: 400,
      fault: "customer",
      meta: { evaluatorId },
    });
    this.name = "EvaluatorWorkflowVersionRequiredError";
  }
}

/** A workflow evaluator was asked to run a published workflow version its workflow lacks. */
export class EvaluatorWorkflowNotPublishedError extends HandledError {
  declare readonly code: "evaluator_workflow_not_published";

  constructor(input: { evaluatorId: string; workflowId: string }) {
    super("evaluator_workflow_not_published", "This evaluator's workflow is not published", {
      httpStatus: 409,
      fault: "customer",
      meta: { evaluatorId: input.evaluatorId, workflowId: input.workflowId },
    });
    this.name = "EvaluatorWorkflowNotPublishedError";
  }
}

/** A workflow evaluator was asked to run a workflow version other than the one published now. */
export class EvaluatorWorkflowVersionNotPublishedError extends HandledError {
  declare readonly code: "evaluator_workflow_version_not_published";

  constructor(input: { evaluatorId: string; workflowVersionId: string }) {
    super(
      "evaluator_workflow_version_not_published",
      "This workflow version is not the one the workflow publishes",
      {
        httpStatus: 409,
        fault: "customer",
        meta: { evaluatorId: input.evaluatorId, workflowVersionId: input.workflowVersionId },
      },
    );
    this.name = "EvaluatorWorkflowVersionNotPublishedError";
  }
}

/** The evaluator moved to another workflow, or stopped being a workflow one, mid pin change. */
export class EvaluatorWorkflowChangedError extends HandledError {
  declare readonly code: "evaluator_workflow_changed";

  constructor(input: { evaluatorId: string; workflowId: string }) {
    super("evaluator_workflow_changed", "This evaluator now uses another workflow", {
      httpStatus: 409,
      fault: "customer",
      meta: { evaluatorId: input.evaluatorId, workflowId: input.workflowId },
    });
    this.name = "EvaluatorWorkflowChangedError";
  }
}

/**
 * A second evaluator attached to a workflow that already has one: 400,
 * not the 409 `EvaluatorWorkflowAlreadyAssignedError` uses — the status
 * `evaluators.create` has answered since shipping, and a client branches on it.
 */
export class EvaluatorWorkflowEvaluatorExistsError extends HandledError {
  declare readonly code: "evaluator_workflow_evaluator_exists";

  constructor(input: { workflowId: string; evaluatorName: string }) {
    super(
      "evaluator_workflow_evaluator_exists",
      `An evaluator already exists for this workflow: "${input.evaluatorName}"`,
      { httpStatus: 400, fault: "customer", meta: { workflowId: input.workflowId } },
    );
    this.name = "EvaluatorWorkflowEvaluatorExistsError";
  }
}

/**
 * An update tried to change what the evaluator IS. The type is fixed at
 * creation: changing it would make every result already stored under it mean
 * something else.
 */
export class EvaluatorTypeImmutableError extends HandledError {
  declare readonly code: "evaluator_type_immutable";

  constructor(currentType: string) {
    super(
      "evaluator_type_immutable",
      `evaluatorType cannot be changed after creation. Current type: "${currentType}"`,
      { httpStatus: 400, fault: "customer", meta: { currentType } },
    );
    this.name = "EvaluatorTypeImmutableError";
  }
}

/**
 * Replicating reads the source project, which the caller may not manage:
 * 401, not 403 — the status this refusal has answered since shipping.
 * `AgentSourcePermissionDeniedError` keeps the same one for the same reason.
 */
export class EvaluatorSourcePermissionDeniedError extends HandledError {
  declare readonly code: "evaluator_source_permission_denied";

  constructor(sourceProjectId: string) {
    super(
      "evaluator_source_permission_denied",
      "You do not have permission to manage evaluations in the source project",
      { httpStatus: 401, fault: "customer", meta: { sourceProjectId } },
    );
    this.name = "EvaluatorSourcePermissionDeniedError";
  }
}

/** A label or a version an evaluator read asked for that the evaluator does not have. */
function versionNotFoundMessage(input: {
  evaluatorId: string;
  label?: string;
  version?: number;
}): string {
  if (input.label)
    return `Evaluator "${input.evaluatorId}" has no version labelled "${input.label}".`;
  if (input.version === void 0) return `Evaluator "${input.evaluatorId}" has no version.`;
  return `Evaluator "${input.evaluatorId}" has no version ${input.version}.`;
}

export class EvaluatorVersionNotFoundError extends HandledError {
  declare readonly code: "evaluator_version_not_found";

  constructor({
    evaluatorId,
    label,
    version,
  }: {
    evaluatorId: string;
    label?: string;
    version?: number;
  }) {
    super("evaluator_version_not_found", versionNotFoundMessage({ evaluatorId, label, version }), {
      httpStatus: 404,
      fault: "customer",
      meta: { evaluatorId, ...(label ? { label } : {}), ...(version ? { version } : {}) },
    });
    this.name = "EvaluatorVersionNotFoundError";
  }
}

/** A label name the deploy rules refuse (prompt tag rules: lowercase, not a number, not latest). */
export class EvaluatorLabelInvalidError extends HandledError {
  declare readonly code: "evaluator_label_invalid";

  constructor({ label, reason }: { label: string; reason: string }) {
    super("evaluator_label_invalid", `Invalid label "${label}". ${reason}`, {
      httpStatus: 422,
      fault: "customer",
      meta: { label, reason },
    });
    this.name = "EvaluatorLabelInvalidError";
  }
}

/** A read named a label and a version at once, in the address or beside it. */
export class EvaluatorVersionSelectorConflictError extends HandledError {
  declare readonly code: "evaluator_version_selector_conflict";

  constructor() {
    super(
      "evaluator_version_selector_conflict",
      "Ask for one label, one version, or neither for the latest.",
      { httpStatus: 400, fault: "customer", meta: {} },
    );
    this.name = "EvaluatorVersionSelectorConflictError";
  }
}

/** What would stop the guardrails: an evaluator's version or label, or a workflow's publication. */
type StoppingChange =
  | {
      evaluatorId: string;
      label?: string;
      labels?: undefined;
      workflowId?: undefined;
      unpublishes?: undefined;
    }
  | {
      workflowId: string;
      /** The labels the guardrails run at, whose versions a new evaluator version leaves as is. */
      labels?: string[];
      unpublishes?: true;
      evaluatorId?: undefined;
      label?: undefined;
    };

function stoppingChangeWords(change: StoppingChange): [refused: string, runs: string, fix: string] {
  const { workflowId, unpublishes, label } = change;
  if (unpublishes) {
    return ["unpublished", "evaluators on this workflow", "Choose another evaluator for them"];
  }
  if (workflowId !== undefined) {
    const labels = (change.labels ?? []).map((name) => `"${name}"`).join(", ");
    const moves = labels ? `, then move ${labels} to the new evaluator version` : "";
    return [
      "published",
      "evaluators that follow this workflow",
      `Keep those evaluators on the workflow version they run${moves}`,
    ];
  }
  return label === undefined
    ? [
        "saved",
        "the latest version of this evaluator",
        "Point them at a label on the current version",
      ]
    : ["saved", `this evaluator at "${label}"`, "Point them at another label"];
}

/** A write after which gateway guardrails that run an evaluator now could not run it. */
export class EvaluatorGuardrailsStoppedError extends HandledError {
  declare readonly code: "evaluator_guardrails_stopped";

  constructor({ guardrails, ...change }: StoppingChange & { guardrails: string[] }) {
    const { evaluatorId, label, workflowId, unpublishes } = change;
    const names = guardrails.map((name) => `"${name}"`).join(", ");
    const [refused, runs, fix] = stoppingChangeWords(change);
    super(
      "evaluator_guardrails_stopped",
      `Not ${refused}: gateway guardrails run ${runs} and could not run after this change (${names}). ${fix}, or remove them, then try again.`,
      {
        httpStatus: 409,
        fault: "customer",
        meta: {
          guardrails,
          ...(evaluatorId === undefined ? {} : { evaluatorId }),
          ...(label === undefined ? {} : { label }),
          ...(workflowId === undefined ? {} : { workflowId }),
          ...(change.labels?.length ? { labels: change.labels } : {}),
          ...(unpublishes ? { unpublishes } : {}),
        },
      },
    );
    this.name = "EvaluatorGuardrailsStoppedError";
  }
}

/** Deleting an evaluator a deploy label points at needs `evaluators:deploy`. */
export class EvaluatorDeployedLabelProtectedError extends HandledError {
  declare readonly code: "evaluator_deployed_label_protected";

  constructor({ evaluatorId, labels }: { evaluatorId: string; labels: string[] }) {
    super(
      "evaluator_deployed_label_protected",
      `Evaluator "${evaluatorId}" is deployed as ${labels.join(", ")}; deleting it needs the evaluators:deploy permission.`,
      { httpStatus: 403, fault: "customer", meta: { evaluatorId, labels } },
    );
    this.name = "EvaluatorDeployedLabelProtectedError";
  }
}

/** A template id no shipped evaluator template carries. ADR-265. */
export class EvaluatorTemplateNotFoundError extends NotFoundError {
  declare readonly code: "evaluator_template_not_found";
  constructor(templateId: string) {
    super("evaluator_template_not_found", { resource: "EvaluatorTemplate", id: templateId });
    this.name = "EvaluatorTemplateNotFoundError";
  }
}

/** The evaluator cannot learn from the example: no judge, or an answer it cannot give. ADR-283. */
export class EvaluatorExamplesUnavailableError extends HandledError {
  declare readonly code: "evaluator_examples_unavailable";
  constructor(evaluatorId: string) {
    super("evaluator_examples_unavailable", "This evaluator cannot learn from this example.", {
      httpStatus: 409,
      meta: { evaluatorId },
      fault: "customer",
    });
    this.name = "EvaluatorExamplesUnavailableError";
  }
}

/** A save adds an example whose correction was deleted, or no longer corrects anything. ADR-283. */
export class EvaluatorExampleCorrectionGoneError extends HandledError {
  declare readonly code: "evaluator_example_correction_gone";
  constructor({ evaluatorId, annotationIds }: { evaluatorId: string; annotationIds: string[] }) {
    super("evaluator_example_correction_gone", "The correction behind an example was deleted.", {
      httpStatus: 409,
      meta: { evaluatorId, annotationIds },
      fault: "customer",
    });
    this.name = "EvaluatorExampleCorrectionGoneError";
  }
}

/** The judge already holds the most examples one carries. ADR-283. */
export class EvaluatorExamplesFullError extends HandledError {
  declare readonly code: "evaluator_examples_full";
  constructor({ evaluatorId, max }: { evaluatorId: string; max: number }) {
    super("evaluator_examples_full", `A judge holds at most ${max} examples.`, {
      httpStatus: 409,
      meta: { evaluatorId, max },
      fault: "customer",
    });
    this.name = "EvaluatorExamplesFullError";
  }
}

/** A proposal asked for in a project without the online evaluations editor. ADR-265. */
export class EvaluatorTemplatesNotEnabledError extends HandledError {
  declare readonly code: "evaluator_templates_not_enabled";
  constructor() {
    super(
      "evaluator_templates_not_enabled",
      "Proposing an evaluation is not available for this project.",
      {
        httpStatus: 403,
        fault: "customer",
        ...remediation("evaluator_templates_not_enabled"),
      },
    );
    this.name = "EvaluatorTemplatesNotEnabledError";
  }
}

/** A module caller asked for an evaluator id another evaluator already holds. ADR-266. */
export class EvaluatorIdTakenError extends HandledError {
  declare readonly code: "evaluator_id_taken";
  constructor(id: string) {
    super("evaluator_id_taken", "Another evaluator already holds this id.", {
      httpStatus: 409,
      meta: { id },
      fault: "customer",
    });
    this.name = "EvaluatorIdTakenError";
  }
}

/**
 * The `error_type` each LangWatch engine names a failed run with, set where the run failed. A
 * reader files a failure by these, never by the message a customer's own code wrote.
 */

/** The error types a code engine run records, one per way it can fail (ADR-242). */
export const CODE_ENGINE_ERROR_TYPES = {
  variableMissing: "CodeVariableMissing",
  syntax: "CodeSyntaxError",
  timeout: "CodeTimeout",
  raised: "CodeRaised",
  resultInvalid: "CodeResultInvalid",
  engineFailed: "CodeEngineFailed",
  /** The code never started: too many code runs were in progress, so the run can be sent again. */
  busy: "CodeRunnerBusy",
} as const;

/** A code evaluator's failed run outside the code engine. */
export const CODE_EVALUATOR_ERROR_TYPE = "CODE_EVALUATOR_ERROR";

/** A workflow evaluator's failed run. */
export const WORKFLOW_ERROR_TYPE = "WORKFLOW_ERROR";
