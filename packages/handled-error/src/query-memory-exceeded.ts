import { HandledError } from "./handled-error.ts";
import { remediation } from "./remediation.ts";

/**
 * A datastore query aborted at its memory limit. Shared by every read that can raise it (an
 * analytics panel, a trace search), so each answers the same 422 and code; `hint` leads the tips
 * with the caller's own remedy, as `QueryTimeoutError` does.
 */
export class QueryMemoryExceededError extends HandledError {
  declare readonly code: "query_memory_exceeded";

  constructor(options: { reasons?: readonly Error[]; hint?: string } = {}) {
    const { reasons, hint } = options;
    const base = remediation("query_memory_exceeded");
    super("query_memory_exceeded", "Query exceeded its memory limit and was aborted", {
      httpStatus: 422,
      ...base,
      tips: [...(hint ? [hint] : []), ...(base.tips ?? [])],
      reasons,
    });
    this.name = "QueryMemoryExceededError";
  }
}
