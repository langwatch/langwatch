import { z } from "zod";

export const WORKFLOW_INVALID_RESULTS_DETAILS = "Unexpected response: invalid results";
const WORKFLOW_EXECUTION_FAILED_DETAILS = "Workflow execution failed";

const errorShapeSchema = z.object({
  name: z
    .string()
    .optional()
    .catch(void 0),
  code: z
    .string()
    .optional()
    .catch(void 0),
  message: z
    .string()
    .optional()
    .catch(void 0),
  httpStatus: z
    .number()
    .optional()
    .catch(void 0),
  status: z
    .number()
    .optional()
    .catch(void 0),
  cause: z.unknown().optional(),
});

type ErrorDescriptor = Readonly<{
  name: string;
  code: string;
  message: string;
  httpStatus: number | undefined;
}>;

type FailureCategoryRule = Readonly<{
  details: string;
  names?: ReadonlySet<string>;
  codes?: ReadonlySet<string>;
  statuses?: ReadonlySet<number>;
  messagePattern?: RegExp;
}>;

/**
 * Ordered safe category rules for thrown workflow-evaluator failures.
 * Matched errors map to fixed constant strings so no raw exception message,
 * internal service address, or server stack path ever reaches storage or UI.
 */
const THROWN_WORKFLOW_FAILURE_RULES: readonly FailureCategoryRule[] = [
  {
    details: "Workflow evaluation timed out",
    names: new Set(["NlpInvokeTimeoutError", "TimeoutError", "AbortError"]),
    codes: new Set([
      "ETIMEDOUT",
      "ESOCKETTIMEDOUT",
      "UND_ERR_CONNECT_TIMEOUT",
      "UND_ERR_HEADERS_TIMEOUT",
      "UND_ERR_BODY_TIMEOUT",
    ]),
    statuses: new Set([504]),
    messagePattern: /timed out|timeout|deadline exceeded|\betimedout\b/i,
  },
  {
    details: "Evaluator input is too large",
    names: new Set(["InvokePayloadTooLargeError", "WorkflowResultTooLargeError"]),
    codes: new Set([
      "workflow_result_too_large",
      "workflow_dataset_too_large_to_run",
      "evaluator_input_too_large",
    ]),
    statuses: new Set([413]),
    messagePattern:
      /input is too large|payload too large|entity too large|result is too large|maximum payload cap/i,
  },
  {
    details: "Workflow evaluator not found",
    names: new Set([
      "WorkflowNotFoundError",
      "WorkflowVersionNotFoundError",
      "WorkflowNotPublishedError",
      "WorkflowVersionRequiredError",
    ]),
    codes: new Set([
      "workflow_not_found",
      "workflow_version_not_found",
      "workflow_not_published",
      "workflow_version_required",
      "published_workflow_version_not_found",
      "evaluator_not_found",
    ]),
  },
  {
    details: "Workflow input is required for workflow evaluator",
    codes: new Set(["evaluator_missing_field"]),
    messagePattern: /^missing required input:/i,
  },
  {
    details: "Workflow evaluation authentication failed",
    names: new Set(["WorkflowModelProviderUnavailableError", "WorkflowCallerUnauthenticatedError"]),
    codes: new Set(["workflow_model_provider_unavailable", "unauthorized"]),
    statuses: new Set([401, 403]),
    messagePattern:
      /^missing required llm key:|model provider (is disabled|not configured)|unauthori[sz]ed|invalid api key|incorrect api key|authentication/i,
  },
  {
    details: "Workflow evaluation rate limit exceeded",
    statuses: new Set([429]),
    messagePattern: /rate limit|too many requests|\b429\b/i,
  },
  {
    details: "Workflow evaluator model does not exist",
    names: new Set(["LlmModelNotSetError"]),
    codes: new Set(["llm_model_not_set"]),
  },
  {
    details: "Workflow evaluation invalid request",
    names: new Set(["WorkflowDslValidationError", "WorkflowStudioEventInvalidError"]),
    codes: new Set(["workflow_dsl_invalid", "validation_error"]),
  },
  {
    details: "500 Internal Server Error",
    statuses: new Set([500]),
    messagePattern: /\b500\b|internal server error/i,
  },
  {
    details: "Workflow evaluator service unavailable",
    names: new Set(["WorkflowExecutionFailedError"]),
    codes: new Set([
      "workflow_execution_failed",
      "ECONNREFUSED",
      "ECONNRESET",
      "ENOTFOUND",
      "EHOSTUNREACH",
      "UND_ERR_SOCKET",
    ]),
    statuses: new Set([502, 503]),
    messagePattern:
      /\b50[23]\b|service unavailable|bad gateway|cannot be reached|connection refused|econnrefused|econnreset|socket hang up|fetch failed|composed without an nlp engine/i,
  },
];

const RESULT_ERROR_TYPE_DETAILS: ReadonlyMap<RegExp, string> = new Map([
  [/timeout/i, "Workflow evaluation timed out"],
  [/notfound/i, "Workflow evaluator model does not exist"],
  [/badrequest|unsupportedparams|invalidrequest/i, "Workflow evaluation invalid request"],
  [/ratelimit/i, "Workflow evaluation rate limit exceeded"],
  [/auth/i, "Workflow evaluation authentication failed"],
  [
    /judgeanswer/i,
    "The evaluator model answered without calling the function, so no verdict could be read",
  ],
  [/internalserver/i, "500 Internal Server Error"],
  [/serviceunavailable|apiconnection/i, "Workflow evaluator service unavailable"],
]);

function describeError(value: unknown): ErrorDescriptor | null {
  const parsed = errorShapeSchema.safeParse(value);
  if (!parsed.success) return null;

  return {
    name: parsed.data.name ?? "",
    code: parsed.data.code ?? "",
    message: value instanceof Error ? value.message : (parsed.data.message ?? ""),
    httpStatus: parsed.data.httpStatus ?? parsed.data.status,
  };
}

function matchesRule(descriptor: ErrorDescriptor, rule: FailureCategoryRule): boolean {
  if (rule.names?.has(descriptor.name)) return true;
  if (rule.codes?.has(descriptor.code)) return true;
  if (descriptor.httpStatus !== undefined && rule.statuses?.has(descriptor.httpStatus)) {
    return true;
  }
  if (rule.messagePattern?.test(descriptor.message)) return true;
  return false;
}

/**
 * Maps a caught workflow execution error to a fixed safe category message
 * with no exception text, host address, or stack trace.
 */
export function workflowFailureDetailsOf(error: unknown): string {
  const cause =
    typeof error === "object" && error !== null && "cause" in error ? error.cause : void 0;
  const descriptors = [describeError(cause), describeError(error)].filter(
    (entry): entry is ErrorDescriptor => entry !== null,
  );

  for (const rule of THROWN_WORKFLOW_FAILURE_RULES) {
    if (descriptors.some((descriptor) => matchesRule(descriptor, rule))) {
      return rule.details;
    }
  }

  return WORKFLOW_EXECUTION_FAILED_DETAILS;
}

/**
 * Picks the stored `details` for a non-success workflow response: keeps non-empty
 * workflow-reported `details`, otherwise maps a known `error_type` to a safe message.
 */
export function workflowErrorResultDetailsOf(result: Readonly<Record<string, unknown>>): string {
  if (typeof result.details === "string" && result.details.trim().length > 0) {
    return result.details;
  }

  if (typeof result.error_type === "string") {
    for (const [pattern, details] of RESULT_ERROR_TYPE_DETAILS) {
      if (pattern.test(result.error_type)) return details;
    }
  }

  return WORKFLOW_EXECUTION_FAILED_DETAILS;
}
