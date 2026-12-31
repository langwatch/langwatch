import {
  type Protections,
  type Trace,
  TraceEditHiddenValueUnclearError,
  type TraceEditOverlayPatch,
  type TraceEditSpanPatch,
  traceAttributeKeyForMetadata,
} from "@langwatch/trace-contract";

import {
  createAttributeRedactor,
  isAttributeNamespace,
} from "../../../rules/trace-attribute-redaction.rules.ts";
import {
  capturedContentOf,
  carriesRedactionAnywhere,
} from "../../read/rules/trace-read-redaction.rules.ts";

type Path = (string | number)[];
type Source = Record<string, unknown> | null | undefined;
type Hide = (source: Record<string, unknown>) => Record<string, unknown>;
type Write = { path: Path; value: unknown };

/** The span cost keys main reads (`trace-full-record.rules.ts`). */
const COST_PATHS = new Set(["gen_ai.usage.cost", "langwatch.span.cost"]);

const PLACEHOLDER = /^\[REDACTED\]( \(visible to .+\))?$/s;

/** The whole value is a placeholder a reader is shown in place of a value. */
export function isPlaceholder(value: unknown): boolean {
  return typeof value === "string" && PLACEHOLDER.test(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A text holding a placeholder inside longer text, as a hidden tool call reads in a message. */
function quotesPlaceholder(value: unknown): boolean {
  return holdsPlaceholderText(value) && !isPlaceholder(value);
}

/** A text holding a placeholder anywhere in it. */
export function holdsPlaceholderText(value: unknown): boolean {
  return typeof value === "string" && value.includes("[REDACTED]");
}

/** A value on a walk, linked to the one holding it, so a path is built only for a match. */
type Step = { value: unknown; key?: string | number; parent?: Step };

function pathOf(step: Step): Path {
  const path: Path = [];
  for (let at = step; at.parent && at.key !== undefined; at = at.parent) path.push(at.key);
  return path.toReversed();
}

function stepsInto(parent: Step): Step[] {
  const { value } = parent;
  if (Array.isArray(value)) return value.map((child, key) => ({ value: child, key, parent }));
  if (!isRecord(value)) return [];
  return Object.entries(value).map(([key, child]) => ({ value: child, key, parent }));
}

/** The path of each match in `node`, in order; a loop, as a correction can nest at any depth. */
function placeholderPaths({
  node,
  matches = isPlaceholder,
}: {
  node: unknown;
  matches?: (value: unknown) => boolean;
}): Path[] {
  const paths: Path[] = [];
  const pending: Step[] = [{ value: node }];
  for (let step = pending.pop(); step; step = pending.pop()) {
    if (matches(step.value)) paths.push(pathOf(step));
    else for (const child of stepsInto(step).toReversed()) pending.push(child);
  }
  return paths;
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

/** `node` with each value written at its path; every record on the way is copied once. */
export function withValuesAt<T>(node: T, writes: Write[]): T {
  if (writes.length === 0) return node;
  const fresh = new WeakSet<object>();
  const copyOf = (value: unknown): Record<string | number, unknown> => {
    if (fresh.has(value as object)) return value as Record<string | number, unknown>;
    const copy = Array.isArray(value) ? [...value] : { ...(value as Record<string, unknown>) };
    fresh.add(copy);
    return copy as Record<string | number, unknown>;
  };
  const root = copyOf(node);
  for (const { path, value } of writes) {
    let parent = root;
    for (const key of path.slice(0, -1)) {
      parent[key] = copyOf(parent[key]);
      parent = parent[key] as Record<string | number, unknown>;
    }
    parent[path.at(-1)!] = value;
  }
  return root as T;
}

/** A value hidden from the saver by an attribute rule, or a cost behind an exact `[REDACTED]`. */
function mayPutBack({ typed, value, shown, path }: Record<string, unknown> & { path: Path }) {
  if (value === undefined) return false;
  return isPlaceholder(shown) || (typed === "[REDACTED]" && COST_PATHS.has(path.join(".")));
}

/** What one `saved` value is resolved against; each hidden view is built once per source. */
type Sources = {
  stored: Source;
  original: Source;
  /** The stored correction as the saver read it. */
  shownStored: Source;
  hiddenStored: Source;
  hiddenOriginal: Source;
  captured: Set<string>;
  /** Metadata corrections hold only changed keys: a key missing from one is not corrected. */
  sparse: boolean;
  /** The correction field a refusal names; never an attribute key. */
  field: "params" | "metadata";
  /** Whether the saver sent an attribute back as shown, by its path, each asked once. */
  sentAsShown: Map<string, boolean>;
};

const placeKey = (path: Path) => path.join("\u0000");

/** The attribute holding `path`: where the read stops nesting attributes (`holdsAttributes`). */
function attributeOf({ saved, sources, path }: { saved: unknown; sources: Sources; path: Path }) {
  if (sources.sparse) return path.slice(0, 1);
  for (let size = 1; size < path.length; size++) {
    const place = path.slice(0, size);
    const nests = [saved, sources.stored].every((source) => {
      const node = sourceAt({ saved, source, path: place });
      return isRecord(node) && !("type" in node || "role" in node);
    });
    if (!nests || !isAttributeNamespace(place.join("."))) return place;
  }
  return path;
}

/**
 * The attribute holding `path`, kept whole as stored when the saver sent it back exactly as shown:
 * what a tool call reads as depends on what is around it, and a read can reshape that.
 */
function keptAttribute({ saved, sources, path }: { saved: unknown; sources: Sources; path: Path }) {
  const place = attributeOf({ saved, sources, path });
  const at = (source: unknown) => sourceAt({ saved, source, path: place });
  const same =
    sources.sentAsShown.get(placeKey(place)) ?? isSameContent(at(saved), at(sources.shownStored));
  sources.sentAsShown.set(placeKey(place), same);
  return same && at(sources.stored) !== undefined ? place : void 0;
}

/**
 * The write putting back a hidden stored value sent back as shown; none when it can't go back.
 * While tool calls are visible a value reads the same whatever is around it, so it goes back alone,
 * unless a list's order places it; otherwise the whole attribute around it has to be as shown.
 */
function findStoredWrites({
  saved,
  sources,
  path,
  toolsHidden,
}: {
  saved: unknown;
  sources: Sources;
  path: Path;
  toolsHidden: boolean;
}): Write[] {
  const standsAlone = !toolsHidden && path.every((key) => typeof key === "string");
  const place = standsAlone ? path : keptAttribute({ saved, sources, path });
  if (!place) return [];

  return [{ path: place, value: sourceAt({ saved, source: sources.stored, path: place }) }];
}

/** Whether the value at `path` comes from the stored correction, not the original. */
function isStoredAt({ path, sources }: { path: Path; sources: Sources }): boolean {
  const { stored, sparse } = sources;
  return !!stored && !(sparse && !Object.hasOwn(stored, path[0]!));
}

/** What a placeholder becomes: kept as sent, or its value put back; an unclear one refuses. */
function placeholderOutcome({
  saved,
  sources,
  path,
  toolsHidden,
}: {
  saved: Record<string, unknown>;
  sources: Sources;
  path: Path;
  toolsHidden: boolean;
}): { kind: "kept" } | { kind: "putBack"; write: Write } {
  const { stored, original } = sources;
  const at = (source: unknown) => sourceAt({ saved, source, path });
  const typed = at(saved);
  const corrected = isStoredAt({ path, sources }) ? at(stored) : void 0;
  const source = isStoredAt({ path, sources }) && !isPlaceholder(corrected) ? stored : original;
  const value = source ? at(source) : void 0;
  if (value === typed) return { kind: "kept" };
  // The placeholder the saver read over a stored value, sent back unchanged, keeps that value.
  const kept = !!stored && source === stored && at(sources.shownStored) === typed;
  const [write] = kept ? findStoredWrites({ saved, sources, path, toolsHidden }) : [];
  if (write) return { kind: "putBack", write };
  const shown = at(source === stored ? sources.hiddenStored : sources.hiddenOriginal);
  // A hidden original value holding captured input or output is never put back.
  const barred =
    source === original &&
    isPlaceholder(shown) &&
    carriesRedactionAnywhere(value, sources.captured);
  if (mayPutBack({ typed, value, shown, path }) && !barred) {
    return { kind: "putBack", write: { path, value } };
  }
  // A placeholder the stored correction already holds here is kept as it is.
  if (corrected === typed) return { kind: "kept" };
  throw new TraceEditHiddenValueUnclearError({ field: sources.field });
}

/**
 * `saved` with each placeholder the saver was shown replaced by the value at its own place: the
 * stored correction's, else the original's. One over a visible, removed or unknown value, or an
 * original captured content value, refuses; an exact `[REDACTED]` at a cost path is put back.
 */
function resolved<T extends Record<string, unknown>>({
  saved,
  hide,
  toolsHidden,
  ...given
}: Omit<Sources, "hiddenStored" | "hiddenOriginal" | "sentAsShown"> & {
  saved: T;
  hide: Hide;
  toolsHidden: boolean;
}): T {
  const paths = placeholderPaths({ node: saved });
  const hidden = (source: Source) => (source && paths.length > 0 ? hide(source) : void 0);
  const sources = {
    ...given,
    hiddenStored: hidden(given.stored),
    hiddenOriginal: hidden(given.original),
    sentAsShown: new Map<string, boolean>(),
  };
  const writes: Write[] = [];
  for (const path of paths) {
    const outcome = placeholderOutcome({ saved, sources, path, toolsHidden });
    if (outcome.kind === "putBack") writes.push(outcome.write);
  }
  writes.push(...quoteWrites({ saved, sources, toolsHidden }));
  // A kept attribute is written first, so a captured value put back inside it lands on top.
  return withValuesAt(
    saved,
    writes.toSorted((a, b) => a.path.length - b.path.length),
  );
}

/**
 * A tool call or a copy of hidden content can read as a placeholder inside a text: kept only
 * unchanged, and a text read that way from the stored correction keeps the stored text. While tool
 * calls are visible, a text the correction hides nothing of is the saver's own.
 */
function quoteWrites({
  saved,
  sources,
  toolsHidden,
}: {
  saved: unknown;
  sources: Sources;
  toolsHidden: boolean;
}): Write[] {
  return placeholderPaths({ node: saved, matches: quotesPlaceholder }).flatMap((path) => {
    const at = (source: unknown) => sourceAt({ saved, source, path });
    const typed = at(saved);
    const fromStored = isStoredAt({ path, sources });
    const source = fromStored ? sources.stored : sources.original;
    if (source && at(source) === typed) return [];
    const shown = at(sources.shownStored);
    if (!toolsHidden && (!fromStored || shown === at(sources.stored))) return [];
    const kept = fromStored && shown === typed;
    const writes = kept ? findStoredWrites({ saved, sources, path, toolsHidden }) : [];
    if (writes.length > 0) return writes;
    throw new TraceEditHiddenValueUnclearError({ field: sources.field });
  });
}

const CONTENT_SIDES = ["input", "output"] as const;

type Original = Pick<Trace, "spans" | "metadata" | "input" | "output"> | null | undefined;

type ContentSide = { field: (typeof CONTENT_SIDES)[number]; sent: unknown; kept: unknown };

type Compared = { isSameShape: boolean; children: [unknown, unknown][] };

/** The values two lists or records hold at the same places, when they have the same places. */
function compareShape(a: unknown, b: unknown): Compared {
  if (Array.isArray(a) && Array.isArray(b)) {
    return { isSameShape: a.length === b.length, children: a.map((x, i) => [x, b[i]]) };
  }
  if (!isRecord(a) || !isRecord(b)) return { isSameShape: false, children: [] };
  const keys = Object.keys(a).filter((key) => a[key] !== undefined);
  const otherKeys = Object.keys(b).filter((key) => b[key] !== undefined);
  return {
    isSameShape: keys.length === otherKeys.length,
    children: keys.map((key) => [a[key], b[key]]),
  };
}

/**
 * Equal content, whatever the key order; an undefined entry counts as absent. A loop, as a stored
 * correction can nest at any depth.
 */
export function isSameContent(a: unknown, b: unknown): boolean {
  const pending: [unknown, unknown][] = [[a, b]];
  for (let pair = pending.pop(); pair; pair = pending.pop()) {
    const [left, right] = pair;
    if (left === right) continue;
    const { isSameShape, children } = compareShape(left, right);
    if (!isSameShape) return false;
    for (const child of children) pending.push(child);
  }
  return true;
}

/** The stored, original and shown spans by span id, each built once per save. */
type SpanIndex = {
  stored: Map<string, TraceEditSpanPatch>;
  original: Map<string, Trace["spans"][number]>;
  shown: Map<string, TraceEditSpanPatch>;
};

function indexSpans({
  stored,
  original,
  shown,
}: {
  stored: TraceEditOverlayPatch | null | undefined;
  original: Original;
  shown: TraceEditOverlayPatch | null | undefined;
}): SpanIndex {
  return {
    stored: new Map((stored?.spans ?? []).map((span) => [span.spanId, span])),
    original: new Map((original?.spans ?? []).map((span) => [span.span_id, span])),
    shown: new Map((shown?.spans ?? []).map((span) => [span.spanId, span])),
  };
}

/** Each input and output sent, beside the value at its own place: the stored, else the original. */
function contentSides({
  patch,
  stored,
  original,
  index,
}: {
  patch: TraceEditOverlayPatch;
  stored: TraceEditOverlayPatch | null | undefined;
  original: Original;
  index: SpanIndex;
}): ContentSide[] {
  const trace = CONTENT_SIDES.map((side) => ({
    field: side,
    sent: patch.trace?.[side]?.value,
    kept: (stored?.trace?.[side] ?? original?.[side])?.value,
  }));
  return [...trace, ...patch.spans.flatMap((spanPatch) => spanContentSides({ spanPatch, index }))];
}

function spanContentSides({
  spanPatch,
  index,
}: {
  spanPatch: TraceEditSpanPatch;
  index: SpanIndex;
}): ContentSide[] {
  const storedSpan = index.stored.get(spanPatch.spanId);
  const originalSpan = index.original.get(spanPatch.spanId);
  return CONTENT_SIDES.map((side) => ({
    field: side,
    sent: spanPatch[side],
    kept: storedSpan && storedSpan[side] !== undefined ? storedSpan[side] : originalSpan?.[side],
  }));
}

/** Tool calls the saver may not read are placeholders in input and output: kept only unchanged. */
function isChangedContent({ sent, kept }: ContentSide): boolean {
  const quotes = placeholderPaths({ node: sent, matches: holdsPlaceholderText });
  return quotes.length > 0 && !isSameContent(sent, kept);
}

function refuseChangedContent(sides: ContentSide[]): void {
  const changed = sides.find(isChangedContent);
  if (changed) throw new TraceEditHiddenValueUnclearError({ field: changed.field });
}

function touchesSpan(spanPatch: TraceEditSpanPatch): boolean {
  return Object.entries(spanPatch).some(([key, value]) => key !== "spanId" && value !== undefined);
}

/**
 * A deleted span's input or output change that can't be stored is left out, so deleting it still
 * saves; the stored one stays as it is. Spec: trace-deleted-span-corrections.feature
 */
function withDeletedSpanContent({
  patch,
  index,
}: {
  patch: TraceEditOverlayPatch;
  index: SpanIndex;
}): TraceEditOverlayPatch {
  const deleted = new Set(patch.deletedSpanIds);
  const spans = patch.spans.flatMap((spanPatch) => {
    if (!deleted.has(spanPatch.spanId)) return [spanPatch];
    const changed = spanContentSides({ spanPatch, index }).filter(isChangedContent);
    if (changed.length === 0) return [spanPatch];
    const kept = { ...spanPatch };
    for (const { field } of changed) kept[field] = index.stored.get(spanPatch.spanId)?.[field];
    return touchesSpan(kept) ? [kept] : [];
  });
  return { ...patch, spans };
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

/** A correction read without cost rights: a placeholder at each cost key, flat or nested. */
export function withCostsHidden(patch: TraceEditOverlayPatch): TraceEditOverlayPatch {
  const spans = patch.spans.map((spanPatch) => {
    const params: unknown = spanPatch.params;
    const writes = [...COST_PATHS].flatMap((key) =>
      [[key], key.split(".")]
        .filter((path) => sourceAt({ saved: params, source: params, path }) !== undefined)
        .map((path) => ({ path, value: "[REDACTED]" })),
    );
    return writes.length === 0
      ? spanPatch
      : { ...spanPatch, params: withValuesAt(params as Source, writes) };
  });
  return spans.every((spanPatch, index) => spanPatch === patch.spans[index])
    ? patch
    : { ...patch, spans };
}

/** Whether a correction holds a placeholder anywhere a value could be put back or refused. */
export function holdsPlaceholder(patch: TraceEditOverlayPatch): boolean {
  const holds = (node: unknown) =>
    placeholderPaths({ node, matches: holdsPlaceholderText }).length > 0;
  const params = [patch.trace?.metadata, ...patch.spans.map((span) => span.params)];
  const index = indexSpans({ stored: null, original: null, shown: null });
  const content = contentSides({ patch, stored: null, original: null, index });
  return params.some((node) => isRecord(node) && holds(node)) || content.some((s) => holds(s.sent));
}

/**
 * A deleted span's unsaved attribute change that can't be stored is left out, so deleting it
 * still saves; the stored attributes stay as they are. Spec: trace-deleted-span-corrections.feature
 */
function withDeletedSpanParams({
  spanPatch,
  storedParams,
  resolveParams,
}: {
  spanPatch: TraceEditSpanPatch;
  storedParams: TraceEditSpanPatch["params"];
  resolveParams: () => Record<string, unknown>;
}): TraceEditSpanPatch[] {
  try {
    const params = resolveParams();
    return [params === spanPatch.params ? spanPatch : { ...spanPatch, params }];
  } catch (error) {
    if (!(error instanceof TraceEditHiddenValueUnclearError)) throw error;
    const kept = { ...spanPatch, params: storedParams };
    return touchesSpan(kept) ? [kept] : [];
  }
}

/**
 * The correction to store with every placeholder at its own span and path put back. The original
 * is the trace read with nothing hidden; it never reaches an answer, an error or a log. `shown` is
 * the stored correction as the saver read it.
 */
export function withPlaceholdersResolved({
  patch: sent,
  stored,
  shown,
  original,
  hiddenAttributes,
  toolsHidden = false,
}: {
  patch: TraceEditOverlayPatch;
  stored: TraceEditOverlayPatch | null | undefined;
  shown?: TraceEditOverlayPatch | null;
  original: Original;
  hiddenAttributes: Protections["hiddenAttributes"];
  toolsHidden?: boolean;
}): TraceEditOverlayPatch {
  const index = indexSpans({ stored, original, shown });
  const patch = toolsHidden ? withDeletedSpanContent({ patch: sent, index }) : sent;
  if (toolsHidden) refuseChangedContent(contentSides({ patch, stored, original, index }));
  const hide = createAttributeRedactor({ hidden: hiddenAttributes }) as Hide;
  const captured = original ? capturedContentOf(original) : new Set<string>();
  const deleted = new Set(patch.deletedSpanIds);
  const spans = patch.spans.flatMap((spanPatch) => {
    const storedParams = index.stored.get(spanPatch.spanId)?.params;
    // Params carried over whole were never the saver's to change: kept as stored.
    if (!spanPatch.params || spanPatch.params === storedParams) return [spanPatch];
    const resolveParams = () =>
      resolved({
        saved: spanPatch.params as Record<string, unknown>,
        stored: storedParams,
        shownStored: index.shown.get(spanPatch.spanId)?.params,
        original: index.original.get(spanPatch.spanId)?.params as Source,
        hide,
        captured,
        toolsHidden,
        sparse: false,
        field: "params",
      });
    if (!deleted.has(spanPatch.spanId)) {
      const params = resolveParams();
      return [params === spanPatch.params ? spanPatch : { ...spanPatch, params }];
    }
    return withDeletedSpanParams({ spanPatch, storedParams, resolveParams });
  });
  const metadata = patch.trace?.metadata;
  if (!patch.trace || !metadata || metadata === stored?.trace?.metadata) return { ...patch, spans };
  const trace = {
    ...patch.trace,
    metadata: resolved({
      saved: metadata,
      stored: stored?.trace?.metadata,
      shownStored: shown?.trace?.metadata,
      original: original?.metadata as Source,
      hide: metadataHider(hide),
      captured,
      toolsHidden,
      sparse: true,
      field: "metadata",
    }),
  };
  return { ...patch, spans, trace };
}
