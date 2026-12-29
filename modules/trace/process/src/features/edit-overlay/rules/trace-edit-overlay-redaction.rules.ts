import {
  type Protections,
  type Trace,
  TRACE_EDIT_SPAN_FIELDS,
  TRACE_EDIT_TRACE_FIELDS,
  TraceEditHiddenValueUnclearError,
  type TraceEditOverlayPatch,
  type TraceEditSpanField,
  type TraceEditSpanPatch,
  type TraceEditTraceField,
  spanInputOutputSchema,
  traceEditSpanPatchSchema,
  traceEditTracePatchSchema,
  traceAttributeKeyForMetadata,
} from "@langwatch/trace-contract";

import {
  createAttributeRedactor,
  findContentUnderKeys,
  hiddenCategoryAudience,
  redactedPlaceholder,
} from "../../../rules/trace-attribute-redaction.rules.ts";
import { traceReadMapperPorts } from "../../../rules/trace-read-mapper-ports.rules.ts";
import { withoutSystemTurns } from "../../../rules/trace-read-mappers.rules.ts";
import {
  createSpanAttributeRedactor,
  extractRedactionsForObject,
  hideCustomMetadata,
  isToolCallSpan,
  redactCopies,
} from "../../read/rules/trace-read-redaction.rules.ts";
import { hideToolTurns, type TextPlace } from "../../read/rules/trace-tool-turn-redaction.rules.ts";
import {
  isRecord,
  MAX_DEPTH,
  parseSerialisedString,
} from "../../read/rules/trace-tool-turn-shapes.rules.ts";
import { isPlaceholder, withCostsHidden } from "./trace-edit-overlay-placeholder.rules.ts";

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
  /** Corrected params as captured ones read: every attribute rule and hidden content category. */
  hideParams: (params: TraceEditSpanPatch["params"]) => TraceEditSpanPatch["params"];
  hideMetadata: (metadata: TraceMetadataEdits) => TraceMetadataEdits;
}>;

const TOOLS_VISIBLE: Omit<ToolTurnView, "hideParams" | "hideMetadata"> = {
  isToolCall: false,
  hidesError: false,
  hide: (value) => value,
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

/** A placeholder in place of each system message still in a value, or part too deep to check. */
function withSystemMessagesReplaced({
  node,
  placeholder,
  depth,
}: {
  node: unknown;
  placeholder: string;
  depth: number;
}): unknown {
  if (!holdsSystemMessage({ node, depth })) return node;
  if (depth > MAX_DEPTH) return placeholder;
  const replaced = (child: unknown) =>
    withSystemMessagesReplaced({ node: child, placeholder, depth: depth + 1 });
  if (Array.isArray(node)) return node.map(replaced);
  if (!isRecord(node) || node.role === "system" || node.role === "developer") return placeholder;
  return Object.fromEntries(Object.entries(node).map(([key, child]) => [key, replaced(child)]));
}

/**
 * Corrected attributes without the system messages hidden from this viewer, as captured ones read;
 * one in a shape that read leaves alone is a placeholder. Untouched attributes stay the same
 * reference, or a save would take them for ones never shown.
 */
function systemMessageHiderFor(
  protections: Protections,
): <T extends Record<string, unknown> | null | undefined>(attributes: T) => T {
  const audience = hiddenCategoryAudience({ protections, category: "system" });
  if (!audience.hidden) return (attributes) => attributes;
  const placeholder = redactedPlaceholder(audience.visibleTo);
  const { contentPrivacy } = traceReadMapperPorts;

  return <T extends Record<string, unknown> | null | undefined>(attributes: T): T => {
    if (!attributes || !holdsSystemMessage({ node: attributes, depth: 0 })) return attributes;
    const shown = Object.entries(attributes).map(([key, value]) => {
      const node = withoutSystemTurns({ node: value, contentPrivacy });
      return [key, withSystemMessagesReplaced({ node, placeholder, depth: 1 })];
    });
    return Object.fromEntries(shown) as T;
  };
}

/** Takes the copies of hidden input or output text out of what a viewer still reads. */
type CopyScrub = <T>(value: T) => T;

const CONTENT_SIDES = ["input", "output"] as const;

/** The text of a correction's inputs and outputs, attributes included, this viewer may not read. */
function hiddenCorrectedText({
  patch,
  isDeniedByCategory,
}: {
  patch: Pick<TraceEditOverlayPatch, "trace" | "spans">;
  isDeniedByCategory: IsDeniedByCategory;
}): string[] {
  const denied = CONTENT_SIDES.filter((side) => isDeniedByCategory[side]);
  const corrected = denied.flatMap((side) => [
    patch.trace?.[side]?.value,
    ...patch.spans.flatMap((span) => [
      span[side]?.value,
      ...findContentUnderKeys({ attributes: span.params ?? {}, category: side }),
    ]),
  ]);

  return extractRedactionsForObject(corrected);
}

/**
 * Looks for the hidden input and output as captured (`capturedText`) and as corrected: a copy of
 * either under another attribute, or quoted in an error, is redacted as it is on a captured span.
 */
function copyScrubFor({
  patch,
  capturedText,
  isDeniedByCategory,
}: {
  patch: TraceEditOverlayPatch;
  capturedText: ReadonlySet<string> | undefined;
  isDeniedByCategory: IsDeniedByCategory;
}): CopyScrub {
  const isDenied = CONTENT_SIDES.some((side) => isDeniedByCategory[side]);
  const texts = [
    ...(isDenied ? (capturedText ?? []) : []),
    ...hiddenCorrectedText({ patch, isDeniedByCategory }),
  ];
  // A whole placeholder an earlier read or save left is no text to look for; masked text is.
  const redactions = new Set(texts.filter((text) => !isPlaceholder(text)));

  return (value) => redactCopies({ value, redactions });
}

/** A corrected input or output without its copies; one a scrub leaves malformed is hidden whole. */
function scrubSpanIo({
  io,
  scrub,
}: {
  io: TraceEditSpanPatch["input"];
  scrub: CopyScrub;
}): TraceEditSpanPatch["input"] {
  if (!io) return io;
  const value = scrub(io.value);
  if (value === io.value) return io;
  const scrubbed = spanInputOutputSchema.safeParse({ ...io, value });

  return scrubbed.success ? scrubbed.data : { type: "text", value: "[REDACTED]" };
}

/**
 * One corrected field as this viewer may read it, or undefined when withheld. Attribute and content
 * category rules apply to a corrected `params` exactly as to a captured one, so a reviewer cannot
 * widen an attribute's audience by editing the span it sits on.
 */
function readableFieldValue({
  field,
  spanPatch,
  isDeniedByCategory,
  hiddenAttributes,
  tools,
  scrub,
}: {
  field: TraceEditSpanField;
  spanPatch: TraceEditSpanPatch;
  isDeniedByCategory: IsDeniedByCategory;
  hiddenAttributes: Protections["hiddenAttributes"];
  tools: ToolTurnView;
  scrub: CopyScrub;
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
    // Copies first, as on a captured span: a placeholder may share a word with hidden content.
    return tools.hideParams(
      createAttributeRedactor({ hidden: hiddenAttributes })(scrub(spanPatch.params)),
    );
  }
  if (field === "input" || field === "output") {
    if (isDeniedByCategory.system && holdsSystemMessage({ node: value, depth: 0 })) return void 0;
    return tools.hide(scrubSpanIo({ io: spanPatch[field], scrub }), "value");
  }

  return field === "error" ? scrub(value) : value;
}

/** The span edits this viewer may read, or null when none of them survive. */
function deriveRedactedSpanPatch({
  spanPatch,
  isDeniedByCategory,
  hiddenAttributes,
  tools,
  scrub,
}: {
  spanPatch: TraceEditSpanPatch;
  isDeniedByCategory: IsDeniedByCategory;
  hiddenAttributes: Protections["hiddenAttributes"];
  tools: ToolTurnView;
  scrub: CopyScrub;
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
      scrub,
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
  scrub,
}: {
  field: TraceEditTraceField;
  traceEdits: NonNullable<TraceEditOverlayPatch["trace"]>;
  isDeniedByCategory: IsDeniedByCategory;
  hiddenAttributes: Protections["hiddenAttributes"];
  tools: ToolTurnView;
  scrub: CopyScrub;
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
  const text = tools.hide(scrub(edit.value), "data");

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
  scrub,
}: {
  traceEdits: TraceEditOverlayPatch["trace"];
  isDeniedByCategory: IsDeniedByCategory;
  hiddenAttributes: Protections["hiddenAttributes"];
  tools: ToolTurnView;
  scrub: CopyScrub;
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
      scrub,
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
 * that category or the trace is past the visibility window; what survives loses its copies of
 * hidden text and goes through the attribute and cost rules. Structure stays.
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
  /** The trace's captured text hidden from this viewer; left out, only corrected text is known. */
  capturedText?: ReadonlySet<string>;
};

/** How one viewer reads a trace's correction, whichever correction it is asked of. */
export type TraceEditView = Omit<PatchView, "patch">;

/**
 * Refuses a correction that would show its saver what the stored one hides from them: a copy whose
 * hidden input or output was changed or taken off, or a field hidden only by the span's old type.
 */
export function refuseShowingHiddenText(change: StoredChange): void {
  const field = findFieldShowingHiddenText(change);
  if (field) throw new TraceEditHiddenValueUnclearError({ field });
}

/**
 * The correction to store so that it shows its saver no hidden text. A deleted span has no editor
 * to undo a change in: it keeps its stored type or attributes, whichever change would show some,
 * and only what is left can refuse. Spec: trace-deleted-span-corrections.feature
 */
export function withHiddenTextKept(change: StoredChange): TraceEditOverlayPatch {
  const { next, stored } = change;
  if (!stored || !findFieldShowingHiddenText(change)) return next;

  const deleted = new Set(next.deletedSpanIds);
  const storedSpans = indexBySpanId(stored);
  const retyped = new Set(findWithheldFieldsShown({ ...change, stored }).map((it) => it.spanId));
  const spans = next.spans.map((span) => {
    const storedSpan = deleted.has(span.spanId) ? storedSpans.get(span.spanId) : void 0;
    if (!storedSpan) return span;
    const type = retyped.has(span.spanId) ? storedSpan.type : span.type;
    const params = showsTextLeftOut({ span, storedSpan, next, view: change.view })
      ? storedSpan.params
      : span.params;
    return { ...span, ...(type && { type }), ...(params && { params }) };
  });
  const kept = { ...next, spans };
  refuseShowingHiddenText({ ...change, next: kept });

  return kept;
}

type StoredChange = {
  next: TraceEditOverlayPatch;
  stored: TraceEditOverlayPatch | null | undefined;
  view: TraceEditView;
};

function indexBySpanId(patch: TraceEditOverlayPatch): Map<string, TraceEditSpanPatch> {
  return new Map(patch.spans.map((span) => [span.spanId, span]));
}

/**
 * The stored span fields withheld whole from the saver that `next` holds unchanged and would show
 * them, as a tool call's output is once the correction no longer makes its span a tool call.
 */
function findWithheldFieldsShown({
  next,
  stored,
  view,
}: StoredChange & { stored: TraceEditOverlayPatch }): {
  spanId: string;
  field: TraceEditSpanField;
}[] {
  const readable = redactPatchForViewer({ ...view, patch: stored });
  if (readable === stored) return [];

  const before = indexBySpanId(readable);
  const after = indexBySpanId(redactPatchForViewer({ ...view, patch: next }));
  const saved = indexBySpanId(next);
  return stored.spans.flatMap((span) => {
    const { spanId } = span;
    return TRACE_EDIT_SPAN_FIELDS.filter(
      (field) =>
        before.get(spanId)?.[field] === undefined &&
        after.get(spanId)?.[field] !== undefined &&
        isSameValue(saved.get(spanId)?.[field], span[field]),
    ).map((field) => ({ spanId, field }));
  });
}

/** Whether hidden text stored on this span, which the save leaves out of it, shows in `next`. */
function showsTextLeftOut({
  span,
  storedSpan,
  next,
  view,
}: {
  span: TraceEditSpanPatch;
  storedSpan: TraceEditSpanPatch;
  next: TraceEditOverlayPatch;
  view: TraceEditView;
}): boolean {
  const isDeniedByCategory = deniedCategoriesFor(view);
  const hiddenIn = (patch: TraceEditSpanPatch) =>
    hiddenCorrectedText({ patch: { spans: [patch] }, isDeniedByCategory });
  const saved = new Set(hiddenIn(span));
  const leftOut = hiddenIn(storedSpan).filter((text) => !saved.has(text));

  return findFieldShowingText({ next, view, texts: leftOut }) !== undefined;
}

function findFieldShowingHiddenText({
  next,
  stored,
  view,
}: StoredChange): TraceEditSpanField | TraceEditTraceField | undefined {
  if (!stored) return void 0;
  const [shown] = findWithheldFieldsShown({ next, stored, view });
  if (shown) return shown.field;
  const isDeniedByCategory = deniedCategoriesFor(view);

  return findFieldShowingText({
    next,
    view,
    texts: hiddenCorrectedText({ patch: stored, isDeniedByCategory }),
  });
}

/** The first field of `next` that would show the saver one of `texts`. */
function findFieldShowingText({
  next,
  view,
  texts,
}: {
  next: TraceEditOverlayPatch;
  view: TraceEditView;
  texts: readonly string[];
}): TraceEditSpanField | TraceEditTraceField | undefined {
  if (texts.length === 0) return void 0;

  const capturedText = new Set([...(view.capturedText ?? []), ...texts]);
  return findChangedField({
    from: redactPatchForViewer({ ...view, patch: next }),
    to: redactPatchForViewer({ ...view, patch: next, capturedText }),
  });
}

/** The first field two views of one correction differ in; a copy scrub never drops a span. */
function findChangedField({
  from,
  to,
}: {
  from: TraceEditOverlayPatch;
  to: TraceEditOverlayPatch;
}): TraceEditSpanField | TraceEditTraceField | undefined {
  return (
    TRACE_EDIT_SPAN_FIELDS.find((field) =>
      from.spans.some((span, index) => !isSameValue(to.spans[index]?.[field], span[field])),
    ) ??
    TRACE_EDIT_TRACE_FIELDS.find((field) => !isSameValue(to.trace?.[field], from.trace?.[field]))
  );
}

function redactContent({
  patch,
  protections,
  isWindowRedacted,
  toolCalls,
  capturedText,
}: PatchView): TraceEditOverlayPatch {
  const isDeniedByCategory = deniedCategoriesFor({
    protections,
    isWindowRedacted,
  });
  const hiddenAttributes = isDeniedByCategory.input ? void 0 : protections.hiddenAttributes;
  const toolsFor = toolTurnViewFor({ protections, toolCalls });
  const scrub = copyScrubFor({ patch, capturedText, isDeniedByCategory });

  const traceEdits = redactTraceEdits({
    traceEdits: patch.trace,
    isDeniedByCategory,
    hiddenAttributes,
    tools: toolsFor({ isToolCall: toolCalls?.kind === "known" && toolCalls.rootIsToolCall }),
    scrub,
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
      scrub,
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
  // A corrected tool call's params are withheld whole before they reach this redactor.
  const redactParams = createSpanAttributeRedactor({ protections, showsMessages: true });
  const hideSystem = systemMessageHiderFor(protections);
  const hideParams: ToolTurnView["hideParams"] = (params) => {
    // System messages first: hiding tool calls can take the role off a message.
    const hidden = redactParams(hideSystem(params));
    return isSameValue(hidden, params) ? params : hidden;
  };
  const audience = hiddenCategoryAudience({ protections, category: "tools" });
  if (!audience.hidden) return () => ({ ...TOOLS_VISIBLE, hideParams, hideMetadata: hideSystem });
  const placeholder = redactedPlaceholder(audience.visibleTo);
  const redactMetadata = createSpanAttributeRedactor({ protections, showsMessages: false });
  const view: Omit<ToolTurnView, "isToolCall"> = {
    hidesError: true,
    hide: <T>(value: T, place: TextPlace): T => {
      const hidden = hideToolTurns({ value, placeholder, place }) as T;
      return isSameValue(hidden, value) ? value : hidden;
    },
    hideParams,
    hideMetadata: (metadata) => redactMetadata(hideSystem(metadata)),
  };

  return ({ isToolCall }) => ({ ...view, isToolCall: toolCalls?.kind !== "known" || isToolCall });
}
