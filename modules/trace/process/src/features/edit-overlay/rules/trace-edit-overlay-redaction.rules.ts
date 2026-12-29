import {
  type Protections,
  type Trace,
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
import {
  createSpanAttributeRedactor,
  hideCustomMetadata,
  isToolCallSpan,
} from "../../read/rules/trace-read-redaction.rules.ts";
import { hideToolTurns, type TextPlace } from "../../read/rules/trace-tool-turn-redaction.rules.ts";
import {
  isRecord,
  MAX_DEPTH,
  parseSerialisedString,
} from "../../read/rules/trace-tool-turn-shapes.rules.ts";
import { withCostsHidden } from "./trace-edit-overlay-placeholder.rules.ts";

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
  /** A corrected error may still quote a tool's, whichever span it is on. */
  hidesError: boolean;
  /** `place` is `value` for a span's own input or output, `data` for text naming no span. */
  hide: <T>(value: T, place: TextPlace) => T;
  hideParams: (params: TraceEditSpanPatch["params"]) => TraceEditSpanPatch["params"];
  hideMetadata: (metadata: TraceMetadataEdits) => TraceMetadataEdits;
}>;

const TOOLS_VISIBLE: ToolTurnView = {
  isToolCall: false,
  hidesError: false,
  hide: (value) => value,
  hideParams: (params) => params,
  hideMetadata: (metadata) => metadata,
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
type IsDeniedByCategory = Record<"input" | "output" | "system", boolean>;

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
    system: hiddenCategoryAudience({ protections, category: "system" }).hidden,
  };
}

/**
 * Looks inside serialised text as the trace read parses it, each text once. Anything nested deeper
 * than that read goes counts as holding one.
 */
export function holdsSystemMessage({ node, depth }: { node: unknown; depth: number }): boolean {
  if (depth > MAX_DEPTH) return true;
  const holdsOne = (child: unknown) => holdsSystemMessage({ node: child, depth: depth + 1 });
  if (typeof node === "string") {
    const parsed = parseSerialisedString(node);
    return parsed !== undefined && holdsOne(parsed);
  }
  if (Array.isArray(node)) return node.some(holdsOne);
  if (!isRecord(node)) return false;
  if (node.role === "system" || node.role === "developer") return true;
  return Object.values(node).some(holdsOne);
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

  if (field === "input" || field === "output") {
    if (isDeniedByCategory.system && holdsSystemMessage({ node: value, depth: 0 })) return void 0;
    return tools.hide(value, "value");
  }

  return value;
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
 * Corrected metadata as the captured metadata reads: every rule goes by the attribute path the
 * trace was ingested with, so the map is put back into that spelling.
 * A value left alone stays the same reference, or a save would take it for one never shown.
 */
function deriveRedactedMetadataEdits({
  metadata,
  hiddenAttributes,
  tools,
}: {
  metadata: TraceMetadataEdits | null;
  hiddenAttributes: Protections["hiddenAttributes"];
  tools: ToolTurnView;
}): TraceMetadataEdits | null {
  if (metadata === null) {
    return metadata;
  }

  const byAttributeKey: TraceMetadataEdits = {};
  for (const [key, value] of Object.entries(metadata)) {
    byAttributeKey[traceAttributeKeyForMetadata(key)] = value;
  }

  const redacted = createAttributeRedactor({ hidden: hiddenAttributes })(
    tools.hideMetadata(byAttributeKey),
  );
  const next: TraceMetadataEdits = {};
  for (const [key, value] of Object.entries(metadata)) {
    const readable = redacted[traceAttributeKeyForMetadata(key)];
    next[key] = isSameValue(readable, value) ? value : readable;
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
      tools,
    });
  }

  const edit = traceEdits[field];
  if (!edit) return edit;
  if (isDeniedByCategory.system && holdsSystemMessage({ node: edit, depth: 0 })) return void 0;
  const text = tools.hide(edit.value, "data");

  return text === edit.value ? edit : { value: text };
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
 * that category or the trace is past the visibility window, surviving corrected `params` go through
 * restricted-attribute rules and show costs as placeholders without cost rights. Structure stays.
 */
export function redactPatchForViewer(input: PatchView): TraceEditOverlayPatch {
  const readable = redactContent(input);
  return input.protections.canSeeCosts === true ? readable : withCostsHidden(readable);
}

type PatchView = {
  patch: TraceEditOverlayPatch;
  protections: Protections;
  isWindowRedacted?: boolean;
  toolCalls?: TraceToolCallFacts;
};

function redactContent({
  patch,
  protections,
  isWindowRedacted,
  toolCalls,
}: PatchView): TraceEditOverlayPatch {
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
        // Corrected attributes can make a span a tool call even when the captured one was not.
        isToolCall:
          spanPatch.type === "tool" ||
          isToolCallSpan({ params: spanPatch.params }) ||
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
 * A redacted correction for a read that applies it: under a hidden tools category its custom
 * metadata names fold into the one entry captured metadata has, as a name can hold content too.
 * The correction read on its own keeps them, since a save matches a hidden value by its name.
 */
export function foldCustomMetadataNames({
  patch,
  protections,
}: {
  patch: TraceEditOverlayPatch;
  protections: Protections;
}): TraceEditOverlayPatch {
  const audience = hiddenCategoryAudience({ protections, category: "tools" });
  const metadata = patch.trace?.metadata;
  if (!audience.hidden || !metadata) return patch;
  const folded = hideCustomMetadata({
    metadata: metadata as Trace["metadata"],
    placeholder: redactedPlaceholder(audience.visibleTo),
  });

  return { ...patch, trace: { ...patch.trace, metadata: folded } };
}

/**
 * The tools view for one span or the trace: hidden whole when it is a tool call, or when the
 * caller could not say (fail-closed); otherwise only what is known safe in it is left.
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
  // A corrected tool call's params are withheld whole before they reach this redactor.
  const redactParams = createSpanAttributeRedactor({ protections, showsMessages: true });
  const view: Omit<ToolTurnView, "isToolCall"> = {
    hidesError: true,
    hide: <T>(value: T, place: TextPlace): T => {
      const hidden = hideToolTurns({ value, placeholder, place }) as T;
      return isSameValue(hidden, value) ? value : hidden;
    },
    hideParams: (params) => {
      const hidden = redactParams(params);
      return isSameValue(hidden, params) ? params : hidden;
    },
    hideMetadata: createSpanAttributeRedactor({ protections, showsMessages: false }),
  };

  return ({ isToolCall }) => ({ ...view, isToolCall: toolCalls?.kind !== "known" || isToolCall });
}
