import { CONTENT_KEY_CATALOG, PRIVACY_DROPPED_MARKER_ATTR } from "@langwatch/data-privacy-contract";
import type {
  Protections,
  DerivedTraceEvent,
  Event,
  Span,
  LegacySpanInputOutput,
  SpanMetrics,
  Trace,
} from "@langwatch/trace-contract";
import {
  chatMessageSchema,
  chatRichContentSchema,
  parsePythonInsideJson,
  spanInputOutputSchema,
} from "@langwatch/trace-contract";
import { z } from "zod";

import {
  createAttributeRedactor,
  hiddenContentCategoryRules,
} from "../../../rules/trace-attribute-redaction.rules.ts";
import { isNestedTooDeep, MAX_CONTENT_DEPTH } from "../../../rules/trace-content-depth.rules.ts";
import { createQuoteMatcher } from "../../../rules/trace-quote-matcher.rules.ts";
import { redactSpanContent, redactTraceContent } from "./trace-visibility-teaser.rules.ts";

// Stable display order for the content categories a drop policy can strip, so
// the trace-view marker always lists them the same way ("input, output").
const DROP_CATEGORY_ORDER = ["input", "output", "system", "tools"];

/**
 * Reads the drop marker `stripOtlpSpanContent` stamps on a span under a `drop` privacy policy,
 * listing the content categories it removed. The span mapper unflattens dotted keys, so
 * `langwatch.privacy.dropped` arrives at the matching nested path inside `span.params`.
 */
function readSpanDropMarker(span: Span): string[] {
  let node: unknown = span.params;
  for (const key of PRIVACY_DROPPED_MARKER_ATTR.split(".")) {
    if (typeof node !== "object" || node === null) {
      return [];
    }

    node = (node as Record<string, unknown>)[key];
  }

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
export const MIN_CONTAINED_REDACTION_LENGTH = 8;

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

/** What a string encodes as JSON, or the object it holds as a Python repr; undefined for text. */
function decodeString(value: string): unknown {
  try {
    return JSON.parse(value) as unknown;
  } catch {
    // Try parsing as Python repr - only if it looks like an object
  }
  try {
    const parsed: unknown = parsePythonInsideJson({ value }).value;

    return typeof parsed === "object" && parsed !== null ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/** A node's own redactions, and the values in it still to be read. */
function readContentNode(
  node: unknown,
  longNumbers: boolean,
): { texts: string[]; children: unknown[] } {
  const numberTexts = (text: string) =>
    longNumbers && text.length >= MIN_CONTAINED_REDACTION_LENGTH ? [text] : [];

  if (typeof node === "number") return { texts: numberTexts(String(node)), children: [] };
  if (Array.isArray(node)) return { texts: [], children: node };
  if (typeof node === "object" && node !== null) {
    const children = Object.entries(node)
      .filter(([key, value]) => !isStructuralValue(key, value))
      .map(([, value]): unknown => value);

    return { texts: [], children };
  }
  if (typeof node !== "string") return { texts: [], children: [] };

  const decoded = decodeString(node);
  if (decoded === undefined) return { texts: contentStrings(node), children: [] };
  // The digits as written: a number longer than a double holds loses its last ones when parsed.
  if (typeof decoded === "number") return { texts: numberTexts(node.trim()), children: [] };

  return { texts: [], children: [decoded] };
}

/**
 * Every string value in an object, at any depth, to redact out of the fields that are visible.
 * Blank strings and the shape words under `role`/`type` carry no content and are skipped; numbers
 * are too, unless `longNumbers` asks for those as long as an identifier.
 */
export function extractRedactionsForObject(
  object: unknown,
  { longNumbers = false }: { longNumbers?: boolean } = {},
): string[] {
  const redactions: string[] = [];
  const pending: unknown[] = [object];
  while (pending.length > 0) {
    const { texts, children } = readContentNode(pending.pop(), longNumbers);
    for (const text of texts) redactions.push(text);
    for (let index = children.length - 1; index >= 0; index -= 1) pending.push(children[index]);
  }

  return redactions;
}

interface RedactionMatchers {
  carriesLong: (value: string) => boolean;
  short: RegExp[];
}

const matchersByRedactions = new WeakMap<Set<string>, RedactionMatchers>();

function compileMatchers(redactions: Iterable<string>): RedactionMatchers {
  const long: string[] = [];
  const short: RegExp[] = [];
  for (const redaction of redactions) {
    // Only a short string in a word-boundary script is matched as a whole word.
    if (
      redaction.length >= MIN_CONTAINED_REDACTION_LENGTH ||
      !BOUNDARY_SCRIPT_ONLY.test(redaction)
    ) {
      long.push(redaction);
      continue;
    }
    const escaped = redaction.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    short.push(new RegExp(`(?<!${WORD_CHAR})${escaped}(?!${WORD_CHAR})`, "u"));
  }

  return { carriesLong: createQuoteMatcher(long), short };
}

/** The redaction set split by how each string is matched, compiled once per set. */
function matchersFor(redactions: Set<string>): RedactionMatchers {
  const cached = matchersByRedactions.get(redactions);
  if (cached) return cached;

  const matchers = compileMatchers(redactions);
  matchersByRedactions.set(redactions, matchers);

  return matchers;
}

/**
 * A redaction set where a `quoted` string redacts any value that carries it, and an `exact` one
 * only a value equal to it: a word such as "ok" says nothing about where the text came from.
 */
export function createRedactions({
  quoted,
  exact,
}: {
  quoted: Iterable<string>;
  exact: Iterable<string>;
}): Set<string> {
  const quotedStrings = new Set(quoted);
  const redactions = new Set([...quotedStrings, ...exact]);
  matchersByRedactions.set(redactions, compileMatchers(quotedStrings));

  return redactions;
}

/**
 * Whether a string carries hidden content: it is one of the hidden strings, quotes a long one
 * anywhere, or holds a short one as a whole word.
 */
function carriesRedaction(value: string, redactions: Set<string>): boolean {
  if (redactions.has(value)) return true;
  const { carriesLong, short } = matchersFor(redactions);

  return carriesLong(value) || short.some((pattern) => pattern.test(value));
}

/** The object, array or string a value encodes as JSON or as a Python repr, if it does. */
function parseEncodedValue(value: string): object | string | undefined {
  const decoded = decodeString(value);
  if (typeof decoded === "string") return decoded;

  return typeof decoded === "object" && decoded !== null ? decoded : undefined;
}

/** Whether any text in a value carries hidden content, however deep it sits. */
function carriesRedactionInside(value: unknown, redactions: Set<string>): boolean {
  return extractRedactionsForObject(value, { longNumbers: true }).some((text) =>
    carriesRedaction(text, redactions),
  );
}

interface NestedValue<T> {
  value: T;
  redactions: Set<string>;
  depth: number;
}

/**
 * A string value, redacted: nested strings are reached individually, a plain string is replaced
 * wholesale. Text that carries nothing hidden is answered as stored, not respaced by re-encoding.
 */
function redactString({ value, redactions, depth }: NestedValue<string>): string {
  const isCarrier = carriesRedaction(value, redactions);
  const parsed = parseEncodedValue(value);
  if (parsed === undefined) {
    return isCarrier ? "[REDACTED]" : value;
  }
  if (isNestedTooDeep(parsed)) {
    return isCarrier || carriesRedactionInside(parsed, redactions) ? "[REDACTED]" : value;
  }
  const redacted = JSON.stringify(redactNested({ value: parsed, redactions, depth }));

  return !isCarrier && redacted === JSON.stringify(parsed) ? value : redacted;
}

/** A number, redacted when it is as long as an identifier and hidden as one. */
function redactNumber(value: number, redactions: Set<string>): unknown {
  const text = String(value);
  if (text.length < MIN_CONTAINED_REDACTION_LENGTH) return value;

  return carriesRedaction(text, redactions) ? "[REDACTED]" : value;
}

function redactNested({ value, redactions, depth }: NestedValue<unknown>): unknown {
  if (typeof value === "string") return redactString({ value, redactions, depth });
  if (typeof value === "number") return redactNumber(value, redactions);
  if (typeof value !== "object" || value === null) return value;
  if (depth >= MAX_CONTENT_DEPTH) {
    return carriesRedactionInside(value, redactions) ? "[REDACTED]" : value;
  }

  const redactChild = (child: unknown) =>
    redactNested({ value: child, redactions, depth: depth + 1 });
  if (Array.isArray(value)) return value.map((item) => redactChild(item));

  return Object.fromEntries(
    Object.entries(value).map(([key, child]) => [
      key,
      isStructuralValue(key, child) ? child : redactChild(child),
    ]),
  );
}

/** Redacts sensitive values from an object; past the depth bound, a part is redacted whole. */
export const redactObject = <T>(object: T, redactions: Set<string>): T =>
  redactions.size === 0 ? object : (redactNested({ value: object, redactions, depth: 0 }) as T);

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

// Static arrow property — see redactObject above for why.
export const applySpanProtections = (
  span: Span,
  protections: Protections,
  redactions: Set<string>,
): Span => {
  let transformedInput: LegacySpanInputOutput | null | undefined = span.input;
  let transformedOutput: LegacySpanInputOutput | null | undefined = span.output;
  let transformedMetrics: SpanMetrics | null | undefined = span.metrics;

  // Redact input if not allowed to see
  if (span.input) {
    if (protections.canSeeCapturedInput !== true) {
      transformedInput = { type: "text", value: "[REDACTED]" };
    } else {
      // Create a new object with redacted value
      const redactedValue = redactObject(span.input.value, redactions);
      transformedInput = {
        ...span.input,
        value: redactedValue,
      } as LegacySpanInputOutput;
    }
  }

  // Redact output if not allowed to see
  if (span.output) {
    if (protections.canSeeCapturedOutput !== true) {
      transformedOutput = { type: "text", value: "[REDACTED]" };
    } else {
      // Create a new object with redacted value
      const redactedValue = redactObject(span.output.value, redactions);
      transformedOutput = {
        ...span.output,
        value: redactedValue,
      } as LegacySpanInputOutput;
    }
  }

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
  const transformedParams = createAttributeRedactor({
    hidden: [
      ...(protections.hiddenAttributes ?? []),
      ...hiddenContentCategoryRules({ protections, contentKeyCatalog: CONTENT_KEY_CATALOG }),
    ],
  })(redactObject(span.params as Record<string, unknown> | null | undefined, redactions));

  const transformed = {
    ...span,
    input: transformedInput,
    output: transformedOutput,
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

  return {
    ...event,
    event_details: redactObject(event.event_details, redactions),
  };
}

/**
 * Applies redaction protections to the derived trace events, blanking
 * attributes for a viewer who can't read content or is past the
 * visibility cutoff. Static arrow property — see redactObject above.
 */
export const applyDerivedTraceEventProtections = (
  events: DerivedTraceEvent[],
  protections: Protections,
): DerivedTraceEvent[] => {
  const contentVisible = protections.canSeeCapturedInput === true;
  const cutoffMs = protections.visibilityCutoffMs;
  const blank = (attrs: Record<string, string>): Record<string, string> =>
    Object.fromEntries(Object.keys(attrs).map((key) => [key, "[REDACTED]"]));

  return events.map((event) => {
    const beyondCutoff = cutoffMs != null && event.timestamp < cutoffMs;
    if (!contentVisible || beyondCutoff) {
      return { ...event, attributes: blank(event.attributes) };
    }

    return {
      ...event,
      attributes:
        createAttributeRedactor({ hidden: protections.hiddenAttributes })(event.attributes) ??
        event.attributes,
    };
  });
};

/**
 * Applies redaction protections to a trace and its spans, returning the trace as this viewer may
 * read it.
 */
export function applyTraceProtections(trace: Trace, protections: Protections): Trace {
  const redactions = collectTraceRedactions(trace, protections);
  const transformed = {
    ...trace,
    ...protectedContent(trace, protections, redactions),
    metrics: protectedMetrics(trace, protections),
    spans: trace.spans?.map((span) => applySpanProtections(span, protections, redactions)),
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
    const { spans, ...traceWithoutSpans } = transformed;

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
function protectedContent(
  trace: Trace,
  protections: Protections,
  redactions: Set<string>,
): Pick<Trace, "input" | "output"> {
  return {
    input:
      trace.input &&
      (protections.canSeeCapturedInput === true ? redactObject(trace.input, redactions) : void 0),
    output:
      trace.output &&
      (protections.canSeeCapturedOutput === true ? redactObject(trace.output, redactions) : void 0),
  };
}

/** The trace's metrics, with cost present only for a viewer who may read costs. */
function protectedMetrics(trace: Trace, protections: Protections): Trace["metrics"] {
  if (!trace.metrics) {
    return trace.metrics;
  }

  const { total_cost, ...otherMetrics } = trace.metrics;

  return protections.canSeeCosts === true ? { ...otherMetrics, total_cost } : otherMetrics;
}
