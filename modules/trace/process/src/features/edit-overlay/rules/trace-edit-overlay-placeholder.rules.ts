import {
  type Protections,
  type Trace,
  TraceEditHiddenValueUnclearError,
  type TraceEditOverlayPatch,
  traceAttributeKeyForMetadata,
} from "@langwatch/trace-contract";

import { createAttributeRedactor } from "../../../rules/trace-attribute-redaction.rules.ts";
import {
  capturedContentOf,
  carriesRedactionAnywhere,
} from "../../read/rules/trace-read-redaction.rules.ts";

type Path = (string | number)[];
type Source = Record<string, unknown> | null | undefined;
type Hide = (source: Record<string, unknown>) => Record<string, unknown>;

/** The span cost keys main reads (`trace-full-record.rules.ts`). */
const COST_PATHS = new Set(["gen_ai.usage.cost", "langwatch.span.cost"]);

const PLACEHOLDER = /^\[REDACTED\]( \(visible to .+\))?$/s;

/** The whole value is a placeholder a reader is shown in place of a value. */
function isPlaceholder(value: unknown): boolean {
  return typeof value === "string" && PLACEHOLDER.test(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A text holding a placeholder inside longer text, as a hidden tool call reads in a message. */
function quotesPlaceholder(value: unknown): boolean {
  return holdsPlaceholderText(value) && !isPlaceholder(value);
}

function holdsPlaceholderText(value: unknown): boolean {
  return typeof value === "string" && value.includes("[REDACTED]");
}

function placeholderPaths(node: unknown, path: Path = [], matches = isPlaceholder): Path[] {
  if (matches(node)) return [path];
  if (Array.isArray(node))
    return node.flatMap((child, index) => placeholderPaths(child, [...path, index], matches));
  if (isRecord(node)) {
    return Object.entries(node).flatMap(([key, child]) =>
      placeholderPaths(child, [...path, key], matches),
    );
  }
  return [];
}

/** The value `source` holds at the place `path` has in `saved`; a list must keep its length. */
function sourceAt({
  saved,
  source,
  path,
}: {
  saved: unknown;
  source: unknown;
  path: Path;
}): unknown {
  let savedNode = saved;
  let sourceNode = source;
  for (const key of path) {
    if (Array.isArray(savedNode)) {
      if (!Array.isArray(sourceNode) || sourceNode.length !== savedNode.length) return void 0;
    } else if (!isRecord(sourceNode) || !Object.hasOwn(sourceNode, key)) {
      return void 0;
    }
    savedNode = (savedNode as Record<string | number, unknown>)[key];
    sourceNode = (sourceNode as Record<string | number, unknown>)[key];
  }
  return sourceNode;
}

function withValueAt({
  node,
  path,
  value,
}: {
  node: unknown;
  path: Path;
  value: unknown;
}): unknown {
  const [key, ...rest] = path;
  if (key === undefined) return value;
  const copy = Array.isArray(node) ? [...node] : { ...(node as Record<string, unknown>) };
  (copy as Record<string | number, unknown>)[key] = withValueAt({
    node: (node as Record<string | number, unknown>)[key],
    path: rest,
    value,
  });
  return copy;
}

/** A value hidden from the saver by an attribute rule, or a cost behind an exact `[REDACTED]`. */
function mayPutBack({ typed, value, shown, path }: Record<string, unknown> & { path: Path }) {
  if (value === undefined) return false;
  return isPlaceholder(shown) || (typed === "[REDACTED]" && COST_PATHS.has(path.join(".")));
}

/** What a placeholder becomes: kept as sent, or its value put back; an unclear one refuses. */
function placeholderOutcome({
  saved,
  stored,
  original,
  hide,
  captured,
  path,
}: {
  saved: Record<string, unknown>;
  stored: Source;
  original: Source;
  hide: Hide;
  captured: Set<string>;
  path: Path;
}): { kind: "kept" } | { kind: "putBack"; value: unknown } {
  const typed = sourceAt({ saved, source: saved, path });
  const corrected = stored ? sourceAt({ saved, source: stored, path }) : void 0;
  const source = stored && !isPlaceholder(corrected) ? stored : original;
  const value = source ? sourceAt({ saved, source, path }) : void 0;
  if (value === typed) return { kind: "kept" };
  const shown = sourceAt({ saved, source: hide(source ?? {}), path });
  // A hidden original value holding captured input or output is never put back.
  const barred =
    source === original && isPlaceholder(shown) && carriesRedactionAnywhere(value, captured);
  if (mayPutBack({ typed, value, shown, path }) && !barred) return { kind: "putBack", value };
  // A placeholder the stored correction already holds here is kept as it is.
  if (corrected === typed) return { kind: "kept" };
  throw new TraceEditHiddenValueUnclearError();
}

/**
 * `saved` with each placeholder the saver was shown replaced by the value at its own place: the
 * stored correction's, else the original's. One over a visible, removed or unknown value, or an
 * original captured content value, refuses; an exact `[REDACTED]` at a cost path is put back.
 */
function resolved<T extends Record<string, unknown>>({
  saved,
  stored,
  original,
  hide,
  captured,
  toolsHidden,
}: {
  saved: T;
  stored: Source;
  original: Source;
  hide: Hide;
  captured: Set<string>;
  toolsHidden: boolean;
}): T {
  let next: unknown = saved;
  for (const path of placeholderPaths(saved)) {
    const outcome = placeholderOutcome({ saved, stored, original, hide, captured, path });
    if (outcome.kind === "putBack") {
      next = withValueAt({ node: next, path, value: outcome.value });
    }
  }
  if (toolsHidden) refuseChangedQuotes({ saved, source: stored ?? original });
  return next as T;
}

/** A reader barred from tool calls reads them as placeholders inside text: kept only unchanged. */
function refuseChangedQuotes({ saved, source }: { saved: unknown; source: Source }): void {
  for (const path of placeholderPaths(saved, [], quotesPlaceholder)) {
    const typed = sourceAt({ saved, source: saved, path });
    if (!source || sourceAt({ saved, source, path }) !== typed) {
      throw new TraceEditHiddenValueUnclearError();
    }
  }
}

const CONTENT_SIDES = ["input", "output"] as const;

type Original = Pick<Trace, "spans" | "metadata" | "input" | "output"> | null | undefined;

function sameValue(a: unknown, b: unknown): boolean {
  if (Array.isArray(a)) {
    return Array.isArray(b) && a.length === b.length && a.every((x, i) => sameValue(x, b[i]));
  }
  if (!isRecord(a) || !isRecord(b)) return a === b;
  const keys = Object.keys(a).filter((key) => a[key] !== undefined);
  const otherKeys = Object.keys(b).filter((key) => b[key] !== undefined);
  return keys.length === otherKeys.length && keys.every((key) => sameValue(a[key], b[key]));
}

/** Each input and output sent, beside the value at its own place: the stored, else the original. */
function contentSides({
  patch,
  stored,
  original,
}: {
  patch: TraceEditOverlayPatch;
  stored: TraceEditOverlayPatch | null | undefined;
  original: Original;
}): { sent: unknown; kept: unknown }[] {
  const trace = CONTENT_SIDES.map((side) => ({
    sent: patch.trace?.[side]?.value,
    kept: (stored?.trace?.[side] ?? original?.[side])?.value,
  }));
  const spans = patch.spans.flatMap((spanPatch) => {
    const storedSpan = stored?.spans.find((span) => span.spanId === spanPatch.spanId);
    const originalSpan = original?.spans.find((span) => span.span_id === spanPatch.spanId);
    return CONTENT_SIDES.map((side) => ({
      sent: spanPatch[side],
      kept: storedSpan && storedSpan[side] !== undefined ? storedSpan[side] : originalSpan?.[side],
    }));
  });
  return [...trace, ...spans];
}

/** Tool calls the saver may not read are placeholders in input and output: kept only unchanged. */
function refuseChangedContent(sides: { sent: unknown; kept: unknown }[]): void {
  for (const { sent, kept } of sides) {
    if (placeholderPaths(sent, [], holdsPlaceholderText).length === 0) continue;
    if (!sameValue(sent, kept)) throw new TraceEditHiddenValueUnclearError();
  }
}

/** Metadata as the saver reads it: hidden by its attribute key, as the read does. */
function metadataHider(hide: Hide): Hide {
  return (metadata) => {
    const keys = Object.keys(metadata);
    const shown = hide(
      Object.fromEntries(keys.map((k) => [traceAttributeKeyForMetadata(k), metadata[k]])),
    );
    return Object.fromEntries(keys.map((k) => [k, shown[traceAttributeKeyForMetadata(k)]]));
  };
}

/** The answer to a saver who may not read costs: the placeholder at each cost path. */
export function withCostsHidden(patch: TraceEditOverlayPatch): TraceEditOverlayPatch {
  const spans = patch.spans.map((spanPatch) => {
    let params: unknown = spanPatch.params;
    for (const path of COST_PATHS) {
      const keys = path.split(".");
      if (sourceAt({ saved: params, source: params, path: keys }) === undefined) continue;
      params = withValueAt({ node: params, path: keys, value: "[REDACTED]" });
    }
    return params === spanPatch.params ? spanPatch : { ...spanPatch, params: params as Source };
  });
  return { ...patch, spans };
}

/** Whether a correction holds a placeholder anywhere a value could be put back or refused. */
export function holdsPlaceholder(patch: TraceEditOverlayPatch): boolean {
  const holds = (node: unknown) => placeholderPaths(node, [], holdsPlaceholderText).length > 0;
  const params = [patch.trace?.metadata, ...patch.spans.map((span) => span.params)];
  const content = contentSides({ patch, stored: null, original: null });
  return params.some((node) => isRecord(node) && holds(node)) || content.some((s) => holds(s.sent));
}

/**
 * The correction to store with every placeholder at its own span and path put back. The original
 * is the trace read with nothing hidden; it never reaches an answer, an error or a log.
 */
export function withPlaceholdersResolved({
  patch,
  stored,
  original,
  hiddenAttributes,
  toolsHidden = false,
}: {
  patch: TraceEditOverlayPatch;
  stored: TraceEditOverlayPatch | null | undefined;
  original: Original;
  hiddenAttributes: Protections["hiddenAttributes"];
  toolsHidden?: boolean;
}): TraceEditOverlayPatch {
  if (toolsHidden) refuseChangedContent(contentSides({ patch, stored, original }));
  const hide = createAttributeRedactor({ hidden: hiddenAttributes }) as Hide;
  const captured = original ? capturedContentOf(original) : new Set<string>();
  const spans = patch.spans.map((spanPatch) => {
    const storedParams = stored?.spans.find((span) => span.spanId === spanPatch.spanId)?.params;
    // Params carried over whole were never the saver's to change: kept as stored.
    if (!spanPatch.params || spanPatch.params === storedParams) return spanPatch;
    const params = resolved({
      saved: spanPatch.params,
      stored: storedParams,
      original: original?.spans.find((span) => span.span_id === spanPatch.spanId)?.params as Source,
      hide,
      captured,
      toolsHidden,
    });
    return params === spanPatch.params ? spanPatch : { ...spanPatch, params };
  });
  const metadata = patch.trace?.metadata;
  if (!patch.trace || !metadata || metadata === stored?.trace?.metadata) return { ...patch, spans };
  const trace = {
    ...patch.trace,
    metadata: resolved({
      saved: metadata,
      stored: stored?.trace?.metadata,
      original: original?.metadata as Source,
      hide: metadataHider(hide),
      captured,
      toolsHidden,
    }),
  };
  return { ...patch, spans, trace };
}
