import {
  type Protections,
  TRACE_EDIT_SPAN_FIELDS,
  TRACE_EDIT_TRACE_FIELDS,
  TraceEditHiddenValueUnclearError,
  type TraceEditHiddenValueField,
  type TraceEditOverlayPatch,
  type TraceEditSpanField,
  type TraceEditSpanPatch,
} from "@langwatch/trace-contract";

import {
  redactPatchForViewer,
  type TraceMetadataEdits,
  type TraceToolCallFacts,
} from "./trace-edit-overlay-redaction.rules.ts";

/**
 * Span fields the stored correction holds that this viewer never received
 * faithfully (dropped or redacted). Identity comparison is the test: a
 * readable value passes by reference, so anything different wasn't editable.
 */
function withheldSpanFields({
  storedSpan,
  readableSpan,
}: {
  storedSpan: TraceEditSpanPatch;
  readableSpan: TraceEditSpanPatch | undefined;
}): TraceEditSpanField[] {
  return TRACE_EDIT_SPAN_FIELDS.filter(
    (field) => storedSpan[field] !== undefined && readableSpan?.[field] !== storedSpan[field],
  );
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
}: {
  incoming: TraceEditSpanPatch[];
  stored: TraceEditSpanPatch[];
  readable: TraceEditSpanPatch[];
  deletedSpanIds: string[];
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
    });

  const value = incoming.map((incomingSpan) => {
    const storedSpan = storedSpans.get(incomingSpan.spanId);
    // Params sent over a partly readable correction are resolved value by value afterwards.
    const isMerged = (field: TraceEditSpanField) =>
      field === "params" &&
      !!incomingSpan.params &&
      !!readableSpans.get(incomingSpan.spanId)?.params;
    const fields = storedSpan ? withheldFieldsOf(storedSpan).filter((f) => !isMerged(f)) : [];
    if (!storedSpan || fields.length === 0) {
      return incomingSpan;
    }
    refuseSpanSentOverHidden({
      isDeleted: deleted.has(incomingSpan.spanId),
      fields,
      sent: incomingSpan,
      shown: readableSpans.get(incomingSpan.spanId),
    });

    isRestored = true;

    return copyFields({ from: storedSpan, onto: { ...incomingSpan }, fields });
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
 * The saved metadata edits with withheld keys carried over. Metadata is corrected key by key, so
 * the carry-over is too: a key never received faithfully comes back as stored, and everything the
 * viewer could read stays theirs to decide, including removing it.
 */
function metadataWithWithheld({
  incoming,
  stored,
  readable,
}: {
  incoming: TraceMetadataEdits | null | undefined;
  stored: TraceMetadataEdits | null | undefined;
  readable: TraceMetadataEdits | null | undefined;
}): { value: TraceMetadataEdits | null | undefined; isRestored: boolean } {
  if (stored === undefined || readable === stored) {
    return { value: incoming, isRestored: false };
  }

  // The whole map was withheld, or the correction cleared it: sent over, it refuses.
  if (stored === null || readable == null) {
    refuseSentOverHidden({ field: "metadata", sent: incoming, shown: void 0 });
    return { value: stored, isRestored: true };
  }
  if (incoming === null) {
    throw new TraceEditHiddenValueUnclearError({ field: "metadata" });
  }

  const next: TraceMetadataEdits = { ...incoming };
  let isRestored = false;
  for (const [key, value] of Object.entries(stored)) {
    if (readable[key] === value) {
      continue;
    }
    // A value typed over the hidden one is the saver's; one sent back as shown keeps the stored.
    const sent = incoming && Object.hasOwn(incoming, key) ? incoming[key] : void 0;
    if (isSentOverHidden({ sent, shown: readable[key] })) {
      continue;
    }

    next[key] = value;
    isRestored = true;
  }

  return isRestored ? { value: next, isRestored } : { value: incoming, isRestored };
}

/** The saved trace-level edits with the withheld ones carried over. */
function traceEditsWithWithheld({
  incoming,
  stored,
  readable,
}: {
  incoming: TraceEditOverlayPatch["trace"];
  stored: TraceEditOverlayPatch["trace"];
  readable: TraceEditOverlayPatch["trace"];
}): { value: TraceEditOverlayPatch["trace"]; isRestored: boolean } {
  const value: NonNullable<TraceEditOverlayPatch["trace"]> = { ...incoming };
  let isRestored = false;

  for (const field of ["input", "output"] as const) {
    const storedValue = stored?.[field];
    const isWithheld = storedValue !== undefined && readable?.[field] !== storedValue;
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
  });
  if (metadata.isRestored) {
    value.metadata = metadata.value;
    isRestored = true;
  }

  const carriesEdit = TRACE_EDIT_TRACE_FIELDS.some((field) => value[field] !== undefined);

  return { value: carriesEdit ? value : void 0, isRestored };
}

/**
 * The correction to store on save. A save replaces the whole correction and the viewer composed
 * theirs atop a redacted read, so anything withheld would otherwise be dropped by the write.
 * What the viewer never received carries over; the rest comes from the incoming save.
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
  if (readable === stored) {
    return incoming;
  }

  const spans = spansWithWithheldEdits({
    incoming: incoming.spans,
    stored: stored.spans,
    readable: readable.spans,
    deletedSpanIds: incoming.deletedSpanIds,
  });
  const traceEdits = traceEditsWithWithheld({
    incoming: incoming.trace,
    stored: stored.trace,
    readable: readable.trace,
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
