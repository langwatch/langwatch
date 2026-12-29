import { CONTENT_KEY_CATALOG, PRIVACY_DROPPED_MARKER_ATTR } from "@langwatch/data-privacy-contract";
import type {
  Protections,
  DerivedTraceEvent,
  Event,
  RAGChunk,
  Span,
  LegacySpanInputOutput,
  SpanMetrics,
  Trace,
} from "@langwatch/trace-contract";
import {
  chatMessageSchema,
  chatRichContentSchema,
  parsePythonInsideJson,
  RESERVED_INPUT_MEDIA_REFS,
  RESERVED_OUTPUT_MEDIA_REFS,
  reservedTraceMetadataSchema,
  spanInputOutputSchema,
} from "@langwatch/trace-contract";
import { z } from "zod";

import {
  type AttributeRedactor,
  type CategoryProtections,
  createAttributeRedactor,
  type HiddenAttributeRule,
  hiddenCategoryAudience,
  hiddenContentCategoryRules,
  isKnownSafeAttribute,
  redactedPlaceholder,
} from "../../../rules/trace-attribute-redaction.rules.ts";
import { MAX_SPANS_PER_TRACE } from "../../../rules/trace-span-read-limits.rules.ts";
import { declaresToolStep, keepToolMark } from "../../../rules/trace-tool-step.rules.ts";
import { openMixedTurns } from "../../claude-code/rules/claude-code-mixed-turn.rules.ts";
import { RESERVED_ATTRIBUTE_MAPPINGS } from "../../legacy/rules/legacy-summary-attributes.rules.ts";
import {
  type EvaluationEventGate,
  evaluationEventContentGate,
} from "./trace-evaluation-event-redaction.rules.ts";
import {
  findSerializedMediaRefsShownIn,
  storedFileUrlsIn,
} from "./trace-media-ref-redaction.rules.ts";
import {
  hideAttributeToolTurns,
  hideToolTurns,
  type TextPlace,
} from "./trace-tool-turn-redaction.rules.ts";
import { MAX_DEPTH } from "./trace-tool-turn-shapes.rules.ts";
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

/** The strings and containers directly inside a value that can carry content, in order. */
function contentChildren(node: object): unknown[] {
  return Object.entries(node)
    .filter(([key, value]) => !isStructuralValue(key, value))
    .map(([, value]) => value as unknown);
}

/**
 * Every string value in an object, so that when input and output are not visible they can be
 * redacted out of the fields that are. Blank strings and the shape words under `role`/`type`
 * are skipped. A loop, so no text is nested too deep to be found.
 */
export function extractRedactionsForObject(object: unknown): string[] {
  const found: string[] = [];
  const pending: unknown[] = [object];
  while (pending.length > 0) {
    const node = pending.pop();
    if (typeof node === "string") {
      const decoded = decodedText(node);
      if (decoded === node) found.push(...contentStrings(node));
      else pending.push(decoded);
    } else if (typeof node === "object" && node !== null) {
      for (const child of contentChildren(node).toReversed()) pending.push(child);
    }
  }

  return found;
}

interface RedactionMatchers {
  long: string[];
  /** Short strings of word characters alone, found by looking up a value's words. */
  words: Set<string>;
  short: RegExp[];
}

const ONE_WORD = new RegExp(`^${WORD_CHAR}+$`, "u");
const WORDS = new RegExp(`${WORD_CHAR}+`, "gu");

const matchersByRedactions = new WeakMap<Set<string>, RedactionMatchers>();

/** The redaction set split by how each string is matched, compiled once per set. */
function matchersFor(redactions: Set<string>): RedactionMatchers {
  const cached = matchersByRedactions.get(redactions);
  if (cached) return cached;

  const matchers: RedactionMatchers = { long: [], words: new Set(), short: [] };
  for (const redaction of redactions) {
    // Only a short string in a word-boundary script is matched as a whole word.
    if (
      redaction.length >= MIN_CONTAINED_REDACTION_LENGTH ||
      !BOUNDARY_SCRIPT_ONLY.test(redaction)
    ) {
      matchers.long.push(redaction);
      continue;
    }
    if (ONE_WORD.test(redaction)) {
      matchers.words.add(redaction);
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
  const { long, words, short } = matchersFor(redactions);

  return (
    long.some((redaction) => value.includes(redaction)) ||
    (words.size > 0 && (value.match(WORDS) ?? []).some((word) => words.has(word))) ||
    short.some((pattern) => pattern.test(value))
  );
}

/**
 * A string value, redacted: parsed as JSON or Python repr so nested strings are
 * reached individually, and replaced wholesale when it merely contains a secret.
 */
function redactString(value: string, redactions: Set<string>, depth: number): string {
  try {
    const json = JSON.parse(value) as unknown;

    return JSON.stringify(redactObject(json, redactions, depth + 1));
  } catch {
    return redactUnparsedString(value, redactions, depth);
  }
}

/** A string that is not JSON: redacted as a Python repr when it is one, else wholesale. */
function redactUnparsedString(value: string, redactions: Set<string>, depth: number): string {
  try {
    const parsed = parsePythonInsideJson({ value });
    const isObject = typeof parsed.value === "object" && parsed.value !== null;
    if (isObject) {
      return JSON.stringify(redactObject(parsed.value, redactions, depth + 1));
    }
  } catch {
    // Not valid Python repr either
  }

  return carriesRedaction(value, redactions) ? "[REDACTED]" : value;
}

/** Redacts sensitive values from an object; a part nested too deep to check is redacted whole. */
export const redactObject = <T>(object: T, redactions: Set<string>, depth = 0): T => {
  if (redactions.size === 0) {
    return object;
  }

  if (typeof object === "string") {
    return redactString(object, redactions, depth) as T;
  }

  if (isTooDeep({ value: object, depth })) return "[REDACTED]" as T;

  if (Array.isArray(object)) {
    return object.map((item) => redactObject(item, redactions, depth + 1)) as T;
  }

  if (typeof object === "object" && object !== null) {
    return Object.fromEntries(
      Object.entries(object).map(([key, value]) => [
        key,
        redactObject(value, redactions, depth + 1),
      ]),
    ) as T;
  }

  return object;
};

/**
 * A value with the copies of hidden content in it redacted as {@link redactObject} does, and every
 * part holding none handed back as it is: a save tells a hidden part by its changed reference.
 */
export function redactCopies<T>({
  value,
  redactions,
  depth = 0,
}: {
  value: T;
  redactions: Set<string>;
  depth?: number;
}): T {
  if (redactions.size === 0 || !carriesRedactionAnywhere(value, redactions, depth)) return value;
  if (typeof value !== "object" || value === null) return redactObject(value, redactions, depth);
  if (isTooDeep({ value, depth })) return "[REDACTED]" as T;
  const redacted = (item: unknown) => redactCopies({ value: item, redactions, depth: depth + 1 });
  if (Array.isArray(value)) return value.map(redacted) as T;

  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, redacted(item)])) as T;
}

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
 * A span whose input and output are a tool call's arguments and result, whatever its type: a `tool`
 * span or a phase of one, or one whose attributes say so ({@link declaresToolStep}). Its name says
 * nothing else: an agent can be called "tool-router".
 */
export function isToolCallSpan(span: ToolCallCandidate): boolean {
  return (
    span.type === "tool" || TOOL_SPAN_NAME.test(span.name ?? "") || declaresToolStep(span.params)
  );
}

type CategoryAudience = ReturnType<typeof hiddenCategoryAudience>;

/**
 * One side of a span's captured content as the viewer may read it: hidden by its own category,
 * hidden whole on a tool-call span or but for its known safe text elsewhere while the tools
 * category is hidden, and scrubbed of content hidden elsewhere.
 */
function protectSpanIo({
  io,
  canSee,
  isToolCall,
  isModelStep,
  toolsAudience,
  redactions,
}: {
  io: LegacySpanInputOutput;
  canSee: boolean | null | undefined;
  isToolCall: boolean;
  isModelStep: boolean;
  toolsAudience: CategoryAudience;
  redactions: Set<string>;
}): LegacySpanInputOutput {
  if (canSee !== true) {
    return { type: "text", value: "[REDACTED]" };
  }
  const opened = openMixedTurns({ io, showsToolCalls: !toolsAudience.hidden });
  const value = redactObject(opened.value, redactions);
  const scrubbed = { ...opened, value } as LegacySpanInputOutput;
  if (!toolsAudience.hidden) return scrubbed;
  const placeholder = redactedPlaceholder(toolsAudience.visibleTo);
  if (isToolCall || scrubbed.value == null) return { type: "text", value: placeholder };

  return hideToolTurns({
    value: scrubbed,
    placeholder,
    place: "value",
    isModelStep,
  }) as LegacySpanInputOutput;
}

/** A retrieved chunk under a hidden tools category: its plain text, unless a tool retrieved it. */
function protectRagChunk({
  chunk,
  isToolCall,
  placeholder,
}: {
  chunk: RAGChunk;
  isToolCall: boolean;
  placeholder: string;
}): RAGChunk {
  const isText = typeof chunk.content === "string" && !isToolCall;

  return {
    document_id: chunk.document_id && placeholder,
    chunk_id: chunk.chunk_id && placeholder,
    content: isText
      ? (hideToolTurns({ value: chunk.content, placeholder, place: "words" }) as string)
      : placeholder,
  };
}

type AttributeProtections = CategoryProtections & Pick<Protections, "hiddenAttributes">;

/** Every rule that hides an attribute from this viewer by its key, each with its own audience. */
function hiddenAttributeRules(protections: AttributeProtections): HiddenAttributeRule[] {
  return [
    ...(protections.hiddenAttributes ?? []),
    ...hiddenContentCategoryRules({ protections, contentKeyCatalog: CONTENT_KEY_CATALOG }),
  ];
}

/** Where the text of a captured conversation sits, by the attribute that carries it. */
const PLACE_BY_ATTRIBUTE: ReadonlyMap<string, TextPlace> = new Map([
  ...[...CONTENT_KEY_CATALOG.input, ...CONTENT_KEY_CATALOG.output].map(
    (key): [string, TextPlace] => [key, "value"],
  ),
  ...CONTENT_KEY_CATALOG.system.map((key): [string, TextPlace] => [key, "content"]),
]);

const redactorsByProtections = new WeakMap<AttributeProtections, Map<string, AttributeRedactor>>();

/**
 * What this viewer may read of attributes, for the reads and the facets alike, so a key cannot be
 * hidden on one and listed on the other. `showsMessages` only for a span that is no tool call, as
 * nothing else says whose words a value holds; `isModelStep` only for a model's. Built once each.
 */
export function createSpanAttributeRedactor({
  protections,
  showsMessages,
  isModelStep = false,
}: {
  protections: AttributeProtections;
  showsMessages: boolean;
  isModelStep?: boolean;
}): AttributeRedactor {
  const built = redactorsByProtections.get(protections) ?? new Map<string, AttributeRedactor>();
  redactorsByProtections.set(protections, built);
  const reading = `${showsMessages}:${isModelStep}`;
  const redactor =
    built.get(reading) ?? buildSpanAttributeRedactor({ protections, showsMessages, isModelStep });
  built.set(reading, redactor);

  return redactor;
}

/** Under a hidden tools category only known safe keys and texts stay; the rules go on top. */
function buildSpanAttributeRedactor({
  protections,
  showsMessages,
  isModelStep,
}: {
  protections: AttributeProtections;
  showsMessages: boolean;
  isModelStep: boolean;
}): AttributeRedactor {
  const redact = createAttributeRedactor({ hidden: hiddenAttributeRules(protections) });
  const tools = hiddenCategoryAudience({ protections, category: "tools" });
  if (!tools.hidden) return redact;
  const door = {
    placeholder: redactedPlaceholder(tools.visibleTo),
    isVisible: isKnownSafeAttribute,
    isModelStep,
    ...(showsMessages
      ? { placeOf: (path: string): TextPlace => PLACE_BY_ATTRIBUTE.get(path) ?? "data" }
      : {}),
  };

  return (attributes) => redact(hideAttributeToolTurns({ attributes, ...door }));
}

/** Any text: a key read only for some of its values hides it, as its other values are withheld. */
const PROBE = "probe";

/**
 * Whether this viewer may read an attribute's values without knowing which span or event they sit
 * on. Under a hidden tools category only a known safe key is, and on an event only while captured
 * input is visible, since the event reads are blanked without it.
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
  const redact = createSpanAttributeRedactor({ protections, showsMessages: false });
  if (redact({ [key]: PROBE })[key] !== PROBE) return false;
  const tools = hiddenCategoryAudience({ protections, category: "tools" });

  return !tools.hidden || !isEventAttribute || protections.canSeeCapturedInput === true;
}

/**
 * An error as the viewer may read it: while tool calls are hidden only that it failed, since its
 * text may repeat a tool's result; otherwise copies of hidden content are scrubbed from it.
 */
function protectError(
  error: Span["error"],
  toolsAudience: CategoryAudience,
  redactions: Set<string>,
): Span["error"] {
  if (!error || !toolsAudience.hidden) return error && redactObject(error, redactions);

  return { ...error, message: redactedPlaceholder(toolsAudience.visibleTo), stacktrace: [] };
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
  if (spans.length === 0 || spans.length >= MAX_SPANS_PER_TRACE) return { kind: "unknown" };

  return {
    kind: "known",
    toolSpanIds: new Set(spans.filter(isToolCallSpan).map((span) => span.span_id)),
    rootIsToolCall: isRootToolCall(trace),
  };
}

/** One span as this viewer may read it. */
export const applySpanProtections = ({
  span,
  protections,
  redactions,
}: {
  span: Span;
  protections: Protections;
  redactions: Set<string>;
}): Span => {
  const toolsAudience = hiddenCategoryAudience({ protections, category: "tools" });
  const isToolCall = isToolCallSpan(span);
  const isModelStep = span.type === "llm";
  const transformedInput = !span.input
    ? span.input
    : protectSpanIo({
        io: span.input,
        canSee: protections.canSeeCapturedInput,
        isToolCall,
        isModelStep,
        toolsAudience,
        redactions,
      });
  const transformedOutput = !span.output
    ? span.output
    : protectSpanIo({
        io: span.output,
        canSee: protections.canSeeCapturedOutput,
        isToolCall,
        isModelStep,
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
    showsMessages: !isToolCall,
    isModelStep,
  })(redactObject(span.params as Record<string, unknown> | null | undefined, redactions));

  const transformed = {
    ...span,
    ...(toolsAudience.hidden && "contexts" in span
      ? {
          contexts: span.contexts.map((chunk) =>
            protectRagChunk({
              chunk,
              isToolCall,
              placeholder: redactedPlaceholder(toolsAudience.visibleTo),
            }),
          ),
        }
      : {}),
    input: transformedInput,
    output: transformedOutput,
    error: protectError(span.error, toolsAudience, redactions),
    metrics: transformedMetrics,
    // A join can bring this span back to be protected again, its attributes already hidden.
    params: keepToolMark({ from: span.params, to: transformedParams }) as Span["params"],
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

/** The event the feedback API records, and the only votes one can hold. */
const FEEDBACK_EVENT = "thumbs_up_down";
const FEEDBACK_VOTES: ReadonlySet<unknown> = new Set([-1, 0, 1, "-1", "0", "1"]);
/** A read of one event names the vote bare, the trace's timeline as it is stored. */
const FEEDBACK_VOTE_KEYS: ReadonlySet<string> = new Set(["vote", "event.metrics.vote"]);

/** The votes among a feedback event's values; any other number on an event can be content. */
function feedbackVotesOf<V>({
  eventName,
  values,
}: {
  eventName: string | undefined;
  values: Record<string, V>;
}): Record<string, V> {
  if (eventName !== FEEDBACK_EVENT) return {};

  return Object.fromEntries(
    Object.entries(values).filter(
      ([key, value]) => FEEDBACK_VOTE_KEYS.has(key) && FEEDBACK_VOTES.has(value),
    ),
  );
}

/**
 * Applies redaction protections to an event, preserving event_type and timestamps. Redacts
 * event_details when input is not visible; a hidden tools category leaves only a feedback vote
 * of the metrics, which have no text to hold a placeholder.
 */
export function applyEventProtections(
  event: Event,
  protections: Protections,
  redactions: Set<string>,
): Event {
  const toolsAudience = hiddenCategoryAudience({ protections, category: "tools" });
  const metrics = toolsAudience.hidden
    ? feedbackVotesOf({ eventName: event.event_type, values: event.metrics })
    : event.metrics;
  if (protections.canSeeCapturedInput !== true) {
    return {
      ...event,
      metrics,
      event_details: Object.fromEntries(
        Object.keys(event.event_details).map((key) => [key, "[REDACTED]"]),
      ),
    };
  }

  const scrubbed = redactObject(event.event_details, redactions);
  if (!toolsAudience.hidden) return { ...event, event_details: scrubbed };
  const placeholder = redactedPlaceholder(toolsAudience.visibleTo);

  return {
    ...event,
    metrics,
    event_details: hideAttributeToolTurns({
      attributes: scrubbed,
      placeholder,
      isVisible: isKnownSafeAttribute,
    }),
  };
}

/**
 * Hides a span event's content: an evaluation's as the evaluation reads do, and under a hidden
 * tools category every other value but those of known safe keys and a feedback event's vote.
 */
export function spanEventContentGate({
  protections,
}: {
  protections: Protections;
}): EvaluationEventGate {
  const gateEvaluation = evaluationEventContentGate({ protections });
  const tools = hiddenCategoryAudience({ protections, category: "tools" });
  if (!tools.hidden) return gateEvaluation;
  const redact = createSpanAttributeRedactor({ protections, showsMessages: false });

  return (event) => {
    const gated = gateEvaluation(event);
    if (!gated.attributes) return gated;
    if (gated !== event) {
      // An evaluation's own gate keeps its error type as sent, which can be any text.
      const type = gated.attributes["error.type"];
      if (type === undefined || isKnownSafeAttribute({ path: "error.type", value: type })) {
        return gated;
      }
      const placeholder = redactedPlaceholder(tools.visibleTo);

      return {
        ...gated,
        attributes: { ...gated.attributes, "error.type": placeholder },
      } as typeof event;
    }
    const attributes = {
      ...redact(gated.attributes),
      ...feedbackVotesOf({ eventName: gated.name, values: gated.attributes }),
    };

    return { ...event, attributes } as typeof event;
  };
}

/**
 * The derived trace events as this viewer may read them: blanked without content or past the
 * cutoff, else each through {@link spanEventContentGate} and the viewer's restrict rules.
 */
export const applyDerivedTraceEventProtections = (
  events: DerivedTraceEvent[],
  protections: Protections,
): DerivedTraceEvent[] => {
  const contentVisible = protections.canSeeCapturedInput === true;
  const cutoffMs = protections.visibilityCutoffMs;
  const blank = (attrs: Record<string, string>): Record<string, string> =>
    Object.fromEntries(Object.keys(attrs).map((key) => [key, "[REDACTED]"]));
  const gate = spanEventContentGate({ protections });

  return events.map((event) => {
    const beyondCutoff = cutoffMs != null && event.timestamp < cutoffMs;
    if (!contentVisible || beyondCutoff) {
      return { ...event, attributes: blank(event.attributes) };
    }
    const gated = gate(event);

    return {
      ...gated,
      attributes:
        createAttributeRedactor({ hidden: protections.hiddenAttributes })(gated.attributes) ??
        gated.attributes,
    };
  });
};

/**
 * Whether the trace timeline shows this viewer a value recorded on an event of this name: asked of
 * the timeline itself, so that a list of such values can never show one the timeline hides.
 */
export function isShownOnTimeline({
  eventName,
  key,
  value,
  protections,
}: {
  eventName: string;
  key: string;
  value: string;
  protections: Protections;
}): boolean {
  const event = {
    spanId: "",
    timestamp: Number.POSITIVE_INFINITY,
    name: eventName,
    attributes: { [key]: value },
  };

  return applyDerivedTraceEventProtections([event], protections)[0]?.attributes[key] === value;
}

/**
 * Applies redaction protections to a legacy trace and its spans, returning the trace as this viewer
 * may read it.
 */
export function applyTraceProtections(trace: Trace, protections: Protections): Trace {
  const redactions = collectTraceRedactions(trace, protections);
  const toolsAudience = hiddenCategoryAudience({ protections, category: "tools" });
  const spans = trace.spans?.map((span) => applySpanProtections({ span, protections, redactions }));
  const content = protectedContent({ trace, protections, redactions, shownSpans: spans });
  const isPastWindow =
    protections.visibilityCutoffMs != null &&
    trace.timestamps.started_at < protections.visibilityCutoffMs;
  const transformed = {
    ...trace,
    ...content,
    metadata: protectedMetadata({
      metadata: trace.metadata,
      protections,
      shownContent: [
        content.input?.value,
        content.output?.value,
        ...(spans ?? []).flatMap((span) => [span.input, span.output, span.params]),
      ],
    }),
    metrics: protectedMetrics(trace, protections),
    error: protectError(trace.error, toolsAudience, redactions),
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
  const { spans: _spans, ...traceWithoutSpans } = transformed;
  const read = isPastWindow
    ? { ...redactTraceContent({ ...traceWithoutSpans, spans: [] }), spans }
    : transformed;
  if (toolsAudience.hidden) keepUnprovenText({ read, captured: trace, protections, isPastWindow });
  hiddenTexts.set(read, redactions);

  return read;
}

/**
 * The captured text a protected trace hides, so that a correction laid over it can be searched for
 * copies. Held beside the trace, never on it, so no answer can carry it out; a copy has none.
 */
const hiddenTexts = new WeakMap<Trace, ReadonlySet<string>>();

/** The captured text hidden from the viewer a protected trace was read for. */
export function hiddenTextOf(trace: Trace): ReadonlySet<string> {
  return hiddenTexts.get(trace) ?? new Set();
}

/** One side of a trace's text no step showed yet: the text to find, and how it then reads. */
type UnprovenText = { captured: string; shown: { value: string } };
type UnprovenTexts = Partial<Record<"input" | "output", UnprovenText>>;

/**
 * The text a protected trace hides only because none of its spans shows it, for a later join to
 * prove. Held beside the trace, never on it, so no answer can carry it out; a copy has none.
 */
const unprovenTexts = new WeakMap<Trace, UnprovenTexts>();

function keepUnprovenText({
  read,
  captured,
  protections,
  isPastWindow,
}: {
  read: Trace;
  captured: Trace;
  protections: Protections;
  isPastWindow: boolean;
}): void {
  const teased = isPastWindow ? redactTraceContent({ ...captured, spans: [] }) : captured;
  const texts: UnprovenTexts = {};
  const canSee = {
    input: protections.canSeeCapturedInput === true,
    output: protections.canSeeCapturedOutput === true,
  };
  for (const side of ["input", "output"] as const) {
    const text = captured[side]?.value;
    const shown = teased[side];
    if (!canSee[side] || !shown || typeof text !== "string") continue;
    texts[side] = { captured: text, shown };
  }
  unprovenTexts.set(read, texts);
}

/** Hands the text kept beside `from`, unproven or hidden, to `to`, a copy of the same trace. */
export function carryWithheldText<T extends Trace>({ from, to }: { from: Trace; to: T }): T {
  const texts = unprovenTexts.get(from);
  if (texts) unprovenTexts.set(to, texts);
  hiddenTexts.set(to, hiddenTextOf(from));

  return to;
}

/**
 * A protected trace with the spans a log join added content to, themselves protected again. Its
 * input or output shows where one of those spans now shows the same text, and only there.
 * `unprotected` is the same spans before that, so the text the join added is known as hidden.
 */
export function traceWithJoinedSpans({
  trace,
  spans,
  unprotected,
  protections,
}: {
  trace: Trace;
  spans: Trace["spans"];
  unprotected: Trace["spans"];
  protections: Protections;
}): Trace {
  const joined: Trace = { ...trace, spans };
  const added = collectTraceRedactions({ spans: unprotected }, protections);
  hiddenTexts.set(joined, new Set([...hiddenTextOf(trace), ...added]));
  const texts = unprovenTexts.get(trace);
  if (!texts) return joined;
  const shownTexts = shownTextsIn(
    (spans ?? []).flatMap((span) => [span.input?.value, span.output?.value]),
  );
  for (const side of ["input", "output"] as const) {
    const text = texts[side];
    if (text && shownTexts.has(text.captured)) joined[side] = text.shown;
  }

  return joined;
}

/**
 * Every string a viewer may not read, gathered from the trace's own content and its spans', so
 * that a value hidden in one place cannot come back through a field that is visible.
 */
export function collectTraceRedactions(
  trace: Pick<Trace, "input" | "output" | "spans">,
  protections: Protections,
): Set<string> {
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

/** Every captured input and output string of a trace and its spans, as the read gathers them. */
export function capturedContentOf(trace: Pick<Trace, "input" | "output" | "spans">): Set<string> {
  return collectTraceRedactions(trace, { canSeeCapturedInput: false, canSeeCapturedOutput: false });
}

/** A list or record nested deeper than a read looks into. */
function isTooDeep({ value, depth }: { value: unknown; depth: number }): boolean {
  return depth > MAX_DEPTH && typeof value === "object" && value !== null;
}

/**
 * Whether any string in a value carries hidden content as the read matches it. A part nested too
 * deep to look into counts as carrying it.
 */
export function carriesRedactionAnywhere(
  value: unknown,
  redactions: Set<string>,
  depth = 0,
): boolean {
  if (typeof value === "string") {
    if (carriesRedaction(value, redactions)) return true;
    // The read matches JSON and Python-repr text by its decoded strings too.
    const decoded = decodedText(value);
    return decoded !== value && carriesRedactionAnywhere(decoded, redactions, depth + 1);
  }
  if (typeof value !== "object" || value === null) return false;
  if (isTooDeep({ value, depth })) return true;
  return Object.values(value).some((child) =>
    carriesRedactionAnywhere(child, redactions, depth + 1),
  );
}

/** A text as the read parses it: JSON, else an object in Python repr, else the text itself. */
function decodedText(value: string): unknown {
  try {
    return JSON.parse(value) as unknown;
  } catch {
    try {
      const parsed = parsePythonInsideJson({ value }).value;
      return typeof parsed === "object" && parsed !== null ? parsed : value;
    } catch {
      return value;
    }
  }
}

/** Every text a viewer still reads in protected span content; JSON and bare numbers are none. */
export function shownTextsIn(content: readonly unknown[]): ReadonlySet<string> {
  return new Set(content.flatMap((value) => extractRedactionsForObject(value)));
}

/**
 * The content fields: each dropped when its category is hidden, redacted when it is not. The trace
 * does not say which span its text came from, so under a hidden tools category it stays only where
 * a protected span still shows the same text.
 */
function protectedContent({
  trace,
  protections,
  redactions,
  shownSpans,
}: {
  trace: Trace;
  protections: Protections;
  redactions: Set<string>;
  shownSpans: Trace["spans"];
}): Pick<Trace, "input" | "output"> {
  const toolsAudience = hiddenCategoryAudience({ protections, category: "tools" });
  const shownTexts = toolsAudience.hidden
    ? shownTextsIn((shownSpans ?? []).flatMap((span) => [span.input?.value, span.output?.value]))
    : new Set<string>();
  const visible = <T extends { value: string }>(side: T): T => {
    if (!toolsAudience.hidden) return redactObject(side, redactions);

    return shownTexts.has(side.value)
      ? side
      : { ...side, value: redactedPlaceholder(toolsAudience.visibleTo) };
  };

  return {
    input:
      trace.input && (protections.canSeeCapturedInput === true ? visible(trace.input) : void 0),
    output:
      trace.output && (protections.canSeeCapturedOutput === true ? visible(trace.output) : void 0),
  };
}

/**
 * The metadata LangWatch reads or stamps itself, under its short names: whose trace it is, its
 * topic, model and SDK. Media refs are filtered by the content shown, so one still there may be
 * read.
 */
const OWN_METADATA_KEYS: ReadonlySet<string> = new Set([
  ...Object.values(RESERVED_ATTRIBUTE_MAPPINGS).map(String),
  "labels",
  "topic_id",
  "subtopic_id",
  "model",
  RESERVED_INPUT_MEDIA_REFS,
  RESERVED_OUTPUT_MEDIA_REFS,
]);

/** The field names the API itself documents, which say nothing about what was captured. */
const DOCUMENTED_METADATA_KEYS: ReadonlySet<string> = new Set(
  Object.keys(reservedTraceMetadataSchema.shape),
);

/** What custom metadata reads as: its names are the caller's own, so they can be content too. */
export const HIDDEN_METADATA_KEY = "[REDACTED]";

/** Whether a metadata value may be read. A name with no dot is the caller's unless it is ours. */
function isKnownSafeMetadata({ key, value }: { key: string; value: unknown }): boolean {
  if (typeof value === "object" && value !== null && !Array.isArray(value)) return false;

  return (
    OWN_METADATA_KEYS.has(key) || (key.includes(".") && isKnownSafeAttribute({ path: key, value }))
  );
}

/** Metadata with LangWatch's own fields left, and every custom one behind a single entry. */
export function hideCustomMetadata({
  metadata,
  placeholder,
}: {
  metadata: Trace["metadata"];
  placeholder: string;
}): Trace["metadata"] {
  const shown: Trace["metadata"] = {};
  for (const [key, value] of Object.entries(metadata)) {
    const isDocumented = DOCUMENTED_METADATA_KEYS.has(key);
    if (isKnownSafeMetadata({ key, value }) || (isDocumented && value == null)) {
      shown[key] = value;
    } else if (isDocumented) {
      // A list field stays a list to every reader, so its placeholder is an entry of one.
      shown[key] = Array.isArray(value) ? [placeholder] : placeholder;
    } else if (value != null) {
      shown[HIDDEN_METADATA_KEY] = placeholder;
    }
  }

  return shown;
}

/** The trace's metadata as this viewer may read it, the viewer's custom rules on top. */
function protectedMetadata(
  refs: Parameters<typeof metadataWithShownMediaRefs>[0],
): Trace["metadata"] {
  const { protections } = refs;
  const metadata = metadataWithShownMediaRefs(refs);
  const redact = createAttributeRedactor({ hidden: hiddenAttributeRules(protections) });
  const tools = hiddenCategoryAudience({ protections, category: "tools" });
  if (!tools.hidden) return redact(metadata);

  return redact(
    hideCustomMetadata({ metadata, placeholder: redactedPlaceholder(tools.visibleTo) }),
  );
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

/** The trace's metrics, with cost present only for a viewer who may read costs. */
function protectedMetrics(trace: Trace, protections: Protections): Trace["metrics"] {
  if (!trace.metrics) {
    return trace.metrics;
  }

  const { total_cost, ...otherMetrics } = trace.metrics;

  return protections.canSeeCosts === true ? { ...otherMetrics, total_cost } : otherMetrics;
}
