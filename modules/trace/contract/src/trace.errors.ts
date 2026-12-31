import { HandledError, NotFoundError, remediation } from "@langwatch/handled-error";

import type {
  TraceEditSpanField,
  TraceEditTraceField,
} from "./features/edit-overlay/trace-edit-overlay.contract.ts";
import type { AiActionErrorDetails } from "./features/query/trace-ai-query.ts";
import { FILTER_TOO_COMPLEX_MESSAGE } from "./features/query/trace-query-analysis.ts";

/** What an unknown filter field most likely meant, or that nothing fits. */
export type UnknownTraceFilterFieldHint = { kind: "hint"; text: string } | { kind: "none" };

/** The configured model provider did not produce a usable trace query. */
export class AiQueryProviderError extends HandledError {
  declare readonly code: "ai_query_provider_error";

  constructor(details: AiActionErrorDetails = {}) {
    super("ai_query_provider_error", "The model did not produce a usable trace query.", {
      httpStatus: 502,
      fault: "provider",
      meta: { ...details },
    });
    this.name = "AiQueryProviderError";
  }
}

/** What a by-id lookup tried before answering not found, so the caller sees what was searched. */
export type TraceLookupSearched = Readonly<{
  /** The id as looked up, after trimming and lower-casing a hex id. */
  normalisedId: string;
  /** The project slugs searched, the key's own first. */
  projectSlugs: readonly string[];
  /** The id kinds tried, e.g. trace_id, trace_id_prefix, span_id, scenario_run_id. */
  as: readonly string[];
}>;

/**
 * Retryable: no store can tell an id that was never sent from one still being ingested, and
 * a just-sent trace takes seconds to land.
 */
export class TraceNotFoundError extends NotFoundError {
  declare readonly code: "trace_not_found";

  constructor(
    readonly traceId: string,
    options: { reasons?: readonly Error[]; searched?: TraceLookupSearched } = {},
  ) {
    const { searched, ...rest } = options;
    super(
      "trace_not_found",
      { resource: "Trace", id: traceId },
      {
        meta: { traceId, ...(searched ? { searched } : {}) },
        retryable: true,
        ...remediation("trace_not_found"),
        ...rest,
      },
    );
    this.name = "TraceNotFoundError";
  }
}

/** A scenario run id passed as a trace id, where the run produced more than one trace. */
export class ScenarioRunHasManyTracesError extends HandledError {
  declare readonly code: "scenario_run_has_many_traces";

  constructor(
    readonly scenarioRunId: string,
    readonly candidateTraceIds: readonly string[],
  ) {
    super(
      "scenario_run_has_many_traces",
      `"${scenarioRunId}" is a scenario run with ${candidateTraceIds.length} traces; get one of them by its trace id.`,
      {
        httpStatus: 409,
        meta: { scenarioRunId, candidateTraceIds },
        ...remediation("scenario_run_has_many_traces"),
      },
    );
    this.name = "ScenarioRunHasManyTracesError";
  }
}

/** A trace ID prefix a caller sent matches more than one trace. */
export class TraceIdAmbiguousError extends HandledError {
  declare readonly code: "trace_id_ambiguous";

  constructor(
    readonly prefix: string,
    readonly candidateTraceIds: readonly string[],
  ) {
    super("trace_id_ambiguous", `Trace ID prefix "${prefix}" is ambiguous.`, {
      httpStatus: 409,
      meta: { candidateTraceIds },
    });
    this.name = "TraceIdAmbiguousError";
  }
}

export class FilterParseError extends HandledError {
  declare readonly code: "filter_parse_error";

  constructor(message: string, position?: number) {
    super("filter_parse_error", message, {
      httpStatus: 422,
      meta: {
        ...(position !== void 0 ? { position } : {}),
        expected: message,
      },
      ...remediation("filter_parse_error"),
    });
    this.name = "FilterParseError";
  }
}

/**
 * A filter past the node ceiling. `meta.maxNodes` has a named consumer: an
 * agent narrowing a filter needs the ceiling to know how far to cut, and the
 * client checks the same number before sending.
 */
export class FilterTooComplexError extends HandledError {
  declare readonly code: "filter_too_complex";

  constructor({ maxNodes }: { readonly maxNodes: number }) {
    super("filter_too_complex", FILTER_TOO_COMPLEX_MESSAGE, {
      httpStatus: 422,
      fault: "customer",
      meta: { maxNodes },
      ...remediation("filter_too_complex"),
    });
    this.name = "FilterTooComplexError";
  }
}

export class FilterFieldUnknownError extends HandledError {
  declare readonly code: "filter_field_unknown";

  /** `found` names the field or the free-text search the caller most likely meant. */
  constructor(
    field: string,
    knownFields: string[],
    found: UnknownTraceFilterFieldHint = { kind: "none" },
  ) {
    const hint = found.kind === "hint" ? found.text : null;
    super("filter_field_unknown", [`Unknown field: @${field}.`, hint].filter(Boolean).join(" "), {
      httpStatus: 422,
      meta: { field, knownFields, ...(hint ? { hint } : {}) },
      ...remediation("filter_field_unknown"),
    });
    this.name = "FilterFieldUnknownError";
  }
}

/** A filter value the trace view cannot answer exactly: refused, never guessed at. */
export class FilterValueRefusedError extends HandledError {
  declare readonly code: "filter_value_refused";

  constructor({ field, reason }: { readonly field: string; readonly reason: string }) {
    super("filter_value_refused", reason, {
      httpStatus: 422,
      fault: "customer",
      meta: { field },
    });
    this.name = "FilterValueRefusedError";
  }
}

export class SpanNotFoundError extends NotFoundError {
  declare readonly code: "span_not_found";

  constructor(spanId: string, options: { reasons?: readonly Error[] } = {}) {
    super(
      "span_not_found",
      { resource: "Span", id: spanId },
      {
        meta: { spanId },
        ...remediation("span_not_found"),
        ...options,
      },
    );
    this.name = "SpanNotFoundError";
  }
}

export class PageTooDeepError extends HandledError {
  declare readonly code: "page_too_deep";

  constructor(maxRows: number) {
    const base = remediation("page_too_deep");
    super(
      "page_too_deep",
      `Pages past the first ${maxRows} rows cannot be opened by number. Narrow the range, or page forward.`,
      {
        httpStatus: 422,
        meta: { maxRows },
        ...(base.tips ? { tips: base.tips } : {}),
        ...(base.docsUrl ? { docsUrl: base.docsUrl } : {}),
      },
    );
    this.name = "PageTooDeepError";
  }
}

/**
 * A trace recorded while the organization is over its plan: stored, not shown until the card is
 * updated or the members fit (specs/billing/over-plan-trace-withholding.feature).
 */
export class TraceWithheldOverPlanError extends HandledError {
  declare readonly code: "trace_withheld_over_plan";

  constructor(input: { traceId: string; members: number; maxMembers: number }) {
    super(
      "trace_withheld_over_plan",
      "This trace was recorded while the organization is over its plan. It is saved and will show once the plan is upgraded or the members fit it.",
      {
        httpStatus: 403,
        meta: { traceId: input.traceId, members: input.members, maxMembers: input.maxMembers },
        ...remediation("trace_withheld_over_plan"),
      },
    );
    this.name = "TraceWithheldOverPlanError";
  }
}

/**
 * A trace- or thread-id array above the plan's bound. Refused rather than
 * silently dropped, so a caller paging through a large export learns the
 * bound at the first oversized request.
 */
export class TraceIdsTooManyError extends HandledError {
  declare readonly code: "trace_ids_too_many";

  constructor(maxIds: number) {
    super(
      "trace_ids_too_many",
      `At most ${maxIds} trace or thread ids can be read at once under this plan. Split the request into smaller batches.`,
      {
        httpStatus: 422,
        fault: "customer",
        meta: { maxIds },
      },
    );
    this.name = "TraceIdsTooManyError";
  }
}

/** The registry keys a trace page may be refused above. */
export type TracePageSizeBound =
  | "tracesPageSizeMax"
  | "tracesDownloadPageSizeMax"
  | "tracesWithSpansPageSizeMax";

/**
 * A trace page above the plan's bound, named by its registry key. Refused
 * rather than clamped, so a caller learns its plan's page size instead of
 * silently receiving fewer rows than it asked for.
 */
export class TracePageSizeTooLargeError extends HandledError {
  declare readonly code: "trace_page_size_too_large";

  constructor({ maxPageSize, bound }: { maxPageSize: number; bound: TracePageSizeBound }) {
    super(
      "trace_page_size_too_large",
      `At most ${maxPageSize} traces can be read in one page under this plan. Ask for a smaller pageSize and page forward with scrollId.`,
      {
        httpStatus: 422,
        fault: "customer",
        meta: { maxPageSize, bound },
      },
    );
    this.name = "TracePageSizeTooLargeError";
  }
}

/**
 * This process refused the statement itself: concurrency slots all taken and the wait queue
 * full, so it never reached ClickHouse.
 */
export class ClickHouseOverloadedError extends HandledError {
  declare readonly code: "clickhouse_overloaded";

  constructor(options: { reasons?: readonly Error[] } = {}) {
    super("clickhouse_overloaded", "Too many queries in flight", {
      httpStatus: 503,
      // Shedding is the platform protecting itself, not a bad request.
      fault: "platform",
      ...remediation("clickhouse_overloaded"),
      reasons: options.reasons,
    });
    this.name = "ClickHouseOverloadedError";
  }
}
export class TraceIngestionUnavailableError extends HandledError {
  constructor() {
    super("service_unavailable", "Trace ingestion is not available on this deployment.", {
      httpStatus: 503,
      fault: "platform",
    });
    this.name = "TraceIngestionUnavailableError";
  }
}

/**
 * A caller who cannot read captured content asked for the values behind an
 * attribute key — the gen_ai conventions put prompts and completions in
 * exactly those namespaces. The key itself stays in the discovery payload.
 */
export class TraceAttributeValuesWithheldError extends HandledError {
  declare readonly code: "trace_attribute_values_withheld";

  constructor(field: string) {
    super(
      "trace_attribute_values_withheld",
      "Attribute values are not listed to a caller who cannot read the content behind them",
      {
        httpStatus: 403,
        fault: "customer",
        meta: { field },
        tips: [
          "Two rules reach this: the project hides captured input or output from you, or an attribute policy restricts this key to an audience you are not in",
          "Facet a named field instead, for example `model`, `status` or `evaluator`",
          "GET /api/v1/traces/facets with no field lists every facet this project has",
        ],
      },
    );
    this.name = "TraceAttributeValuesWithheldError";
  }
}

/**
 * A read that depends on an attribute rule while the project's rules could not be read. Refused for
 * now rather than by a rule, so the same read may be sent again.
 */
export class DataPrivacyRulesUnavailableError extends HandledError {
  declare readonly code: "data_privacy_rules_unavailable";

  constructor() {
    super(
      "data_privacy_rules_unavailable",
      "The project's data privacy rules could not be read, so this is not shown. Try again in a moment.",
      {
        httpStatus: 503,
        fault: "platform",
        retryable: true,
        ...remediation("data_privacy_rules_unavailable"),
      },
    );
    this.name = "DataPrivacyRulesUnavailableError";
  }
}

/** A correction field a refused save names; never a value, never an attribute key. */
export type TraceEditHiddenValueField = TraceEditSpanField | TraceEditTraceField;

/** Span params read as "Attributes" in the trace drawer; every other field by its own name. */
const fieldLabel = (field: TraceEditHiddenValueField) =>
  field === "params" ? "attributes" : field;

/** A saved placeholder, or a value sent over a hidden one, with no value known to keep. */
export class TraceEditHiddenValueUnclearError extends HandledError {
  declare readonly code: "trace_edit_hidden_value_unclear";

  constructor({ field }: { readonly field: TraceEditHiddenValueField }) {
    super(
      "trace_edit_hidden_value_unclear",
      `This change would replace a hidden value in the ${fieldLabel(field)}, so nothing was saved. Ask someone who can see every value on this span to make it.`,
      { httpStatus: 422, fault: "customer", meta: { field } },
    );
    this.name = "TraceEditHiddenValueUnclearError";
  }
}

/** A save that would remove a correction someone else changed after it was read. */
export class TraceEditChangedMeanwhileError extends HandledError {
  declare readonly code: "trace_edit_changed_meanwhile";

  constructor() {
    super(
      "trace_edit_changed_meanwhile",
      "Someone else changed this correction while you were saving, so nothing was saved. Your change is still here: press Save again.",
      { httpStatus: 409, fault: "customer" },
    );
    this.name = "TraceEditChangedMeanwhileError";
  }
}

/** The AI search operations on a process composed without a model seam. */
export class TraceAiQueryUnavailableError extends HandledError {
  constructor() {
    super("service_unavailable", "AI-assisted trace search is not available on this deployment.", {
      httpStatus: 503,
      fault: "platform",
    });
    this.name = "TraceAiQueryUnavailableError";
  }
}

/** A capability this deployment did not compose, refused by name at the call. */
export class TraceCapabilityUnavailableError extends HandledError {
  declare readonly code: "service_unavailable";

  constructor(role: string, capability: string) {
    super("service_unavailable", "This part of the product is not available on this deployment", {
      httpStatus: 503,
      fault: "platform",
      meta: { process: role, capability },
    });
    this.name = "TraceCapabilityUnavailableError";
  }
}

/** A tracked-event body that does not parse or does not match its event type's shape. */
export class TrackedEventInvalidError extends HandledError {
  declare readonly code: "tracked_event_invalid";

  constructor(message: string) {
    super("tracked_event_invalid", message, { httpStatus: 400 });
    this.name = "TrackedEventInvalidError";
  }
}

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

/** A platform label that is empty or too long, or a write naming too many. */
export class TraceLabelInvalidError extends HandledError {
  declare readonly code: "trace_label_invalid";

  constructor(fieldErrors: Readonly<Record<string, readonly string[]>>) {
    super(
      "trace_label_invalid",
      "A label is 1 to 200 characters, and one write adds or removes at most 50.",
      {
        httpStatus: 422,
        fault: "customer",
        meta: { fieldErrors },
        ...remediation("trace_label_invalid"),
      },
    );
    this.name = "TraceLabelInvalidError";
  }
}
