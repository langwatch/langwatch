import { CONTENT_KEY_CATALOG } from "@langwatch/data-privacy-contract";
import {
  canReadCapturedContent,
  RESERVED_INPUT_MEDIA_REFS,
  RESERVED_OUTPUT_MEDIA_REFS,
  reservedTraceMetadataSchema,
  traceAttributeSources,
  type Protections,
  type TraceOutgoingContent,
} from "@langwatch/trace-contract";

import {
  FALLBACK_ATTRIBUTE_MAPPINGS,
  RESERVED_ATTRIBUTE_MAPPINGS,
} from "../features/legacy/rules/legacy-summary-attributes.rules.ts";
import {
  carriesRedaction,
  collectTraceRedactions,
  containedRedactionCount,
  MIN_CONTAINED_REDACTION_LENGTH,
  redactObject,
} from "../features/read/rules/trace-read-redaction.rules.ts";
import {
  createAttributeRedactor,
  hiddenContentCategoryRules,
} from "./trace-attribute-redaction.rules.ts";

const REDACTED = "[REDACTED]";

/** Strings searched for times characters searched, above which a text is hidden unread. */
const MAX_SEARCH_COST = 50_000_000;

/** A longer text is hidden unread: matching JSON strings over it can overflow the stack. */
const MAX_TEXT_LENGTH = 1_000_000;

/** A deeper metadata entry is hidden unread: each level is written out and searched again. */
const MAX_NESTING_DEPTH = 32;

/** What content holds: punctuation alone, such as an empty object, is no copy of anything. */
const LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;

/** A run of backslashes, with the escape it starts when it starts one. */
const ESCAPE = /\\+(u[0-9a-fA-F]{4}|[bfnrt])?/g;

/** A JSON string token, and the colon after it when it is a key. */
const JSON_STRING_TOKEN = /("[^"\\]*(?:\\.[^"\\]*)*")(\s*:)?/g;

/** The trace attribute behind each metadata field that is not named after it. */
const RENAMED_METADATA_SOURCES: readonly (readonly [string, string | number])[] = [
  ...Object.entries(RESERVED_ATTRIBUTE_MAPPINGS),
  ...Object.entries(FALLBACK_ATTRIBUTE_MAPPINGS),
  ["langwatch.labels", "labels"],
  ["langwatch.prompt_ids", "prompt_ids"],
];

/** The metadata LangWatch reads or stamps itself: whose trace it is, its topic, model and SDK. */
const OWN_METADATA_KEYS: ReadonlySet<string> = new Set([
  ...Object.values(RESERVED_ATTRIBUTE_MAPPINGS).map(String),
  "labels",
  "topic_id",
  "subtopic_id",
  "model",
  "models",
]);

/** The field names the API itself documents, which say nothing about what was captured. */
const DOCUMENTED_METADATA_KEYS: ReadonlySet<string> = new Set(
  Object.keys(reservedTraceMetadataSchema.shape),
);

/** Every attribute a metadata field may have come from: a privacy rule names the attribute. */
function attributeNamesOf(metadataKey: string): string[] {
  const attributes = [
    metadataKey,
    `metadata.${metadataKey}`,
    ...RENAMED_METADATA_SOURCES.filter(([, key]) => key === metadataKey).map(([name]) => name),
  ];
  return attributes.flatMap((attribute) => [attribute, ...traceAttributeSources({ attribute })]);
}

/** The attributes a trace's models may have come from. */
const MODEL_ATTRIBUTE_NAMES = ["model", "models"].flatMap(attributeNamesOf);

/** A dotted name with every object it sits in: a rule on `event.details` covers all below it. */
function pathsTo(name: string): string[] {
  const parts = name.split(".");
  return parts.map((_, index) => parts.slice(0, index + 1).join("."));
}

type TrackedEvent = NonNullable<TraceOutgoingContent["trackedEvents"]>[number];
/** A value as the attribute rules leave it, `names` being every attribute it may have come from. */
type ReadAttribute = (names: readonly string[], value: unknown) => unknown;

/** Whether tool calls or system instructions are hidden, which any captured text may hold. */
function hidesConversationParts({ contentCategories }: Protections): boolean {
  return contentCategories?.tools.canSee === false || contentCategories?.system.canSee === false;
}

/** What may not be quoted: the hidden side's strings, and each hidden text as a whole. */
interface HiddenText {
  strings: Set<string>;
  /** Hidden texts too short to search for anywhere: matched as whole words. */
  words: Set<string>;
  /** Normal forms of hidden texts that quote removal replaces as one string. */
  unquoted: string[];
  /** Normal forms of the others (JSON, numbers), matched before any part is replaced. */
  asStored: string[];
  /** Normal forms of the hidden strings, to find one spelled another way. */
  parts: string[];
}

/** A text without what differs between its spellings: escapes, spacing and quotes. */
function normalForm(text: string): string {
  return text
    .replace(ESCAPE, (_, escape?: string) =>
      escape?.startsWith("u") ? String.fromCharCode(Number.parseInt(escape.slice(1), 16)) : "",
    )
    .replace(/[\s"'\\]/g, "");
}

/** Files a hidden side's whole text under how it is to be matched. */
function addHiddenSide({
  side,
  hidden,
}: {
  side: TraceOutgoingContent["input"];
  hidden: HiddenText;
}): void {
  const trimmed = side?.trim();
  if (!side || !trimmed) return;
  if (!LETTER_OR_DIGIT.test(trimmed)) return;
  const form = normalForm(trimmed);
  if (form.length < MIN_CONTAINED_REDACTION_LENGTH) hidden.words.add(trimmed);
  else (hidden.strings.has(side) ? hidden.unquoted : hidden.asStored).push(form);
}

/** What the app redacts from the side it shows, and the hidden side's own text. */
function hiddenSideText({
  content: { input, output },
  protections,
}: {
  content: TraceOutgoingContent;
  protections: Protections;
}): HiddenText {
  const collected = collectTraceRedactions(
    {
      ...(input ? { input: { value: input } } : {}),
      ...(output ? { output: { value: output } } : {}),
    },
    protections,
  );
  const strings = new Set([...collected].filter((text) => LETTER_OR_DIGIT.test(text)));
  const parts = [...strings]
    .map(normalForm)
    .filter((form) => form.length >= MIN_CONTAINED_REDACTION_LENGTH);
  const hidden: HiddenText = { strings, words: new Set(), unquoted: [], asStored: [], parts };
  const sides = [
    protections.canSeeCapturedInput === true ? "" : input,
    protections.canSeeCapturedOutput === true ? "" : output,
  ];
  for (const side of sides) addHiddenSide({ side, hidden });
  for (const word of hidden.words) strings.add(word);

  return hidden;
}

/** Whether a text holds one of these normal forms, however it is spelled. */
function holdsCopy(text: string, forms: string[]): boolean {
  if (forms.length === 0) return false;
  const searched = normalForm(text);
  return forms.some((form) => searched.includes(form));
}

/** An input or output without its quotes of the hidden side, or the marker when it is hidden. */
function renderText({
  stored,
  canSee,
  hidden,
}: {
  stored: string | null | undefined;
  canSee: boolean | null | undefined;
  hidden: HiddenText;
}): string | null {
  if (!stored) return stored ?? null;
  return canSee === true ? redactTextQuotes(stored, hidden) : REDACTED;
}

/** The media references to drop: their file URLs open the hidden content on their own. */
function hiddenMediaRefs(protections: Protections): Set<string> {
  return new Set([
    ...(protections.canSeeCapturedInput === true ? [] : [RESERVED_INPUT_MEDIA_REFS]),
    ...(protections.canSeeCapturedOutput === true ? [] : [RESERVED_OUTPUT_MEDIA_REFS]),
  ]);
}

/** Whether a metadata field is LangWatch's own fact about the trace, not the caller's content. */
function isOwnMetadata({ key, value }: { key: string; value: unknown }): boolean {
  const isObject = typeof value === "object" && value !== null && !Array.isArray(value);
  return OWN_METADATA_KEYS.has(key) && !isObject;
}

/** Metadata with every custom field behind one entry: the caller's names can be content too. */
function hideCustomMetadata(metadata: Record<string, unknown>): Record<string, unknown> {
  const shown: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(metadata)) {
    if (value === null || value === undefined) {
      if (DOCUMENTED_METADATA_KEYS.has(key)) shown[key] = value;
    } else if (isOwnMetadata({ key, value })) {
      shown[key] = value;
    } else if (DOCUMENTED_METADATA_KEYS.has(key)) {
      // A list field stays a list to every reader.
      shown[key] = Array.isArray(value) ? [REDACTED] : REDACTED;
    } else {
      shown[REDACTED] = REDACTED;
    }
  }

  return shown;
}

function isJson(text: string): boolean {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

/** JSON text with its quoting values rewritten in place: numbers and spacing are not re-written. */
function redactJsonQuotes(json: string, hidden: HiddenText): string {
  return json.replace(JSON_STRING_TOKEN, (match, token: string, colon?: string) => {
    if (colon !== undefined) return match;
    const value = JSON.parse(token) as string;
    const shown = redactTextQuotes(value, hidden);
    return shown === value ? match : JSON.stringify(shown);
  });
}

/** A text with its quotes removed; one that quotes nothing stays byte for byte. */
function redactTextQuotes(text: string, hidden: HiddenText): string {
  if (hidden.strings.size === 0 && hidden.asStored.length === 0) return text;
  if (text.length > MAX_TEXT_LENGTH) return REDACTED;
  if (containedRedactionCount(hidden.strings) * text.length > MAX_SEARCH_COST) return REDACTED;
  if (holdsCopy(text, hidden.asStored)) return REDACTED;
  let shown: string;
  if (isJson(text)) {
    shown = redactJsonQuotes(text, hidden);
  } else {
    const redacted = redactObject(text, hidden.strings);
    shown = redacted.includes(REDACTED) ? redacted : text;
  }

  // A copy no string value accounts for, such as a number or a key, hides the whole text.
  if (carriesRedaction(shown, hidden.words)) return REDACTED;
  return holdsCopy(shown, [...hidden.unquoted, ...hidden.parts]) ? REDACTED : shown;
}

/** A custom field without its quotes: a name that carries the hidden side goes with its value. */
function redactEntry([key, value]: [string, unknown], hidden: HiddenText): [string, unknown] {
  const forms = [...hidden.unquoted, ...hidden.asStored, ...hidden.parts];
  const isNamed = carriesRedaction(key, hidden.strings) || holdsCopy(key, forms);
  return isNamed ? [REDACTED, REDACTED] : [key, redactQuotes(value, hidden)];
}

/** A custom value with its quotes removed. */
function redactQuotes(value: unknown, hidden: HiddenText): unknown {
  if (typeof value === "string") return redactTextQuotes(value, hidden);
  if (typeof value === "number" || typeof value === "boolean") {
    const text = String(value);
    return redactTextQuotes(text, hidden) === text ? value : REDACTED;
  }
  if (typeof value !== "object" || value === null) return value;

  const shown = Array.isArray(value)
    ? value.map((item) => redactQuotes(item, hidden))
    : Object.fromEntries(Object.entries(value).map((entry) => redactEntry(entry, hidden)));
  // An object that is itself the hidden side, such as a JSON input, is hidden as one.
  const forms = [...hidden.unquoted, ...hidden.asStored];
  return holdsCopy(JSON.stringify(shown), forms) ? REDACTED : shown;
}

function isContainer(value: unknown): value is object {
  return typeof value === "object" && value !== null;
}

/** Measured level by level: recursion, `JSON.stringify` included, overflows on deep values. */
function nestsTooDeep(value: unknown): boolean {
  let level = [value].filter(isContainer);
  for (let depth = 0; level.length > 0; depth++) {
    if (depth === MAX_NESTING_DEPTH) return true;
    level = level.flatMap((node) => Object.values(node).filter(isContainer));
  }
  return false;
}

/** One metadata field as a message may show it. */
function redactField({
  entry: [key, value],
  hidden,
  read,
}: {
  entry: [string, unknown];
  hidden: HiddenText;
  read: ReadAttribute;
}): [string, unknown] {
  if (nestsTooDeep(value)) return [REDACTED, REDACTED];
  const [shownKey, unquoted] = isOwnMetadata({ key, value })
    ? [key, value]
    : redactEntry([key, value], hidden);
  return [shownKey, read(attributeNamesOf(key), unquoted)];
}

/**
 * The metadata without hidden media or attributes, custom fields without their quotes of a hidden
 * side. Quotes go first: a rule's placeholder may share a word with the hidden text.
 */
function redactMetadata({
  metadata,
  protections,
  hidden,
  read,
}: {
  metadata: Record<string, unknown>;
  protections: Protections;
  hidden: HiddenText;
  read: ReadAttribute;
}): Record<string, unknown> {
  const droppedKeys = hiddenMediaRefs(protections);
  const shown = Object.fromEntries(
    Object.entries(metadata)
      .filter(([key]) => !droppedKeys.has(key))
      .map((entry) => redactField({ entry, hidden, read })),
  );

  return hidesConversationParts(protections) ? hideCustomMetadata(shown) : shown;
}

/**
 * An event as its `event.*` attribute rules leave it; a hidden metric is left out. A hidden input
 * or output hides every detail whole: a comment may quote any part of it.
 */
function redactEvent({
  event,
  protections,
  read,
}: {
  event: TrackedEvent;
  protections: Protections;
  read: ReadAttribute;
}): TrackedEvent {
  const showsDetails = canReadCapturedContent(protections);

  return {
    ...event,
    event_type: String(read(["event.type"], event.event_type)),
    metrics: Object.fromEntries(
      Object.entries(event.metrics).filter(
        ([key, value]) => read([`event.metrics.${key}`], value) === value,
      ),
    ),
    event_details: Object.fromEntries(
      Object.entries(event.event_details).map(([key, value]) => [
        key,
        String(read([`event.details.${key}`], showsDetails ? value : REDACTED)),
      ]),
    ),
  };
}

/**
 * The protections a message is written under. No list of shapes tells a tool call or an
 * instruction in captured text for certain, so hiding either one hides input and output whole.
 */
function outgoingProtections(protections: Protections): Protections {
  return hidesConversationParts(protections)
    ? { ...protections, canSeeCapturedInput: false, canSeeCapturedOutput: false }
    : protections;
}

/**
 * A trace's text as `viewerProtections` let a message show it, with the redaction marker where a
 * field is hidden: a message has no lock icon to explain an empty line. The rest is unchanged.
 */
export function redactOutgoingContent<Content extends TraceOutgoingContent>({
  content,
  protections: viewerProtections,
}: {
  content: Content;
  protections: Protections;
}): Content {
  const protections = outgoingProtections(viewerProtections);
  const hiddenRules = [
    ...(protections.hiddenAttributes ?? []),
    ...hiddenContentCategoryRules({ protections, contentKeyCatalog: CONTENT_KEY_CATALOG }),
  ];
  // Costs are left out: an unknown reader never sees them, so they would hide every project's text.
  if (hiddenRules.length === 0 && canReadCapturedContent(protections)) return content;

  const { input, output, metadata, attributes, trackedEvents, models, derivedText } = content;
  const hidden = hiddenSideText({ content, protections });
  const redact = createAttributeRedactor({ hidden: hiddenRules });
  const read: ReadAttribute = (names, value) =>
    names.flatMap(pathsTo).reduce((shown, path) => redact({ [path]: shown })[path], value);
  const hidesModels = !!models?.length && read(MODEL_ATTRIBUTE_NAMES, models) !== models;

  return {
    ...content,
    input: renderText({ stored: input, canSee: protections.canSeeCapturedInput, hidden }),
    output: renderText({ stored: output, canSee: protections.canSeeCapturedOutput, hidden }),
    ...(metadata ? { metadata: redactMetadata({ metadata, protections, hidden, read }) } : {}),
    ...(attributes
      ? {
          attributes: Object.fromEntries(
            Object.entries(attributes).map(([key, value]) => [
              key,
              read(attributeNamesOf(key), value),
            ]),
          ),
        }
      : {}),
    ...(trackedEvents
      ? {
          trackedEvents: trackedEvents.map((event) => redactEvent({ event, protections, read })),
        }
      : {}),
    ...(hidesModels ? { models: [REDACTED] } : {}),
    ...(derivedText === undefined ? {} : { derivedText: REDACTED }),
  };
}
