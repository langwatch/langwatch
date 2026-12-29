import {
  type Protections,
  type Trace,
  TRACE_EDIT_SPAN_FIELDS,
  TRACE_EDIT_TRACE_FIELDS,
  TraceEditHiddenValueUnclearError,
  type TraceEditHiddenValueField,
  type TraceEditOverlayPatch,
  type TraceEditSpanField,
  type TraceEditSpanPatch,
  type TraceSuggestionTarget,
} from "@langwatch/trace-contract";

import { hiddenCategoryAudience } from "../../../rules/trace-attribute-redaction.rules.ts";
import { traceReadMapperPorts } from "../../../rules/trace-read-mapper-ports.rules.ts";
import { withoutHiddenTurns, withoutSystemTurns } from "../../../rules/trace-read-mappers.rules.ts";
import {
  applyTraceProtections,
  createSpanAttributeRedactor,
} from "../../read/rules/trace-read-redaction.rules.ts";
import { MAX_DEPTH } from "../../read/rules/trace-tool-turn-shapes.rules.ts";
import { holdsPlaceholderText, withValuesAt } from "./trace-edit-overlay-placeholder.rules.ts";
import {
  holdsSystemMessage,
  redactPatchForViewer,
  type TraceEditView,
  type TraceMetadataEdits,
  type TraceToolCallFacts,
} from "./trace-edit-overlay-redaction.rules.ts";

/** What a content category hides from the saver though the stored correction reads as stored. */
type CategoryHidden = Readonly<{
  holdsSystem: (value: unknown) => boolean;
  /** The path of each hidden attribute in a corrected span's params. */
  attributesIn: (params: TraceEditSpanPatch["params"]) => string[][];
}>;

/**
 * Whether a value only groups others under its path: one beside a hidden value is the saver's to
 * edit. A message or typed value is one value, and so is one the read is too deep to look into.
 */
function isAttributeGroup({
  value,
  path,
}: {
  value: Record<string, unknown>;
  path: string[];
}): boolean {
  if (path.length === 0) return true;
  return path.length <= MAX_DEPTH && !("type" in value || "role" in value);
}

/** The path of each value `isHidden` picks, down to the last record that only groups others. */
function attributePaths({
  value,
  shown,
  isHidden,
  path = [],
}: {
  value: unknown;
  shown: unknown;
  isHidden: (at: { value: unknown; shown: unknown; depth: number }) => boolean;
  path?: string[];
}): string[][] {
  if (isRecord(value) && isAttributeGroup({ value, path })) {
    return Object.entries(value).flatMap(([key, child]) =>
      attributePaths({
        value: child,
        shown: isRecord(shown) ? shown[key] : void 0,
        isHidden,
        path: [...path, key],
      }),
    );
  }
  return isHidden({ value, shown, depth: path.length }) ? [path] : [];
}

/**
 * Attribute rules and tool calls are left out: their placeholder may be typed over, and is put
 * back afterwards.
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
  const isHidden = (at: { value: unknown; shown: unknown; depth: number }) =>
    !isSameContent(at.value, at.shown) ||
    hidesSystemMessage({ protections, value: at.value, depth: at.depth });

  return {
    holdsSystem,
    attributesIn: (params) =>
      params ? attributePaths({ value: params, shown: redact(params), isHidden }) : [],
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

function childOf({ node, key }: { node: unknown; key: string }): unknown {
  return isRecord(node) && Object.hasOwn(node, key) ? node[key] : void 0;
}

/** The value at an attribute's path. */
function attributeAt({ params, path }: { params: unknown; path: string[] }): unknown {
  return path.reduce<unknown>((node, key) => childOf({ node, key }), params);
}

/**
 * A hidden value's path, cut where the saver read or sent something else in place of a record on
 * the way, such as a placeholder: that is compared, and kept as stored, whole.
 */
function comparablePath({ path, within }: { path: string[]; within: unknown[] }): string[] {
  let nodes = within;
  for (const [index, key] of path.entries()) {
    nodes = nodes.map((node) => childOf({ node, key }));
    const isCut = nodes.some((node) => node !== undefined && !isRecord(node));
    if (isCut) return path.slice(0, index + 1);
  }
  return path;
}

/**
 * The params sent, with each attribute a content category hides from the saver kept as stored. A
 * deleted span has no editor to undo a change in: there, one sent over it is left out instead.
 */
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
  for (const hiddenPath of paths) {
    const path = comparablePath({ path: hiddenPath, within: [sent, shown] });
    const sentValue = attributeAt({ params: sent, path });
    const shownValue = attributeAt({ params: shown, path });
    if (!isDeleted) refuseSentOverHidden({ field: "params", sent: sentValue, shown: shownValue });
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
  capturedText,
}: TraceEditView & {
  stored: TraceEditOverlayPatch | null | undefined;
  target: TraceSuggestionTarget;
  text: string;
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
    capturedText,
  });

  const shown = correctedContentAt({ patch: readable, target });
  const value = correctedContentAt({ patch: stored, target });

  return shown !== value || hidesSystemMessage({ protections, value });
}

/** Whether a value holds a system message while those are hidden from its reader. */
function hidesSystemMessage({
  protections,
  value,
  depth = 0,
}: {
  protections: Protections;
  value: unknown;
  depth?: number;
}): boolean {
  return (
    hiddenCategoryAudience({ protections, category: "system" }).hidden &&
    holdsSystemMessage({ node: value, depth })
  );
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
 * Refuses replacing or deleting a stored correction that can't be read, unless its reader sees
 * every value.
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
  capturedText,
}: TraceEditView & { stored: TraceEditOverlayPatch }): void {
  const readable = redactPatchForViewer({
    patch: stored,
    protections,
    isWindowRedacted,
    toolCalls,
    capturedText,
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

/** The spans whose attributes a stored correction holds, cleared ones included. */
function spanIdsWithHeldParams(stored: TraceEditOverlayPatch | null | undefined): Set<string> {
  const held = (stored?.spans ?? []).filter((span) => span.params !== undefined);
  return new Set(held.map((span) => span.spanId));
}

/** Whether a stored correction decides a metadata key; one clearing the metadata decides all. */
function holdsMetadataKey({
  stored,
  key,
}: {
  stored: TraceMetadataEdits | null | undefined;
  key: string;
}): boolean {
  return stored === null || (stored !== undefined && Object.hasOwn(stored, key));
}

/**
 * Whether a save corrects attributes or metadata the stored correction doesn't hold: only the
 * captured trace can tell what its saver wasn't shown there.
 */
export function correctsUnheldAttributes({
  incoming,
  stored,
}: {
  incoming: TraceEditOverlayPatch;
  stored: TraceEditOverlayPatch | null | undefined;
}): boolean {
  const held = spanIdsWithHeldParams(stored);
  if (incoming.spans.some((span) => span.params && !held.has(span.spanId))) return true;
  const sent = incoming.trace?.metadata;
  const storedMetadata = stored?.trace?.metadata;
  if (sent === undefined) return false;
  if (sent === null) return storedMetadata !== null;
  return Object.keys(sent).some((key) => !holdsMetadataKey({ stored: storedMetadata, key }));
}

/**
 * The metadata sent, with each captured system message its saver never saw kept as captured, and
 * whether any was hidden from them.
 */
function metadataWithCapturedSystem({
  sent,
  stored,
  captured,
  original,
  showing,
  hidesSystem,
}: {
  sent: TraceMetadataEdits | null | undefined;
  stored: TraceMetadataEdits | null | undefined;
  captured: Record<string, unknown>;
  original: Record<string, unknown>;
  showing: (node: unknown) => unknown;
  hidesSystem: (node: unknown) => boolean;
}): { value: TraceMetadataEdits | null | undefined; isRestored: boolean } {
  if (sent === undefined) return { value: sent, isRestored: false };
  const hiddenKeys = Object.keys(captured).filter(
    (key) => !holdsMetadataKey({ stored, key }) && hidesSystem(captured[key]),
  );
  if (hiddenKeys.length === 0) return { value: sent, isRestored: false };
  // Clearing the whole map would clear the hidden value in it too.
  if (sent === null) throw new TraceEditHiddenValueUnclearError({ field: "metadata" });
  const next = { ...sent };
  // Only the keys sent are corrected: any other still reads as captured.
  for (const key of hiddenKeys.filter((hiddenKey) => Object.hasOwn(sent, hiddenKey))) {
    refuseSentOverHidden({ field: "metadata", sent: sent[key], shown: showing(captured[key]) });
    next[key] = original[key];
  }
  return { value: next, isRestored: true };
}

/**
 * A correction with the captured system messages its saver never saw put back in the attributes and
 * metadata the stored one doesn't hold; `restoreWithheldEdits` does the ones it holds. A prompt
 * shown as a placeholder is left to the placeholder rules. `original` is read with nothing hidden.
 */
export function restoreCapturedSystemMessages({
  incoming,
  stored,
  original,
  protections,
}: {
  incoming: TraceEditOverlayPatch;
  stored: TraceEditOverlayPatch | null | undefined;
  original: Trace;
  protections: Protections;
}): TraceEditOverlayPatch {
  const { contentPrivacy } = traceReadMapperPorts;
  const captured = applyTraceProtections(original, protections);
  const showing = (node: unknown) => withoutHiddenTurns({ node, protections, contentPrivacy });
  const hidesSystem = (node: unknown) =>
    !isSameContent(node, withoutSystemTurns({ node, contentPrivacy }));
  const isHidden = ({ value }: { value: unknown }) => hidesSystem(value);
  const originalSpans = new Map(original.spans.map((span) => [span.span_id, span]));
  const capturedSpans = new Map(captured.spans.map((span) => [span.span_id, span]));
  const deleted = new Set(incoming.deletedSpanIds);
  const held = spanIdsWithHeldParams(stored);

  const spans = incoming.spans.map((span) => {
    const value = capturedSpans.get(span.spanId)?.params;
    if (!span.params || !value || held.has(span.spanId)) return span;
    const shown = showing(value) as TraceEditSpanPatch["params"];
    const params = paramsWithWithheld({
      sent: span.params,
      stored: originalSpans.get(span.spanId)?.params as TraceEditSpanPatch["params"],
      shown,
      paths: attributePaths({ value, shown, isHidden }),
      isDeleted: deleted.has(span.spanId),
    });
    return params === span.params ? span : { ...span, params };
  });
  if (!incoming.trace) return { ...incoming, spans };
  const metadata = metadataWithCapturedSystem({
    sent: incoming.trace.metadata,
    stored: stored?.trace?.metadata,
    captured: captured.metadata,
    original: original.metadata,
    showing,
    hidesSystem,
  });
  const trace = metadata.isRestored
    ? { ...incoming.trace, metadata: metadata.value }
    : incoming.trace;

  return { ...incoming, spans, trace };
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
  capturedText,
}: {
  incoming: TraceEditOverlayPatch;
  stored: TraceEditOverlayPatch | null | undefined;
  protections: Protections;
  isWindowRedacted?: boolean;
  toolCalls?: TraceToolCallFacts;
  capturedText?: ReadonlySet<string>;
}): TraceEditOverlayPatch {
  if (!stored) {
    return incoming;
  }

  const readable = redactPatchForViewer({
    patch: stored,
    protections,
    isWindowRedacted,
    toolCalls,
    capturedText,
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
