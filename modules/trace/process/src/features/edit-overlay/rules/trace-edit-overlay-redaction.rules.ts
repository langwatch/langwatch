import { CONTENT_KEY_CATALOG } from "@langwatch/data-privacy-contract";
import {
  type Protections,
  TRACE_EDIT_SPAN_FIELDS,
  TRACE_EDIT_TRACE_FIELDS,
  type TraceEditOverlayPatch,
  type TraceEditSpanField,
  type TraceEditSpanPatch,
  type TraceEditTraceField,
  traceEditSpanPatchSchema,
  traceEditTracePatchSchema,
  traceAttributeKeyForMetadata,
} from "@langwatch/trace-contract";

import {
  createAttributeRedactor,
  hiddenCategoryAudience,
  redactedPlaceholder,
} from "../../../rules/trace-attribute-redaction.rules.ts";
import { createSpanAttributeRedactor } from "../../read/rules/trace-read-redaction.rules.ts";
import { hideToolTurns } from "../../read/rules/trace-tool-turn-redaction.rules.ts";

/**
 * Whether corrected `params` carry tool-call attributes (nested or dotted), which make the span a
 * tool call for this viewer even when the captured span had none.
 */
function correctionCarriesToolAttributes(params: unknown): boolean {
  if (typeof params !== "object" || params === null) return false;

  return CONTENT_KEY_CATALOG.tools.some((key) => {
    if (key in params) return true;
    let node: unknown = params;
    for (const segment of key.split(".")) {
      if (typeof node !== "object" || node === null) return false;
      node = (node as Record<string, unknown>)[segment];
    }

    return node !== undefined;
  });
}

/**
 * Which spans of the trace are tool calls, when the caller has the trace's spans. Without them a
 * hidden tools category treats every corrected span and the trace itself as a tool call.
 */
export type TraceToolCallFacts =
  | Readonly<{ kind: "unknown" }>
  | Readonly<{ kind: "known"; toolSpanIds: ReadonlySet<string>; rootIsToolCall: boolean }>;

/** How a hidden tools category narrows one span's or the trace's corrected content. */
type ToolTurnView = Readonly<{
  isToolCall: boolean;
  /** A corrected error may still quote the tool that failed under this span. */
  hidesError: boolean;
  hide: <T>(value: T) => T;
  hideParams: (params: TraceEditSpanPatch["params"]) => TraceEditSpanPatch["params"];
}>;

const TOOLS_VISIBLE: ToolTurnView = {
  isToolCall: false,
  hidesError: false,
  hide: (value) => value,
  hideParams: (params) => params,
};

/**
 * The content category each editable span field belongs to. `params` rides
 * under `input` because it carries the request payload; `name`, `type` and
 * `error` belong to no category, though an error's text can repeat a tool's.
 */
const SPAN_FIELD_CONTENT_CATEGORY: Record<TraceEditSpanField, "input" | "output" | null> = {
  name: null,
  type: null,
  error: null,
  input: "input",
  params: "input",
  output: "output",
};

/**
 * Whether this viewer is denied each content category on this trace. Keyed by
 * category so a span field can look its own category up directly.
 */
type IsDeniedByCategory = Record<"input" | "output", boolean>;

function deniedCategoriesFor({
  protections,
  isWindowRedacted,
}: {
  protections: Protections;
  isWindowRedacted?: boolean;
}): IsDeniedByCategory {
  return {
    input: protections.canSeeCapturedInput !== true || isWindowRedacted === true,
    output: protections.canSeeCapturedOutput !== true || isWindowRedacted === true,
  };
}

/**
 * One corrected field as this viewer may read it, or undefined when withheld. Restricted-attribute
 * rules apply to a corrected `params` exactly as to a captured one — a reviewer cannot widen an
 * attribute's audience by editing the span it sits on.
 */
function readableFieldValue({
  field,
  spanPatch,
  isDeniedByCategory,
  hiddenAttributes,
  tools,
}: {
  field: TraceEditSpanField;
  spanPatch: TraceEditSpanPatch;
  isDeniedByCategory: IsDeniedByCategory;
  hiddenAttributes: Protections["hiddenAttributes"];
  tools: ToolTurnView;
}): unknown {
  const value = spanPatch[field];
  if (value === undefined) {
    return void 0;
  }

  const category = SPAN_FIELD_CONTENT_CATEGORY[field];
  if (category !== null && (isDeniedByCategory[category] || tools.isToolCall)) {
    return void 0;
  }

  if (field === "error" && value !== null && tools.hidesError) {
    return void 0;
  }

  if (field === "params") {
    return tools.hideParams(
      createAttributeRedactor({ hidden: hiddenAttributes })(spanPatch.params),
    );
  }

  return category === null ? value : tools.hide(value);
}

/** The span edits this viewer may read, or null when none of them survive. */
function deriveRedactedSpanPatch({
  spanPatch,
  isDeniedByCategory,
  hiddenAttributes,
  tools,
}: {
  spanPatch: TraceEditSpanPatch;
  isDeniedByCategory: IsDeniedByCategory;
  hiddenAttributes: Protections["hiddenAttributes"];
  tools: ToolTurnView;
}): TraceEditSpanPatch | null {
  const draft: Record<string, unknown> = { spanId: spanPatch.spanId };
  let carriesEdit = false;
  let changed = false;

  for (const field of TRACE_EDIT_SPAN_FIELDS) {
    const value = readableFieldValue({
      field,
      spanPatch,
      isDeniedByCategory,
      hiddenAttributes,
      tools,
    });
    changed ||= !isSameValue(value, spanPatch[field]);
    if (value === undefined) {
      continue;
    }

    draft[field] = value;
    carriesEdit = true;
  }

  if (!carriesEdit) {
    return null;
  }

  if (!changed) return spanPatch;

  const next = traceEditSpanPatchSchema.parse(draft);
  Object.assign(next, draft);
  return next;
}

/**
 * The content category each trace-level field belongs to. Metadata rides under
 * `input` because it is what the caller sent with the request, and the restrict
 * rules that hide individual attributes apply to it as well.
 */
const TRACE_FIELD_CONTENT_CATEGORY: Record<TraceEditTraceField, "input" | "output"> = {
  input: "input",
  metadata: "input",
  output: "output",
};

/** The trace metadata a correction carries, keyed as the trace stores it. */
export type TraceMetadataEdits = NonNullable<
  NonNullable<TraceEditOverlayPatch["trace"]>["metadata"]
>;

/**
 * Corrected metadata under the viewer's restrict rules. The rules are written against the
 * attribute paths the trace was ingested with, so the map is put back into that spelling to be
 * matched and read out of it again, keeping one definition of which attributes are hidden.
 */
function deriveRedactedMetadataEdits({
  metadata,
  hiddenAttributes,
}: {
  metadata: TraceMetadataEdits | null;
  hiddenAttributes: Protections["hiddenAttributes"];
}): TraceMetadataEdits | null {
  if (metadata === null) {
    return metadata;
  }

  const byAttributeKey: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(metadata)) {
    byAttributeKey[traceAttributeKeyForMetadata(key)] = value;
  }

  const redacted = createAttributeRedactor({ hidden: hiddenAttributes })(byAttributeKey);
  if (redacted === byAttributeKey) {
    return metadata;
  }

  const next: TraceMetadataEdits = {};
  for (const key of Object.keys(metadata)) {
    next[key] = redacted[traceAttributeKeyForMetadata(key)];
  }

  return next;
}

/**
 * One corrected trace-level field as this viewer may read it, or undefined when
 * it is withheld (or was never edited).
 */
function readableTraceFieldValue({
  field,
  traceEdits,
  isDeniedByCategory,
  hiddenAttributes,
  tools,
}: {
  field: TraceEditTraceField;
  traceEdits: NonNullable<TraceEditOverlayPatch["trace"]>;
  isDeniedByCategory: IsDeniedByCategory;
  hiddenAttributes: Protections["hiddenAttributes"];
  tools: ToolTurnView;
}): unknown {
  const value = traceEdits[field];
  if (value === undefined) {
    return void 0;
  }

  if (isDeniedByCategory[TRACE_FIELD_CONTENT_CATEGORY[field]]) {
    return void 0;
  }
  if (field !== "metadata" && tools.isToolCall) {
    return void 0;
  }

  if (field === "metadata") {
    return deriveRedactedMetadataEdits({
      metadata: traceEdits.metadata ?? null,
      hiddenAttributes,
    });
  }

  return tools.hide(value);
}

/** A redacted field equals the captured one when nothing in it was hidden. */
function isSameValue(next: unknown, previous: unknown): boolean {
  return next === previous || JSON.stringify(next) === JSON.stringify(previous);
}

/**
 * The trace-level edits this viewer may read, or undefined when none survive.
 */
function redactTraceEdits({
  traceEdits,
  isDeniedByCategory,
  hiddenAttributes,
  tools,
}: {
  traceEdits: TraceEditOverlayPatch["trace"];
  isDeniedByCategory: IsDeniedByCategory;
  hiddenAttributes: Protections["hiddenAttributes"];
  tools: ToolTurnView;
}): { value: TraceEditOverlayPatch["trace"]; isChanged: boolean } {
  if (!traceEdits) {
    return { value: traceEdits, isChanged: false };
  }

  const draft: Record<string, unknown> = {};
  let carriesEdit = false;
  let isChanged = false;

  for (const field of TRACE_EDIT_TRACE_FIELDS) {
    const value = readableTraceFieldValue({
      field,
      traceEdits,
      isDeniedByCategory,
      hiddenAttributes,
      tools,
    });
    isChanged ||= !isSameValue(value, traceEdits[field]);
    if (value === undefined) {
      continue;
    }

    draft[field] = value;
    carriesEdit = true;
  }

  if (!isChanged) {
    return { value: traceEdits, isChanged: false };
  }

  if (!carriesEdit) return { value: void 0, isChanged: true };

  const value = traceEditTracePatchSchema.parse(draft);
  Object.assign(value, draft);
  return { value, isChanged: true };
}

/**
 * The correction as this viewer may read it: content edits drop out when the viewer may not read
 * that category or the trace is past the visibility window, and surviving corrected `params`
 * still go through restricted-attribute rules. Structural edits always stay.
 */
export function redactPatchForViewer({
  patch,
  protections,
  isWindowRedacted,
  toolCalls,
}: {
  patch: TraceEditOverlayPatch;
  protections: Protections;
  isWindowRedacted?: boolean;
  toolCalls?: TraceToolCallFacts;
}): TraceEditOverlayPatch {
  const isDeniedByCategory = deniedCategoriesFor({
    protections,
    isWindowRedacted,
  });
  const hiddenAttributes = isDeniedByCategory.input ? void 0 : protections.hiddenAttributes;
  const toolsFor = toolTurnViewFor({ protections, toolCalls });

  const traceEdits = redactTraceEdits({
    traceEdits: patch.trace,
    isDeniedByCategory,
    hiddenAttributes,
    tools: toolsFor({ isToolCall: toolCalls?.kind === "known" && toolCalls.rootIsToolCall }),
  });
  let isChanged = traceEdits.isChanged;

  const spans: TraceEditSpanPatch[] = [];
  for (const spanPatch of patch.spans) {
    const redacted = deriveRedactedSpanPatch({
      spanPatch,
      isDeniedByCategory,
      hiddenAttributes,
      tools: toolsFor({
        isToolCall:
          spanPatch.type === "tool" ||
          correctionCarriesToolAttributes(spanPatch.params) ||
          (toolCalls?.kind === "known" && toolCalls.toolSpanIds.has(spanPatch.spanId)),
      }),
    });
    if (redacted !== spanPatch) {
      isChanged = true;
    }

    if (redacted) {
      spans.push(redacted);
    }
  }

  if (!isChanged) {
    return patch;
  }

  const next: TraceEditOverlayPatch = {
    version: patch.version,
    spans,
    deletedSpanIds: patch.deletedSpanIds,
  };
  if (traceEdits.value) {
    next.trace = traceEdits.value;
  }

  return next;
}

/**
 * The tools view for one span or the trace: hidden whole when it is a tool call, or when the
 * caller could not say (fail-closed); otherwise its conversations' tool turns hidden.
 */
function toolTurnViewFor({
  protections,
  toolCalls,
}: {
  protections: Protections;
  toolCalls: TraceToolCallFacts | undefined;
}): (fact: { isToolCall: boolean }) => ToolTurnView {
  const audience = hiddenCategoryAudience({ protections, category: "tools" });
  if (!audience.hidden) return () => TOOLS_VISIBLE;
  const placeholder = redactedPlaceholder(audience.visibleTo);
  const hide = <T>(value: T): T => {
    const hidden = hideToolTurns(value, placeholder) as T;
    return isSameValue(hidden, value) ? value : hidden;
  };

  const spansKnown = toolCalls?.kind === "known";
  const traceMayHoldToolCall = !spansKnown || toolCalls.toolSpanIds.size > 0;

  return ({ isToolCall }) => {
    const hidesError = traceMayHoldToolCall || isToolCall;
    // A corrected tool call's params are withheld whole before they reach this redactor.
    const redact = createSpanAttributeRedactor({
      protections,
      isToolCall: false,
      mayRepeatToolError: hidesError,
    });

    return {
      isToolCall: !spansKnown || isToolCall,
      hidesError,
      hide,
      hideParams: (params) => {
        const hidden = redact(params);
        return isSameValue(hidden, params) ? params : hidden;
      },
    };
  };
}
