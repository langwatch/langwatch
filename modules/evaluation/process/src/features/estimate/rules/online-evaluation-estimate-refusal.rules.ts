/** Which LangWatchQL failures the estimate answers as issues on the query, and how. */
import type { OnlineEvaluationEstimate } from "@langwatch/evaluation-contract";
import { HandledError } from "@langwatch/handled-error";

type Issue = Extract<OnlineEvaluationEstimate, { valid: false }>["issues"][number];

/**
 * A refusal the statement or the caller's limit caused, not the platform: a LangWatchQL code or
 * a query limit (scan, memory) below 500.
 */
export function isStatementRefusal(error: unknown): error is HandledError {
  return (
    HandledError.isHandled(error) &&
    (error.code.startsWith("lwql_") || error.code.startsWith("query_")) &&
    error.httpStatus < 500
  );
}

export function isRateLimited(error: unknown): boolean {
  return HandledError.isHandled(error) && error.code === "lwql_rate_limited";
}

/** A LangWatchQL refusal as issues on the query: each violation, or the refusal itself. */
export function refusalIssuesOf(error: HandledError): Issue[] {
  const { violations } = error.meta;
  if (!Array.isArray(violations) || violations.length === 0) {
    return [{ field: "query", code: error.code, message: error.message }];
  }
  return violations.flatMap((violation: unknown) => {
    const { code: violationCode, message } = (violation ?? {}) as {
      code?: unknown;
      message?: unknown;
    };
    return typeof violationCode === "string" && typeof message === "string"
      ? [{ field: "query", code: violationCode, message }]
      : [];
  });
}
