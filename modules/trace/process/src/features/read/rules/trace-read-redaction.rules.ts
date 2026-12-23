import {
  compileAttributePatterns,
  CONTENT_KEY_CATALOG,
  matchesAnyAttributePattern,
  PRIVACY_DROPPED_MARKER_ATTR,
} from "@langwatch/data-privacy-contract";
import type {
  Protections,
  DerivedTraceEvent,
  Event,
  Span,
  LegacySpanInputOutput,
  SpanMetrics,
  SpanSummaryRow,
  Trace,
} from "@langwatch/trace-contract";
import {
  chatMessageSchema,
  chatRichContentSchema,
  parsePythonInsideJson,
  RESERVED_INPUT_MEDIA_REFS,
  RESERVED_OUTPUT_MEDIA_REFS,
  spanInputOutputSchema,
} from "@langwatch/trace-contract";
import { z } from "zod";

import {
  type AttributeRedactor,
  type CategoryProtections,
  createAttributeRedactor,
  EVENT_CONTENT_KEYS,
  hiddenCategoryAudience,
  hiddenContentCategoryRules,
  isToolSpanVisibleKey,
  redactedPlaceholder,
  TOOL_CALL_SPAN_KEYS,
  TOOL_SPAN_CONTENT_KEYS,
  toolErrorRules,
} from "../../../rules/trace-attribute-redaction.rules.ts";
import { MAX_SPANS_PER_TRACE } from "../../../rules/trace-span-read-limits.rules.ts";
import { evaluationEventContentGate } from "./trace-evaluation-event-redaction.rules.ts";
import {
  findSerializedMediaRefsShownIn,
  storedFileUrlsIn,
} from "./trace-media-ref-redaction.rules.ts";
import {
  hideAttributeToolTurns,
  hideEventToolTurns,
  hideToolTurns,
} from "./trace-tool-turn-redaction.rules.ts";
import { redactSpanContent, redactTraceContent } from "./trace-visibility-teaser.rules.ts";

// Stable display order for the content categories a drop policy can strip, so
// the trace-view marker always lists them the same way ("input, output").
const DROP_CATEGORY_ORDER = ["input", "output", "system", "tools"];

/**
 * The value at a dotted attribute key inside `span.params`: the span mapper unflattens dotted
 * keys, so `a.b.c` arrives at the matching nested path. A stored row keeps the key as written,
 * and so can a correction.
 */
function readParam(span: { params?: unknown }, dottedKey: string): unknown {
  let node: unknown = span.params;
  if (typeof node === "object" && node !== null && dottedKey in node) {
    return (node as Record<string, unknown>)[dottedKey];
  }

  for (const key of dottedKey.split(".")) {
    if (typeof node !== "object" || node === null) {
      return undefined;
    }

    node = (node as Record<string, unknown>)[key];
  }

  return node;
}

/**
 * Reads the drop marker `stripOtlpSpanContent` stamps on a span under a `drop` privacy policy,
 * listing the content categories it removed.
 */
function readSpanDropMarker(span: Span): string[] {
  const node = readParam(span, PRIVACY_DROPPED_MARKER_ATTR);
  if (typeof node !== "string") {
    return [];
  }

  return node
    .split(",")
    .map((category) => category.trim())
    .filter(Boolean);
}

/**
 * Collects the union of content categories any span reports as dropped by a
 * `drop` privacy policy, in a stable order, so the trace view can explain the
 * absence instead of rendering a blank that looks like missing instrumentation.
 */
function collectDroppedCategories(spans: Span[] | undefined): string[] {
  const found = new Set<string>();
  for (const span of spans ?? []) {
    for (const category of readSpanDropMarker(span)) {
      found.add(category);
    }
  }

  return [
    ...DROP_CATEGORY_ORDER.filter((category) => found.has(category)),
    ...[...found].filter((category) => !DROP_CATEGORY_ORDER.includes(category)),
  ];
}

/** The string literals a schema admits, through unions, optionals and nullables. */
function literalStringsOf(schema: unknown): string[] {
  if (schema instanceof z.ZodLiteral) {
    return [...schema.values].filter((value): value is string => typeof value === "string");
  }
  if (schema instanceof z.ZodUnion) {
    return schema.options.flatMap((option) => literalStringsOf(option));
  }
  if (schema instanceof z.ZodOptional || schema instanceof z.ZodNullable) {
    return literalStringsOf(schema.unwrap());
  }

  return [];
}

/** The literals each object arm of a union pins its `key` to. */
function keyLiteralsOf(schema: unknown, key: string): string[] {
  if (schema instanceof z.ZodLazy) {
    return keyLiteralsOf(schema.unwrap(), key);
  }
  if (schema instanceof z.ZodUnion) {
    return schema.options.flatMap((option) => keyLiteralsOf(option, key));
  }
  if (schema instanceof z.ZodObject) {
    return literalStringsOf((schema.shape as Record<string, unknown>)[key]);
  }

  return [];
}

/**
 * Every literal a `role` or `type` key takes in the span input/output shapes: the chat roles,
 * the content-part types and the typed-value types, read off the schemas so a new shape is
 * covered the day it is added. They describe a message's shape, not what anyone wrote.
 */
const SPAN_IO_SHAPE_LITERALS: ReadonlySet<string> = new Set([
  ...keyLiteralsOf(chatMessageSchema, "role"),
  ...keyLiteralsOf(chatRichContentSchema, "type"),
  ...keyLiteralsOf(spanInputOutputSchema, "type"),
]);

/**
 * Keys whose shape-describing values ("user", "text", "image_url", ...) stay out of the
 * redaction set, or every attribute that mentions a role would be blanked along with the
 * content. Any other value under these keys is content and is kept.
 */
const STRUCTURAL_KEYS: ReadonlySet<string> = new Set(["role", "type"]);

/**
 * Below this length a hidden string is redacted inside another value only where it stands as a
 * whole word: as a bare substring, a short word the content also used ("user") blanks unrelated
 * values that merely contain it ("user_selected").
 */
const MIN_CONTAINED_REDACTION_LENGTH = 8;

/**
 * Scripts whose words are cut by spaces and punctuation alone. Elsewhere (Han, kana, Thai, Hangul
 * with its attached particles, Arabic with its attached prefixes) a word boundary says nothing.
 */
const WORD_BOUNDARY_SCRIPTS = "\\p{sc=Latin}\\p{sc=Greek}\\p{sc=Cyrillic}";
const WORD_CHAR = `[${WORD_BOUNDARY_SCRIPTS}\\p{N}_]`;
/** A string whose letters all come from the word-boundary scripts. */
const BOUNDARY_SCRIPT_ONLY = new RegExp(`^(?:[${WORD_BOUNDARY_SCRIPTS}]|\\P{L})+$`, "u");

function isStructuralValue(key: string, value: unknown): boolean {
  return STRUCTURAL_KEYS.has(key) && typeof value === "string" && SPAN_IO_SHAPE_LITERALS.has(value);
}

/** A string leaf as a redaction; blank strings carry no content and match every value. */
function contentStrings(value: string): string[] {
  return value.trim() === "" ? [] : [value];
}

/** A string's redactions: its parsed JSON or Python-repr object's strings, else itself. */
function extractRedactionsForString(value: string): string[] {
  try {
    const json = JSON.parse(value) as unknown;

    return extractRedactionsForObject(json);
  } catch {
    // Try parsing as Python repr - only if it looks like an object
    try {
      const json_ = parsePythonInsideJson({ value });
      if (typeof json_.value === "object" && json_.value !== null) {
        return extractRedactionsForObject(json_.value);
      }
    } catch {
      // Not valid Python repr either
      return contentStrings(value);
    }

    return contentStrings(value);
  }
}

/**
 * Every string value in an object, so that when input and output are not visible they can be
 * redacted out of the fields that are. Blank strings and the shape words under `role`/`type`
 * are skipped: they carry no content.
 */
export function extractRedactionsForObject(object: unknown): string[] {
  if (typeof object === "string") {
    return extractRedactionsForString(object);
  }

  if (Array.isArray(object)) {
    return object.flatMap((item) => extractRedactionsForObject(item));
  }

  if (typeof object === "object" && object !== null) {
    return Object.entries(object)
      .filter(([key, value]) => !isStructuralValue(key, value))
      .flatMap(([, value]) => extractRedactionsForObject(value));
  }

  return [];
}

interface RedactionMatchers {
  long: string[];
  short: RegExp[];
}

const matchersByRedactions = new WeakMap<Set<string>, RedactionMatchers>();

/** The redaction set split by how each string is matched, compiled once per set. */
function matchersFor(redactions: Set<string>): RedactionMatchers {
  const cached = matchersByRedactions.get(redactions);
  if (cached) return cached;

  const matchers: RedactionMatchers = { long: [], short: [] };
  for (const redaction of redactions) {
    // Only a short string in a word-boundary script is matched as a whole word.
    if (
      redaction.length >= MIN_CONTAINED_REDACTION_LENGTH ||
      !BOUNDARY_SCRIPT_ONLY.test(redaction)
    ) {
      matchers.long.push(redaction);
      continue;
    }
    const escaped = redaction.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    matchers.short.push(new RegExp(`(?<!${WORD_CHAR})${escaped}(?!${WORD_CHAR})`, "u"));
  }
  matchersByRedactions.set(redactions, matchers);

  return matchers;
}

/**
 * Whether a string carries hidden content: it is one of the hidden strings, quotes a long one
 * anywhere, or holds a short one as a whole word.
 */
function carriesRedaction(value: string, redactions: Set<string>): boolean {
  if (redactions.has(value)) return true;
  const { long, short } = matchersFor(redactions);

  return (
    long.some((redaction) => value.includes(redaction)) ||
    short.some((pattern) => pattern.test(value))
  );
}

/**
 * A string value, redacted: parsed as JSON or Python repr so nested strings are
 * reached individually, and replaced wholesale when it merely contains a secret.
 */
function redactString(value: string, redactions: Set<string>): string {
  try {
    const json = JSON.parse(value) as unknown;

    return JSON.stringify(redactObject(json, redactions));
  } catch {
    return redactUnparsedString(value, redactions);
  }
}

/** A string that is not JSON: redacted as a Python repr when it is one, else wholesale. */
function redactUnparsedString(value: string, redactions: Set<string>): string {
  try {
    const parsed = parsePythonInsideJson({ value });
    const isObject = typeof parsed.value === "object" && parsed.value !== null;
    if (isObject) {
      return JSON.stringify(redactObject(parsed.value, redactions));
    }
  } catch {
    // Not valid Python repr either
  }

  return carriesRedaction(value, redactions) ? "[REDACTED]" : value;
}

/** Redacts sensitive values from an object. */
export const redactObject = <T>(object: T, redactions: Set<string>): T => {
  if (redactions.size === 0) {
    return object;
  }

  if (typeof object === "string") {
    return redactString(object, redactions) as T;
  }

  if (Array.isArray(object)) {
    return object.map((item) => redactObject(item, redactions)) as T;
  }

  if (typeof object === "object" && object !== null) {
    return Object.fromEntries(
      Object.entries(object).map(([key, value]) => [key, redactObject(value, redactions)]),
    ) as T;
  }

  return object;
};

/**
 * Extracts redaction strings from all span inputs.
 * @param spans - Array of spans to extract input redactions from
 * @returns Array of strings that should be redacted
 */
// Static arrow property — see redactObject above for why.
export const extractRedactionsFromAllSpanInputs = (spans: Span[]): string[] => {
  return spans.flatMap((span) => extractRedactionsForObject(span.input?.value));
};

/**
 * Extracts redaction strings from all span outputs.
 * @param spans - Array of spans to extract output redactions from
 * @returns Array of strings that should be redacted
 */
// Static arrow property — see redactObject above for why.
export const extractRedactionsFromAllSpanOutputs = (spans: Span[]): string[] => {
  return spans.flatMap((span) => extractRedactionsForObject(span.output?.value));
};

/** Claude Code's tool span and the phases under it, which repeat its command but not its type. */
const TOOL_SPAN_NAME = /^claude_code\.tool(\.|$)/;

/** A span as any read carries it: the stored span or the drawer's detail of it. */
type ToolCallCandidate = { type?: string | null; name?: string | null; params?: unknown };

/**
 * A span whose input and output are a tool call's arguments and result: a `tool` span, a phase of
 * one, or one carrying a tool call's id or the attributes its input or output is read from.
 */
export function isToolCallSpan(span: ToolCallCandidate): boolean {
  return (
    span.type === "tool" ||
    TOOL_SPAN_NAME.test(span.name ?? "") ||
    TOOL_CALL_SPAN_KEYS.some((key) => readParam(span, key) !== undefined)
  );
}

/** Whether a light summary row, which carries no attributes, is a tool call's span. */
function isToolCallSummaryRow(row: ToolCallSummaryRow): boolean {
  return (
    row.carriesToolCall === true ||
    row.toolUseId !== null ||
    isToolCallSpan({ type: row.spanType, name: row.spanName })
  );
}

type ToolCallSummaryRow = Pick<
  SpanSummaryRow,
  "spanId" | "ownerProjectId" | "spanType" | "spanName" | "toolUseId" | "carriesToolCall"
>;

/** A span id is unique only within its project, so a braided trace may hold one id twice. */
const ownedSpanKey = (span: Pick<DerivedTraceEvent, "spanId" | "ownerProjectId">): string =>
  JSON.stringify([span.ownerProjectId ?? null, span.spanId]);

/**
 * The spans whose events are a tool call's, since an event row does not say. An id counts as a
 * tool's when any project's span with it is one, or when an event's own span is not among the
 * rows, which stop at a limit on a very large trace.
 */
export function toolCallEventSpanIds({
  events,
  rows,
}: {
  events: readonly Pick<DerivedTraceEvent, "spanId" | "ownerProjectId">[];
  rows: readonly ToolCallSummaryRow[];
}): ReadonlySet<string> {
  const toolSpanIds = new Set(rows.filter(isToolCallSummaryRow).map((row) => row.spanId));
  const readSpans = new Set(rows.map(ownedSpanKey));

  return new Set(
    events
      .filter((event) => toolSpanIds.has(event.spanId) || !readSpans.has(ownedSpanKey(event)))
      .map((event) => event.spanId),
  );
}

/** A trace's spans as one read returned them, and the most spans that read can return. */
type LimitedSpanRead = Readonly<{
  spans: readonly ToolCallCandidate[] | null | undefined;
  readLimit: number;
}>;

/** Whether the trace may have spans this read left out: it returned none, or hit its limit. */
function mayHaveUnreadSpans({ spans, readLimit }: LimitedSpanRead): boolean {
  return !spans?.length || spans.length >= readLimit;
}

/**
 * Whether an error in this trace may be a tool's: a caller repeats the text of the tool that
 * failed under it. A tool span can record an exception without an error status, so any tool call
 * counts, and so does a span that was not read.
 */
export function mayHoldToolCall(read: LimitedSpanRead): boolean {
  return mayHaveUnreadSpans(read) || (read.spans ?? []).some(isToolCallSpan);
}

type CategoryAudience = ReturnType<typeof hiddenCategoryAudience>;

const HIDDEN_FROM_NO_ONE: CategoryAudience = { hidden: false };

/** A value with its conversations' tool turns hidden, when the tools category is hidden. */
function withToolTurnsHidden<T>(value: T, toolsAudience: CategoryAudience): T {
  if (!toolsAudience.hidden) {
    return value;
  }

  return hideToolTurns(value, redactedPlaceholder(toolsAudience.visibleTo)) as T;
}

/**
 * One side of a span's captured content as the viewer may read it: hidden by its own category,
 * hidden whole on a tool-call span or turn by turn elsewhere while the tools category is hidden,
 * and scrubbed of content hidden elsewhere.
 */
function protectSpanIo({
  io,
  canSee,
  toolSpanAudience,
  toolsAudience,
  redactions,
}: {
  io: LegacySpanInputOutput;
  canSee: boolean | null | undefined;
  toolSpanAudience: CategoryAudience;
  toolsAudience: CategoryAudience;
  redactions: Set<string>;
}): LegacySpanInputOutput {
  if (canSee !== true) {
    return { type: "text", value: "[REDACTED]" };
  }
  if (toolSpanAudience.hidden) {
    return { type: "text", value: redactedPlaceholder(toolSpanAudience.visibleTo) };
  }
  const value = withToolTurnsHidden(redactObject(io.value, redactions), toolsAudience);

  return { ...io, value } as LegacySpanInputOutput;
}

type AttributeProtections = CategoryProtections & Pick<Protections, "hiddenAttributes">;

interface SpanAttributeFacts {
  isToolCall: boolean;
  mayRepeatToolError: boolean;
}

const redactorsByProtections = new WeakMap<AttributeProtections, Map<string, AttributeRedactor>>();

/**
 * What this viewer may read of a span's attributes. The span reads and the facets both ask here,
 * so a key cannot be hidden on one and listed on the other. A read resolves its protections once
 * and asks per span, so each redactor is built once per protections and kept with them.
 */
export function createSpanAttributeRedactor({
  protections,
  ...facts
}: SpanAttributeFacts & { protections: AttributeProtections }): AttributeRedactor {
  const built = redactorsByProtections.get(protections) ?? new Map<string, AttributeRedactor>();
  redactorsByProtections.set(protections, built);
  const key = facts.isToolCall ? "tool-call" : `other:${String(facts.mayRepeatToolError)}`;
  const redactor = built.get(key) ?? buildSpanAttributeRedactor({ protections, ...facts });
  built.set(key, redactor);

  return redactor;
}

/**
 * A tool call keeps only the keys that carry no content; elsewhere its turns go, and its error
 * text where it may be.
 */
function buildSpanAttributeRedactor({
  protections,
  isToolCall,
  mayRepeatToolError,
}: SpanAttributeFacts & { protections: AttributeProtections }): AttributeRedactor {
  const rules = [
    ...(protections.hiddenAttributes ?? []),
    ...hiddenContentCategoryRules({ protections, contentKeyCatalog: CONTENT_KEY_CATALOG }),
  ];
  const tools = hiddenCategoryAudience({ protections, category: "tools" });
  if (!tools.hidden) return createAttributeRedactor({ hidden: rules });
  const { visibleTo } = tools;
  if (isToolCall) {
    return createAttributeRedactor({
      hidden: rules,
      onlyVisible: { isVisible: isToolSpanVisibleKey, visibleTo },
    });
  }
  const redact = createAttributeRedactor({
    hidden: [...rules, ...(mayRepeatToolError ? toolErrorRules(visibleTo) : [])],
  });

  return (attributes) => redact(hideAttributeToolTurns(attributes, redactedPlaceholder(visibleTo)));
}

const withNestedKeys = (keys: readonly string[]): string[] =>
  keys.flatMap((key) => [key, `${key}.*`]);

/** Captured input and output, and the addresses of their images, which a tool may have returned. */
const CAPTURED_IO_KEYS = [
  ...CONTENT_KEY_CATALOG.input,
  ...CONTENT_KEY_CATALOG.output,
  RESERVED_INPUT_MEDIA_REFS,
  RESERVED_OUTPUT_MEDIA_REFS,
];
const SPAN_TOOL_KEY_MATCHERS = compileAttributePatterns(
  withNestedKeys([...CAPTURED_IO_KEYS, ...TOOL_SPAN_CONTENT_KEYS]),
);
const EVENT_TOOL_KEY_MATCHERS = compileAttributePatterns(
  withNestedKeys([...CAPTURED_IO_KEYS, ...EVENT_CONTENT_KEYS]),
);

/** Any text: only whether the redactor leaves it alone matters. */
const PROBE = "probe";

/**
 * Whether this viewer may read an attribute's values without knowing which span or event they sit
 * on. Under a hidden tools category that withholds every key a span read hides by the key, and
 * the keys known to hold a tool's content; any other custom key stays readable.
 */
export function mayReadAttributeKey({
  key,
  isEventAttribute,
  protections,
}: {
  key: string;
  isEventAttribute: boolean;
  protections: AttributeProtections;
}): boolean {
  const redact = createSpanAttributeRedactor({
    protections,
    isToolCall: false,
    mayRepeatToolError: true,
  });
  if (redact({ [key]: PROBE })[key] !== PROBE) return false;
  if (!hiddenCategoryAudience({ protections, category: "tools" }).hidden) return true;
  const toolKeys = isEventAttribute ? EVENT_TOOL_KEY_MATCHERS : SPAN_TOOL_KEY_MATCHERS;

  return isToolSpanVisibleKey(key) || !matchesAnyAttributePattern(key, toolKeys);
}

/**
 * A span's error as the viewer may read it: where the text may repeat a tool's result only that
 * the span failed stays; elsewhere copies of hidden content are scrubbed from it.
 */
function protectSpanError(
  error: Span["error"],
  errorAudience: CategoryAudience,
  redactions: Set<string>,
): Span["error"] {
  if (!error) return error;
  if (errorAudience.hidden) {
    return { ...error, message: redactedPlaceholder(errorAudience.visibleTo), stacktrace: [] };
  }

  return redactObject(error, redactions);
}

/** A trace whose root span is a tool call shows that call's arguments and result as its own. */
function isRootToolCall(trace: Pick<Trace, "spans">): boolean {
  return (trace.spans ?? []).some((span) => !span.parent_id && isToolCallSpan(span));
}

/**
 * Which of a legacy trace's spans are tool calls, for redacting a correction to them; unknown when
 * it was read without its spans or some may be unread, so the caller fails closed.
 */
export function traceToolCallFacts(
  trace: Pick<Trace, "spans">,
):
  | { kind: "unknown" }
  | { kind: "known"; toolSpanIds: ReadonlySet<string>; rootIsToolCall: boolean } {
  const spans = trace.spans ?? [];
  if (mayHaveUnreadSpans({ spans, readLimit: MAX_SPANS_PER_TRACE })) return { kind: "unknown" };

  return {
    kind: "known",
    toolSpanIds: new Set(spans.filter(isToolCallSpan).map((span) => span.span_id)),
    rootIsToolCall: isRootToolCall(trace),
  };
}

/**
 * One span as this viewer may read it. `traceMayHoldToolCall` is {@link mayHoldToolCall} over the
 * whole trace; a read holding only some of its spans leaves it unset, which fails closed.
 */
export const applySpanProtections = ({
  span,
  protections,
  redactions,
  traceMayHoldToolCall = true,
}: {
  span: Span;
  protections: Protections;
  redactions: Set<string>;
  traceMayHoldToolCall?: boolean;
}): Span => {
  const toolsAudience = hiddenCategoryAudience({ protections, category: "tools" });
  const isToolCall = isToolCallSpan(span);
  const mayRepeatToolError = isToolCall || traceMayHoldToolCall;
  const toolSpanAudience = isToolCall ? toolsAudience : HIDDEN_FROM_NO_ONE;
  const transformedInput = !span.input
    ? span.input
    : protectSpanIo({
        io: span.input,
        canSee: protections.canSeeCapturedInput,
        toolSpanAudience,
        toolsAudience,
        redactions,
      });
  const transformedOutput = !span.output
    ? span.output
    : protectSpanIo({
        io: span.output,
        canSee: protections.canSeeCapturedOutput,
        toolSpanAudience,
        toolsAudience,
        redactions,
      });
  let transformedMetrics: SpanMetrics | null | undefined = span.metrics;

  // Redact cost if not allowed to see
  if (span.metrics) {
    const { cost, ...otherMetrics } = span.metrics;
    transformedMetrics = otherMetrics;

    if (protections.canSeeCosts === true) {
      transformedMetrics.cost = cost;
    }
  }

  // Scrub copies of hidden content first, then replace restricted and hidden-category params
  // whole with the audience placeholder (the matcher walks the unflattened nested paths). In
  // this order the scrub never rewrites a placeholder that shares a word with hidden content.
  const transformedParams = createSpanAttributeRedactor({
    protections,
    isToolCall,
    mayRepeatToolError,
  })(redactObject(span.params as Record<string, unknown> | null | undefined, redactions));

  const transformed = {
    ...span,
    input: transformedInput,
    output: transformedOutput,
    error: protectSpanError(
      span.error,
      mayRepeatToolError ? toolsAudience : HIDDEN_FROM_NO_ONE,
      redactions,
    ),
    metrics: transformedMetrics,
    params: transformedParams as Span["params"],
  };

  // Teaser-redact content of spans beyond the plan's visibility window
  if (
    protections.visibilityCutoffMs !== null &&
    protections.visibilityCutoffMs !== undefined &&
    span.timestamps.started_at < protections.visibilityCutoffMs
  ) {
    return redactSpanContent(transformed);
  }

  return transformed;
};

/**
 * Applies redaction protections to an event.
 * Redacts event_details when input is not visible, preserving event_type,
 * metrics, and timestamps.
 */
export function applyEventProtections(
  event: Event,
  protections: Protections,
  redactions: Set<string>,
): Event {
  if (protections.canSeeCapturedInput !== true) {
    return {
      ...event,
      event_details: Object.fromEntries(
        Object.keys(event.event_details).map((key) => [key, "[REDACTED]"]),
      ),
    };
  }

  const scrubbed = redactObject(event.event_details, redactions);
  const toolsAudience = hiddenCategoryAudience({ protections, category: "tools" });
  if (!toolsAudience.hidden) return { ...event, event_details: scrubbed };
  const { attributes } = hideEventToolTurns({
    event: { name: event.event_type, attributes: scrubbed },
    placeholder: redactedPlaceholder(toolsAudience.visibleTo),
    whole: false,
  });

  return { ...event, event_details: attributes };
}

/**
 * The derived trace events as this viewer may read them: blanked without content or past the
 * cutoff, else with evaluation content gated as the evaluation reads do and tool turns hidden as
 * the span-detail read does. `toolSpanIds` names the spans whose events are a tool call's.
 */
export const applyDerivedTraceEventProtections = (
  events: DerivedTraceEvent[],
  protections: Protections,
  { toolSpanIds = new Set() }: { toolSpanIds?: ReadonlySet<string> } = {},
): DerivedTraceEvent[] => {
  const contentVisible = protections.canSeeCapturedInput === true;
  const cutoffMs = protections.visibilityCutoffMs;
  const blank = (attrs: Record<string, string>): Record<string, string> =>
    Object.fromEntries(Object.keys(attrs).map((key) => [key, "[REDACTED]"]));
  const hideTools = traceEventToolTurnHider({ protections, toolSpanIds });
  const gateEvaluation = evaluationEventContentGate({ protections });

  return events.map((event) => {
    const beyondCutoff = cutoffMs != null && event.timestamp < cutoffMs;
    if (!contentVisible || beyondCutoff) {
      return { ...event, attributes: blank(event.attributes) };
    }
    const gated = gateEvaluation(event);

    return hideTools({
      ...gated,
      attributes:
        createAttributeRedactor({ hidden: protections.hiddenAttributes })(gated.attributes) ??
        gated.attributes,
    });
  });
};

/**
 * Hides a trace event's tool turns under a hidden tools category. The event row has no span type:
 * the caller names the tool spans, and an event named as a tool's is hidden on any other.
 */
function traceEventToolTurnHider({
  protections,
  toolSpanIds,
}: {
  protections: Protections;
  toolSpanIds: ReadonlySet<string>;
}): (event: DerivedTraceEvent) => DerivedTraceEvent {
  const audience = hiddenCategoryAudience({ protections, category: "tools" });
  if (!audience.hidden) return (event) => event;
  const placeholder = redactedPlaceholder(audience.visibleTo);

  return (event) =>
    hideEventToolTurns({ event, placeholder, whole: toolSpanIds.has(event.spanId) });
}

/**
 * Applies redaction protections to a legacy trace and its spans, returning the trace as this viewer
 * may read it. `rootSpanType` comes from the trace's summary, so a read without spans still knows a
 * tool-rooted trace.
 */
export function applyTraceProtections(
  trace: Trace,
  protections: Protections,
  facts: { rootSpanType?: string | null } = {},
): Trace {
  const redactions = collectTraceRedactions(trace, protections);
  const traceMayHoldToolCall = mayHoldToolCall({
    spans: trace.spans,
    readLimit: MAX_SPANS_PER_TRACE,
  });
  const content = protectedContent({
    trace,
    protections,
    redactions,
    rootSpanType: facts.rootSpanType,
  });
  const spans = trace.spans?.map((span) =>
    applySpanProtections({ span, protections, redactions, traceMayHoldToolCall }),
  );
  const transformed = {
    ...trace,
    ...content,
    metadata: protectedMetadata({
      metadata: trace.metadata,
      protections,
      mayRepeatToolError: traceMayHoldToolCall,
      shownContent: [
        content.input?.value,
        content.output?.value,
        ...(spans ?? []).flatMap((span) => [span.input, span.output, span.params]),
      ],
    }),
    metrics: protectedMetrics(trace, protections),
    error: protectedTraceError(trace, protections, redactions),
    spans,
    events: trace.events?.map((event) => applyEventProtections(event, protections, redactions)),
    // Which categories a drop policy stripped at ingestion, so the view can mark the absence.
    // Read from the span marker, which follows the data, rather than the project's current
    // settings, so an old trace is not mislabeled after a rule changes.
    ...(collectDroppedCategories(trace.spans).length > 0
      ? {
          privacy: {
            ...trace.privacy,
            droppedCategories: collectDroppedCategories(trace.spans),
          },
        }
      : {}),
  };

  // Spans were already age-checked and teased individually, so they are held out of the
  // trace-level teaser pass rather than teased twice; that pass stamps the redacted flag.
  if (
    protections.visibilityCutoffMs !== null &&
    protections.visibilityCutoffMs !== undefined &&
    trace.timestamps.started_at < protections.visibilityCutoffMs
  ) {
    const { spans: _spans, ...traceWithoutSpans } = transformed;

    return {
      ...redactTraceContent({ ...traceWithoutSpans, spans: [] }),
      spans,
    };
  }

  return transformed;
}

/**
 * Every string a viewer may not read, gathered from the trace's own content and its spans', so
 * that a value hidden in one place cannot come back through a field that is visible.
 */
function collectTraceRedactions(trace: Trace, protections: Protections): Set<string> {
  const redactions = new Set<string>([
    ...(!protections.canSeeCapturedInput ? extractRedactionsForObject(trace.input?.value) : []),
    ...(!protections.canSeeCapturedOutput ? extractRedactionsForObject(trace.output?.value) : []),
  ]);
  if (!trace.spans) {
    return redactions;
  }

  if (!protections.canSeeCapturedInput) {
    for (const value of extractRedactionsFromAllSpanInputs(trace.spans)) {
      redactions.add(value);
    }
  }

  if (!protections.canSeeCapturedOutput) {
    for (const value of extractRedactionsFromAllSpanOutputs(trace.spans)) {
      redactions.add(value);
    }
  }

  return redactions;
}

/** The content fields: each dropped when its category is hidden, redacted when it is not. */
function protectedContent({
  trace,
  protections,
  redactions,
  rootSpanType,
}: {
  trace: Trace;
  protections: Protections;
  redactions: Set<string>;
  rootSpanType: string | null | undefined;
}): Pick<Trace, "input" | "output"> {
  const toolsAudience = hiddenCategoryAudience({ protections, category: "tools" });
  if (toolsAudience.hidden && (rootSpanType === "tool" || isRootToolCall(trace))) {
    const value = redactedPlaceholder(toolsAudience.visibleTo);
    return {
      input: trace.input && (protections.canSeeCapturedInput === true ? { value } : void 0),
      output: trace.output && (protections.canSeeCapturedOutput === true ? { value } : void 0),
    };
  }
  const visible = <T>(value: T): T =>
    withToolTurnsHidden(redactObject(value, redactions), toolsAudience);

  return {
    input:
      trace.input && (protections.canSeeCapturedInput === true ? visible(trace.input) : void 0),
    output:
      trace.output && (protections.canSeeCapturedOutput === true ? visible(trace.output) : void 0),
  };
}

/** The trace's metadata under the same rules as the attributes the V2 header reads it from. */
function protectedMetadata({
  mayRepeatToolError,
  ...refs
}: Parameters<typeof metadataWithShownMediaRefs>[0] & {
  mayRepeatToolError: boolean;
}): Trace["metadata"] {
  const redact = createSpanAttributeRedactor({
    protections: refs.protections,
    isToolCall: false,
    mayRepeatToolError,
  });

  return redact(metadataWithShownMediaRefs(refs));
}

/**
 * The trace's metadata without the refs to media this viewer may not see. The stored-file address
 * in a ref can be fetched on its own, so a hidden side loses its refs, and under a hidden tools
 * category a ref stays only where the shown content still holds it.
 */
function metadataWithShownMediaRefs({
  metadata,
  protections,
  shownContent,
}: {
  metadata: Trace["metadata"];
  protections: Protections;
  shownContent: readonly unknown[];
}): Trace["metadata"] {
  const toolsHidden = hiddenCategoryAudience({ protections, category: "tools" }).hidden;
  const next: Trace["metadata"] = { ...metadata };
  let changed = false;
  for (const [key, canSee] of [
    [RESERVED_INPUT_MEDIA_REFS, protections.canSeeCapturedInput],
    [RESERVED_OUTPUT_MEDIA_REFS, protections.canSeeCapturedOutput],
  ] as const) {
    const serialized = next[key];
    if (typeof serialized !== "string" || (canSee === true && !toolsHidden)) continue;
    const kept =
      canSee === true
        ? findSerializedMediaRefsShownIn({ serialized, shownUrls: storedFileUrlsIn(shownContent) })
        : undefined;
    changed = true;
    if (kept === undefined) delete next[key];
    else next[key] = kept;
  }

  return changed ? next : metadata;
}

/**
 * The trace's error: it is copied from the first span that failed, so while the tools category
 * is hidden its text goes unless the trace has no tool call. Unread spans fail closed.
 */
function protectedTraceError(
  trace: Trace,
  protections: Protections,
  redactions: Set<string>,
): Trace["error"] {
  if (!trace.error) return trace.error;
  const toolsAudience = hiddenCategoryAudience({ protections, category: "tools" });
  const { spans } = trace;
  if (toolsAudience.hidden && mayHoldToolCall({ spans, readLimit: MAX_SPANS_PER_TRACE })) {
    return {
      ...trace.error,
      message: redactedPlaceholder(toolsAudience.visibleTo),
      stacktrace: [],
    };
  }

  return redactObject(trace.error, redactions);
}

/** The trace's metrics, with cost present only for a viewer who may read costs. */
function protectedMetrics(trace: Trace, protections: Protections): Trace["metrics"] {
  if (!trace.metrics) {
    return trace.metrics;
  }

  const { total_cost, ...otherMetrics } = trace.metrics;

  return protections.canSeeCosts === true ? { ...otherMetrics, total_cost } : otherMetrics;
}
