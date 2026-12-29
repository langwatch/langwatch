import {
  type Protections,
  TRACE_EDIT_SPAN_FIELDS,
  TRACE_EDIT_TRACE_FIELDS,
  TraceEditHiddenValueUnclearError,
  type TraceEditHiddenValueField,
  type TraceEditOverlayPatch,
  type TraceEditSpanField,
  type TraceEditSpanPatch,
  type TraceSuggestionTarget,
} from "@langwatch/trace-contract";

import {
  hiddenCategoryAudience,
  isAttributeNamespace,
} from "../../../rules/trace-attribute-redaction.rules.ts";
import { createSpanAttributeRedactor } from "../../read/rules/trace-read-redaction.rules.ts";
import { MAX_DEPTH, parseSerialisedString } from "../../read/rules/trace-tool-turn-shapes.rules.ts";
import { holdsPlaceholderText, withValuesAt } from "./trace-edit-overlay-placeholder.rules.ts";
import {
  redactPatchForViewer,
  type TraceMetadataEdits,
  type TraceToolCallFacts,
} from "./trace-edit-overlay-redaction.rules.ts";

/** What a content category hides from the saver though the stored correction reads as stored. */
type CategoryHidden = Readonly<{
  holdsSystem: (value: unknown) => boolean;
  /** The path of each hidden attribute in a corrected span's params. */
  attributesIn: (params: TraceEditSpanPatch["params"]) => string[][];
}>;

/** Whether a value only groups attributes under its path, as the read nests them. */
function isAttributeGroup({
  value,
  path,
}: {
  value: Record<string, unknown>;
  path: string[];
}): boolean {
  if (path.length === 0) return true;
  return !("type" in value || "role" in value) && isAttributeNamespace(path.join("."));
}

/**
 * Attribute rules and tool calls are left out: their placeholder may be typed over, and is put
 * back afterwards. An attribute is taken whole, as the read nests them.
 */
function categoryHiddenFrom(protections: Protections): CategoryHidden {
  const categories = protections.contentCategories;
  const redact = createSpanAttributeRedactor({
    protections: {
      ...protections,
      hiddenAttributes: [],
      contentCategories: categories && {
        ...categories,
        tools: { canSee: true, restrictVisibleTo: null },
      },
    },
    showsMessages: true,
  });
  const holdsSystem = (value: unknown) => hidesSystemMessage({ protections, value });
  const hiddenPaths = (at: { value: unknown; shown: unknown; path: string[] }): string[][] => {
    const { value, shown, path } = at;
    if (isRecord(value) && isAttributeGroup({ value, path })) {
      return Object.entries(value).flatMap(([key, child]) =>
        hiddenPaths({
          value: child,
          shown: isRecord(shown) ? shown[key] : void 0,
          path: [...path, key],
        }),
      );
    }
    return isSameContent(value, shown) && !holdsSystem(value) ? [] : [path];
  };

  return {
    holdsSystem,
    attributesIn: (params) =>
      params ? hiddenPaths({ value: params, shown: redact(params), path: [] }) : [],
  };
}

/**
 * Span fields the stored correction holds that this viewer never received faithfully (dropped or
 * redacted), or that a content category hides. Identity comparison is the test for the first: a
 * readable value passes by reference, so anything different wasn't editable.
 */
function withheldSpanFields({
  storedSpan,
  readableSpan,
  hidden,
}: {
  storedSpan: TraceEditSpanPatch;
  readableSpan: TraceEditSpanPatch | undefined;
  hidden: CategoryHidden;
}): TraceEditSpanField[] {
  return TRACE_EDIT_SPAN_FIELDS.filter((field) => {
    if (storedSpan[field] === undefined) return false;
    if (readableSpan?.[field] !== storedSpan[field]) return true;
    return field === "params"
      ? hidden.attributesIn(storedSpan.params).length > 0
      : hidden.holdsSystem(storedSpan[field]);
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Equal content, whatever the key order; an undefined entry counts as absent. */
function isSameContent(a: unknown, b: unknown): boolean {
  if (Array.isArray(a)) {
    return Array.isArray(b) && a.length === b.length && a.every((x, i) => isSameContent(x, b[i]));
  }
  if (!isRecord(a) || !isRecord(b)) return a === b;
  const keys = Object.keys(a).filter((key) => a[key] !== undefined);
  const otherKeys = Object.keys(b).filter((key) => b[key] !== undefined);
  return keys.length === otherKeys.length && keys.every((key) => isSameContent(a[key], b[key]));
}

/**
 * A value sent over one hidden from the saver: anything but what they were shown. It is never
 * compared with the hidden value, so a right guess and a wrong one read the same.
 */
function isSentOverHidden({ sent, shown }: { sent: unknown; shown: unknown }): boolean {
  if (sent === undefined) return false;
  return shown === undefined || !isSameContent(sent, shown);
}

/** A save storing the hidden value over one the saver sent is refused, naming the field. */
function refuseSentOverHidden(input: {
  field: TraceEditHiddenValueField;
  sent: unknown;
  shown: unknown;
}): void {
  if (isSentOverHidden(input)) throw new TraceEditHiddenValueUnclearError({ field: input.field });
}

/** A deleted span has no editor to undo a change in: what is stored is kept instead. */
function refuseSpanSentOverHidden({
  isDeleted,
  fields,
  sent,
  shown,
}: {
  isDeleted: boolean;
  fields: TraceEditSpanField[];
  sent: TraceEditSpanPatch;
  shown: TraceEditSpanPatch | undefined;
}): void {
  if (isDeleted) return;
  for (const field of fields) {
    refuseSentOverHidden({ field, sent: sent[field], shown: shown?.[field] });
  }
}

/** The value at an attribute's path; one sent in place of a record on the way is never as shown. */
function attributeAt({ params, path }: { params: unknown; path: string[] }): unknown {
  let node = params;
  for (const key of path) {
    if (node === undefined) return void 0;
    if (!isRecord(node)) return { inPlaceOfRecord: node };
    node = Object.hasOwn(node, key) ? node[key] : void 0;
  }
  return node;
}

/** The params sent, with each attribute a content category hides from the saver kept as stored. */
function paramsWithWithheld({
  sent,
  stored,
  shown,
  paths,
  isDeleted,
}: {
  sent: Record<string, unknown>;
  stored: TraceEditSpanPatch["params"];
  shown: TraceEditSpanPatch["params"];
  paths: string[][];
  isDeleted: boolean;
}): TraceEditSpanPatch["params"] {
  const writes: { path: string[]; value: unknown }[] = [];
  for (const path of paths) {
    const sentValue = attributeAt({ params: sent, path });
    const edit = { sent: sentValue, shown: attributeAt({ params: shown, path }) };
    if (isDeleted && isSentOverHidden(edit)) return stored;
    refuseSentOverHidden({ field: "params", ...edit });
    const value = attributeAt({ params: stored, path });
    if (!isSameContent(sentValue, value)) writes.push({ path, value });
  }
  return withValuesAt(sent, writes);
}

/**
 * The params to store for a span. Sent over a partly readable correction, they are merged by
 * attribute here, and their placeholders resolved value by value afterwards.
 */
function spanParamsWithWithheld({
  incomingSpan,
  storedSpan,
  shown,
  hidden,
  isDeleted,
}: {
  incomingSpan: TraceEditSpanPatch;
  storedSpan: TraceEditSpanPatch;
  shown: TraceEditSpanPatch | undefined;
  hidden: CategoryHidden;
  isDeleted: boolean;
}): TraceEditSpanPatch["params"] {
  if (!incomingSpan.params || !shown?.params) return incomingSpan.params;
  return paramsWithWithheld({
    sent: incomingSpan.params,
    stored: storedSpan.params,
    shown: shown.params,
    paths: hidden.attributesIn(storedSpan.params),
    isDeleted,
  });
}

function indexBySpanId(spans: TraceEditSpanPatch[]): Map<string, TraceEditSpanPatch> {
  return new Map(spans.map((spanPatch) => [spanPatch.spanId, spanPatch]));
}

function copyFields({
  from,
  onto,
  fields,
}: {
  from: TraceEditSpanPatch;
  onto: TraceEditSpanPatch;
  fields: TraceEditSpanField[];
}): TraceEditSpanPatch {
  for (const field of fields) {
    copySpanField({ from, onto, field });
  }

  return onto;
}

function copySpanField({
  from,
  onto,
  field,
}: {
  from: TraceEditSpanPatch;
  onto: TraceEditSpanPatch;
  field: TraceEditSpanField;
}): void {
  switch (field) {
    case "name":
      onto.name = from.name;
      return;
    case "type":
      onto.type = from.type;
      return;
    case "input":
      onto.input = from.input;
      return;
    case "output":
      onto.output = from.output;
      return;
    case "params":
      onto.params = from.params;
      return;
    case "error":
      onto.error = from.error;
  }
}

/**
 * The saved span edits with the withheld ones carried over. A span the viewer
 * never saw an edit for cannot have been dropped on purpose, so its withheld
 * fields come back as an entry of their own.
 */
function spansWithWithheldEdits({
  incoming,
  stored,
  readable,
  deletedSpanIds,
  hidden,
}: {
  incoming: TraceEditSpanPatch[];
  stored: TraceEditSpanPatch[];
  readable: TraceEditSpanPatch[];
  deletedSpanIds: string[];
  hidden: CategoryHidden;
}): { value: TraceEditSpanPatch[]; isRestored: boolean } {
  const storedSpans = indexBySpanId(stored);
  const readableSpans = indexBySpanId(readable);
  const savedSpanIds = new Set(incoming.map((spanPatch) => spanPatch.spanId));
  const deleted = new Set(deletedSpanIds);
  let isRestored = false;

  const withheldFieldsOf = (storedSpan: TraceEditSpanPatch) =>
    withheldSpanFields({
      storedSpan,
      readableSpan: readableSpans.get(storedSpan.spanId),
      hidden,
    });

  const value = incoming.map((incomingSpan) => {
    const storedSpan = storedSpans.get(incomingSpan.spanId);
    if (!storedSpan) return incomingSpan;
    const shown = readableSpans.get(incomingSpan.spanId);
    const isDeleted = deleted.has(incomingSpan.spanId);
    const isMerged = !!incomingSpan.params && !!shown?.params;
    const fields = withheldFieldsOf(storedSpan).filter((f) => !(f === "params" && isMerged));
    const params = spanParamsWithWithheld({ incomingSpan, storedSpan, shown, hidden, isDeleted });
    const isParamsRestored = params !== incomingSpan.params;
    if (fields.length === 0 && !isParamsRestored) return incomingSpan;
    refuseSpanSentOverHidden({ isDeleted, fields, sent: incomingSpan, shown });

    isRestored = true;
    const onto = isParamsRestored ? { ...incomingSpan, params } : { ...incomingSpan };

    return copyFields({ from: storedSpan, onto, fields });
  });

  for (const storedSpan of stored) {
    if (savedSpanIds.has(storedSpan.spanId)) {
      continue;
    }

    const fields = withheldFieldsOf(storedSpan);
    if (fields.length === 0) {
      continue;
    }

    isRestored = true;
    value.push(
      copyFields({
        from: storedSpan,
        onto: { spanId: storedSpan.spanId },
        fields,
      }),
    );
  }

  return { value, isRestored };
}

/**
 * Whether a stored metadata value goes back over what was sent. A value typed over the hidden one
 * is the saver's, unless that would lose a system message; one sent back as shown keeps the stored.
 */
function keepsStoredMetadataValue({
  value,
  shown,
  sent,
  hidden,
}: {
  value: unknown;
  shown: unknown;
  sent: unknown;
  hidden: CategoryHidden;
}): boolean {
  const holdsSystem = hidden.holdsSystem(value);
  if (shown === value && !holdsSystem) return false;
  if (holdsSystem) refuseSentOverHidden({ field: "metadata", sent, shown });
  return !isSentOverHidden({ sent, shown });
}

/**
 * The saved metadata edits with withheld keys carried over. Metadata is corrected key by key, so
 * the carry-over is too: a key never received faithfully comes back as stored, and everything the
 * viewer could read stays theirs to decide, including removing it.
 */
function metadataWithWithheld({
  incoming,
  stored,
  readable,
  hidden,
}: {
  incoming: TraceMetadataEdits | null | undefined;
  stored: TraceMetadataEdits | null | undefined;
  readable: TraceMetadataEdits | null | undefined;
  hidden: CategoryHidden;
}): { value: TraceMetadataEdits | null | undefined; isRestored: boolean } {
  const holdsAnySystem = Object.values(stored ?? {}).some(hidden.holdsSystem);
  if (stored === undefined || (readable === stored && !holdsAnySystem)) {
    return { value: incoming, isRestored: false };
  }

  // The whole map was withheld, or the correction cleared it: sent over, it refuses.
  if (stored === null || readable == null) {
    refuseSentOverHidden({ field: "metadata", sent: incoming, shown: void 0 });
    return { value: stored, isRestored: true };
  }

  const next: TraceMetadataEdits = { ...incoming };
  let isRestored = false;
  for (const [key, value] of Object.entries(stored)) {
    const sent = incoming && Object.hasOwn(incoming, key) ? incoming[key] : void 0;
    if (!keepsStoredMetadataValue({ value, shown: readable[key], sent, hidden })) {
      continue;
    }

    next[key] = value;
    isRestored = true;
  }

  if (!isRestored) return { value: incoming, isRestored };
  // Clearing the whole map would clear the hidden value in it too.
  if (incoming === null) throw new TraceEditHiddenValueUnclearError({ field: "metadata" });

  return { value: next, isRestored };
}

/** The saved trace-level edits with the withheld ones carried over. */
function traceEditsWithWithheld({
  incoming,
  stored,
  readable,
  hidden,
}: {
  incoming: TraceEditOverlayPatch["trace"];
  stored: TraceEditOverlayPatch["trace"];
  readable: TraceEditOverlayPatch["trace"];
  hidden: CategoryHidden;
}): { value: TraceEditOverlayPatch["trace"]; isRestored: boolean } {
  const value: NonNullable<TraceEditOverlayPatch["trace"]> = { ...incoming };
  let isRestored = false;

  for (const field of ["input", "output"] as const) {
    const storedValue = stored?.[field];
    const isWithheld =
      storedValue !== undefined &&
      (readable?.[field] !== storedValue || hidden.holdsSystem(storedValue));
    if (!isWithheld) {
      continue;
    }
    refuseSentOverHidden({ field, sent: incoming?.[field], shown: readable?.[field] });

    value[field] = storedValue;
    isRestored = true;
  }

  const metadata = metadataWithWithheld({
    incoming: incoming?.metadata,
    stored: stored?.metadata,
    readable: readable?.metadata,
    hidden,
  });
  if (metadata.isRestored) {
    value.metadata = metadata.value;
    isRestored = true;
  }

  const carriesEdit = TRACE_EDIT_TRACE_FIELDS.some((field) => value[field] !== undefined);

  return { value: carriesEdit ? value : void 0, isRestored };
}

/** The corrected input or output a suggestion is about; undefined while none is stored. */
export function correctedContentAt({
  patch,
  target,
}: {
  patch: TraceEditOverlayPatch | null | undefined;
  target: TraceSuggestionTarget;
}): unknown {
  return target.kind === "trace"
    ? patch?.trace?.[target.field]
    : patch?.spans.find((span) => span.spanId === target.spanId)?.[target.field];
}

/**
 * Whether a suggestion must leave the correction alone: the stored value at its target is not one
 * its author reads as stored, or its text holds a placeholder while content is hidden from them.
 */
export function isSuggestionWithheld({
  stored,
  target,
  text,
  protections,
  isWindowRedacted,
  toolCalls,
}: {
  stored: TraceEditOverlayPatch | null | undefined;
  target: TraceSuggestionTarget;
  text: string;
  protections: Protections;
  isWindowRedacted?: boolean;
  toolCalls?: TraceToolCallFacts;
}): boolean {
  if (protections.policyUnresolved === true) return true;
  const readsAllContent =
    protections.canSeeCapturedInput === true &&
    protections.canSeeCapturedOutput === true &&
    isWindowRedacted !== true &&
    toolCalls === undefined;
  if (!readsAllContent && holdsPlaceholderText(text)) return true;
  if (!stored) return false;

  const readable = redactPatchForViewer({
    patch: stored,
    protections,
    isWindowRedacted,
    toolCalls,
  });

  const shown = correctedContentAt({ patch: readable, target });
  const value = correctedContentAt({ patch: stored, target });

  return shown !== value || hidesSystemMessage({ protections, value });
}

/** Whether a value holds a system message while those are hidden from its reader. */
function hidesSystemMessage({
  protections,
  value,
}: {
  protections: Protections;
  value: unknown;
}): boolean {
  return (
    hiddenCategoryAudience({ protections, category: "system" }).hidden &&
    holdsSystemMessage({ node: value, depth: 0 })
  );
}

/**
 * Looks inside serialised text as the trace read parses it, each text once. Anything nested deeper
 * than that read goes counts as holding one.
 */
function holdsSystemMessage({ node, depth }: { node: unknown; depth: number }): boolean {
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
 * A field for each part of a correction that can hold a value hidden from this viewer: its input,
 * its output and its attributes. Empty when they see every value.
 */
export function findHiddenFields({
  protections,
  isWindowRedacted,
}: {
  protections: Protections;
  isWindowRedacted?: boolean;
}): TraceEditHiddenValueField[] {
  const hides = (category: "input" | "output" | "system" | "tools") =>
    hiddenCategoryAudience({ protections, category }).hidden;
  const hidesAll = protections.policyUnresolved === true || isWindowRedacted === true;
  const hidesInput = hidesAll || protections.canSeeCapturedInput !== true || hides("input");
  const hidesOutput = hidesAll || protections.canSeeCapturedOutput !== true || hides("output");
  const hidesAttributes =
    hidesAll ||
    hides("system") ||
    hides("tools") ||
    protections.canSeeCosts !== true ||
    (protections.hiddenAttributes?.length ?? 0) > 0;

  const fields: TraceEditHiddenValueField[] = [];
  if (hidesInput) fields.push("input");
  if (hidesOutput) fields.push("output");
  if (hidesAttributes) fields.push("params");
  return fields;
}

/**
 * Refuses a save over a stored correction that can't be read, unless its saver sees every value.
 */
export function refuseReplacingUnreadable(view: {
  protections: Protections;
  isWindowRedacted?: boolean;
}): void {
  const [field] = findHiddenFields(view);
  if (field) throw new TraceEditHiddenValueUnclearError({ field });
}

/**
 * Refuses deleting a stored correction while any of it is hidden from the reader, naming the
 * first such field. Attributes are also held to the captured attributes' rules, and nothing
 * counts as shown while the project's privacy policy is unresolved.
 */
export function refuseDeleteOverHidden({
  stored,
  protections,
  isWindowRedacted,
  toolCalls,
}: {
  stored: TraceEditOverlayPatch;
  protections: Protections;
  isWindowRedacted?: boolean;
  toolCalls?: TraceToolCallFacts;
}): void {
  const readable = redactPatchForViewer({
    patch: stored,
    protections,
    isWindowRedacted,
    toolCalls,
  });
  const readableSpans = indexBySpanId(readable.spans);
  const redactParams = createSpanAttributeRedactor({ protections, showsMessages: true });
  const refuseUnlessShown = (edit: {
    field: TraceEditHiddenValueField;
    value: unknown;
    shown: unknown;
  }) => {
    const { field, value, shown } = edit;
    if (value === undefined) return;
    const isShown =
      protections.policyUnresolved !== true &&
      isSameContent(value, shown) &&
      !hidesSystemMessage({ protections, value });
    if (!isShown) throw new TraceEditHiddenValueUnclearError({ field });
  };

  for (const span of stored.spans) {
    const readableSpan = readableSpans.get(span.spanId);
    for (const field of TRACE_EDIT_SPAN_FIELDS) {
      const shown = field === "params" ? redactParams(readableSpan?.params) : readableSpan?.[field];
      refuseUnlessShown({ field, value: span[field], shown });
    }
  }
  for (const field of TRACE_EDIT_TRACE_FIELDS) {
    refuseUnlessShown({ field, value: stored.trace?.[field], shown: readable.trace?.[field] });
  }
}

/**
 * The correction to store on save. A save replaces the whole correction and the viewer composed
 * theirs atop a redacted read, so anything withheld would otherwise be dropped by the write.
 * What the viewer never received, or a content category hides, carries over; the rest is theirs.
 */
export function restoreWithheldEdits({
  incoming,
  stored,
  protections,
  isWindowRedacted,
  toolCalls,
}: {
  incoming: TraceEditOverlayPatch;
  stored: TraceEditOverlayPatch | null | undefined;
  protections: Protections;
  isWindowRedacted?: boolean;
  toolCalls?: TraceToolCallFacts;
}): TraceEditOverlayPatch {
  if (!stored) {
    return incoming;
  }

  const readable = redactPatchForViewer({
    patch: stored,
    protections,
    isWindowRedacted,
    toolCalls,
  });
  const hidden = categoryHiddenFrom(protections);

  const spans = spansWithWithheldEdits({
    incoming: incoming.spans,
    stored: stored.spans,
    readable: readable.spans,
    deletedSpanIds: incoming.deletedSpanIds,
    hidden,
  });
  const traceEdits = traceEditsWithWithheld({
    incoming: incoming.trace,
    stored: stored.trace,
    readable: readable.trace,
    hidden,
  });
  if (!spans.isRestored && !traceEdits.isRestored) {
    return incoming;
  }

  const next: TraceEditOverlayPatch = {
    version: incoming.version,
    spans: spans.value,
    deletedSpanIds: incoming.deletedSpanIds,
  };
  if (traceEdits.value) {
    next.trace = traceEdits.value;
  }

  return next;
}
