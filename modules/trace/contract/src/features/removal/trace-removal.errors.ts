import { HandledError, NotFoundError } from "@langwatch/handled-error";

/** A trace deleted forever (GDPR) has nothing left to restore. */
export class TraceDeletedError extends HandledError {
  declare readonly code: "trace_deleted";

  constructor(readonly traceIds: readonly string[]) {
    super("trace_deleted", "This trace was deleted forever and cannot be restored.", {
      httpStatus: 409,
      meta: { traceIds: [...traceIds] },
    });
    this.name = "TraceDeletedError";
  }
}

/** The caller holds `traces:delete` in no project of the organization (or none they named). */
export class TraceRemovalForbiddenError extends HandledError {
  declare readonly code: "forbidden";

  constructor() {
    super("forbidden", "Only project admins can remove traces.", {
      httpStatus: 403,
      fault: "customer",
    });
    this.name = "TraceRemovalForbiddenError";
  }
}

/** A person's erasure found no trace carrying their user ID, so nothing is filed. */
export class NoMatchingTracesError extends HandledError {
  declare readonly code: "no_matching_traces";

  constructor() {
    super("no_matching_traces", "No trace carries this user ID, so there is nothing to delete.", {
      httpStatus: 404,
    });
    this.name = "NoMatchingTracesError";
  }
}

/** No erasure request by this id touches a project where the caller holds `traces:delete`. */
export class TraceErasureRequestNotFoundError extends NotFoundError {
  declare readonly code: "not_found";

  constructor(requestId: string) {
    super("not_found", { resource: "Erasure request", id: requestId });
    this.name = "TraceErasureRequestNotFoundError";
  }
}
