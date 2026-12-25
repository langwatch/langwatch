import {
  type Protections,
  TRACE_EDIT_SPAN_FIELDS,
  TRACE_EDIT_TRACE_FIELDS,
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
}: {
  incoming: TraceEditSpanPatch[];
  stored: TraceEditSpanPatch[];
  readable: TraceEditSpanPatch[];
}): { value: TraceEditSpanPatch[]; isRestored: boolean } {
  const storedSpans = indexBySpanId(stored);
  const readableSpans = indexBySpanId(readable);
  const savedSpanIds = new Set(incoming.map((spanPatch) => spanPatch.spanId));
  let isRestored = false;

  const withheldFieldsOf = (storedSpan: TraceEditSpanPatch) =>
    withheldSpanFields({
      storedSpan,
      readableSpan: readableSpans.get(storedSpan.spanId),
    });

  const value = incoming.map((incomingSpan) => {
    const storedSpan = storedSpans.get(incomingSpan.spanId);
    const fields = storedSpan ? withheldFieldsOf(storedSpan) : [];
    if (!storedSpan || fields.length === 0) {
      return incomingSpan;
    }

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

  // The whole map was withheld, or the correction cleared it: nothing about it
  // could have been the viewer's decision.
  if (stored === null || readable == null) {
    return { value: stored, isRestored: true };
  }

  const next: TraceMetadataEdits = { ...incoming };
  let isRestored = false;
  for (const [key, value] of Object.entries(stored)) {
    if (readable[key] === value) {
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
  if (readable === stored) {
    return incoming;
  }

  // Params sent are put back value by value after; params not sent are carried over whole.
  const paramsReadable = protections.hiddenAttributes?.length
    ? redactPatchForViewer({
        patch: stored,
        protections: { ...protections, hiddenAttributes: [] },
        isWindowRedacted,
      })
    : readable;
  const sentParams = new Set(incoming.spans.filter((s) => s.params).map((s) => s.spanId));
  const spans = spansWithWithheldEdits({
    incoming: incoming.spans,
    stored: stored.spans,
    readable: readable.spans.map((span) =>
      sentParams.has(span.spanId)
        ? (paramsReadable.spans.find((other) => other.spanId === span.spanId) ?? span)
        : span,
    ),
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
