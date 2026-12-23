import {
  canReadCapturedContent,
  RESERVED_INPUT_MEDIA_REFS,
  RESERVED_OUTPUT_MEDIA_REFS,
  traceAttributeSources,
  type Protections,
  type TraceOutgoingContent,
} from "@langwatch/trace-contract";

import {
  FALLBACK_ATTRIBUTE_MAPPINGS,
  RESERVED_ATTRIBUTE_MAPPINGS,
} from "../features/legacy/rules/legacy-summary-attributes.rules.ts";
import {
  applyEventProtections,
  createRedactions,
  MIN_CONTAINED_REDACTION_LENGTH,
  redactObject,
} from "../features/read/rules/trace-read-redaction.rules.ts";
import {
  createAttributeRedactor,
  hiddenContentCategoryRules,
} from "./trace-attribute-redaction.rules.ts";
import { isNestedTooDeep } from "./trace-content-depth.rules.ts";
import {
  hiddenAttributeTexts,
  parseJsonText,
  redactQuotingKeys,
  textsOf,
} from "./trace-hidden-text.rules.ts";
import { hiddenTurnTexts, redactHiddenTurns } from "./trace-hidden-turns.rules.ts";
import { traceReadMapperPorts } from "./trace-read-mapper-ports.rules.ts";
import { redactV2Content, turnsHiddenForViewer } from "./trace-read-mappers.rules.ts";

const REDACTED = "[REDACTED]";

/** The trace attribute behind each metadata field that is not named after it. */
const RENAMED_METADATA_SOURCES: readonly (readonly [string, string | number])[] = [
  ...Object.entries(RESERVED_ATTRIBUTE_MAPPINGS),
  ...Object.entries(FALLBACK_ATTRIBUTE_MAPPINGS),
  ["langwatch.labels", "labels"],
  ["langwatch.prompt_ids", "prompt_ids"],
];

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

type Step = NonNullable<TraceOutgoingContent["spans"]>[number];
type TrackedEvent = NonNullable<TraceOutgoingContent["trackedEvents"]>[number];
/** A value as the attribute rules leave it, `names` being every attribute it may have come from. */
type ReadAttribute = (names: readonly string[], value: unknown) => unknown;

/** The marker for hidden text; a trace that stored no text had nothing to hide. */
function renderHiddenText(stored: string | null | undefined): string | null {
  return stored ? REDACTED : (stored ?? null);
}

/** The read privacy rules, which take no turns out of text nested too deep to encode again. */
const contentPrivacy: typeof traceReadMapperPorts.contentPrivacy = {
  ...traceReadMapperPorts.contentPrivacy,
  stripRolesFromChatArrayJson: (json, roles, stripToolCalls) =>
    isNestedTooDeep(parseJsonText(json))
      ? { kind: "unchanged" }
      : traceReadMapperPorts.contentPrivacy.stripRolesFromChatArrayJson(
          json,
          roles,
          stripToolCalls,
        ),
};

/** Metadata the rules can walk: a field nested past the bound is hidden whole. */
function boundMetadata(metadata: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(metadata).map(([key, value]) => [
      key,
      isNestedTooDeep(value) ? REDACTED : value,
    ]),
  );
}

/** A tool step without its arguments and its result; any other step as given. */
function redactToolStep(step: Step): Step {
  if (step.type !== "tool") return step;
  const hidden = { type: "text", value: REDACTED };

  return {
    ...step,
    ...(step.input ? { input: hidden } : {}),
    ...(step.output ? { output: hidden } : {}),
  };
}

/** The media references to drop: their file URLs open the hidden content on their own. */
function hiddenMediaRefs(protections: Protections): Set<string> {
  return new Set([
    ...(protections.canSeeCapturedInput === true ? [] : [RESERVED_INPUT_MEDIA_REFS]),
    ...(protections.canSeeCapturedOutput === true ? [] : [RESERVED_OUTPUT_MEDIA_REFS]),
  ]);
}

/** The trace's attributes as records keyed by attribute name, each name a field may come from. */
function attributeRecordsOf(content: TraceOutgoingContent): unknown[] {
  const under = (names: readonly string[], value: unknown) =>
    names.flatMap(pathsTo).map((path) => ({ [path]: value }));

  return [
    ...(content.spans ?? []).map((span) => span.params),
    ...Object.entries(content.metadata ?? {}).flatMap(([key, value]) =>
      under(attributeNamesOf(key), value),
    ),
    ...(content.models ? under(MODEL_ATTRIBUTE_NAMES, content.models) : []),
    ...(content.trackedEvents ?? []).map((event) => ({
      event: { type: event.event_type, details: event.event_details, metrics: event.metrics },
    })),
  ];
}

/** What the attribute rules and the hidden system and tool categories take out of the trace. */
function hiddenPartTexts(content: TraceOutgoingContent, protections: Protections): string[] {
  const { contentKeyCatalog } = contentPrivacy;
  const records = attributeRecordsOf(content);
  const partRules = hiddenContentCategoryRules({
    protections,
    contentKeyCatalog: { ...contentKeyCatalog, input: [], output: [] },
  });
  const turnRules = turnsHiddenForViewer(protections);
  const toolSteps = turnRules.stripToolCalls
    ? (content.spans ?? []).filter((span) => span.type === "tool")
    : [];
  const stepValues = (content.spans ?? []).map(({ input, output, params }) => [
    input,
    output,
    params,
  ]);

  return [
    ...hiddenAttributeTexts({
      records,
      patterns: (protections.hiddenAttributes ?? []).map((rule) => rule.pattern),
      // A wide rule also matches the attribute an input or output is stored in: with that side
      // visible, its text is not hidden.
      except: [
        ...(protections.canSeeCapturedInput === true ? contentKeyCatalog.input : []),
        ...(protections.canSeeCapturedOutput === true ? contentKeyCatalog.output : []),
      ],
    }),
    ...hiddenAttributeTexts({
      records,
      patterns: partRules.map((rule) => rule.pattern),
      except: ["ai.toolCall.name"],
    }),
    ...hiddenTurnTexts({
      value: [content.input, content.output, content.metadata, stepValues],
      ...turnRules,
    }),
    ...toolSteps.flatMap(({ input, output }) => [...textsOf(input), ...textsOf(output)]),
  ];
}

/** Each text once, also without the whitespace around it: a quote rarely keeps a last newline. */
function withTrimmed(texts: readonly string[]): string[] {
  return [...new Set(texts.flatMap((text) => [text, text.trim()]))];
}

/**
 * Every hidden string of the trace and its steps, so visible text quoting one is redacted too. A
 * short value of an attribute or a turn ("ok", "prod") only redacts a value equal to it.
 */
function hiddenStrings(content: TraceOutgoingContent, protections: Protections): Set<string> {
  const stringsOf = (side: "input" | "output") =>
    [content[side], ...(content.spans ?? []).map((span) => span[side])].flatMap((value) =>
      textsOf(value),
    );

  const partTexts = withTrimmed(hiddenPartTexts(content, protections));
  const isLong = (text: string) => text.length >= MIN_CONTAINED_REDACTION_LENGTH;

  return createRedactions({
    quoted: [
      ...(protections.canSeeCapturedInput === true ? [] : withTrimmed(stringsOf("input"))),
      ...(protections.canSeeCapturedOutput === true ? [] : withTrimmed(stringsOf("output"))),
      ...partTexts.filter(isLong),
    ],
    exact: partTexts.filter((text) => !isLong(text)),
  });
}

/** An event as the rules on its `event.*` attributes leave it; a hidden metric is left out. */
function redactAttributesOf(event: TrackedEvent, read: ReadAttribute): TrackedEvent {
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
        String(read([`event.details.${key}`], value)),
      ]),
    ),
  };
}

/** An event without hidden text: in its details, its name or the names of its fields. */
function redactEvent({
  event,
  protections,
  redactions,
  read,
}: {
  event: TrackedEvent;
  protections: Protections;
  redactions: Set<string>;
  read: ReadAttribute;
}): TrackedEvent {
  const shown = redactAttributesOf(
    {
      ...applyEventProtections(event, protections, redactions),
      event_type: redactObject(event.event_type, redactions),
    },
    read,
  );

  return {
    ...shown,
    metrics: redactQuotingKeys({ value: shown.metrics, redactions }),
    event_details: redactQuotingKeys({ value: shown.event_details, redactions }),
  };
}

/** The metadata without hidden media, attributes or text. */
function redactMetadata({
  metadata,
  protections,
  redactions,
  read,
}: {
  metadata: Record<string, unknown>;
  protections: Protections;
  redactions: Set<string>;
  read: ReadAttribute;
}): Record<string, unknown> {
  const droppedKeys = hiddenMediaRefs(protections);
  const withoutTurns = redactHiddenTurns({
    value: metadata,
    ...turnsHiddenForViewer(protections),
  });

  // Keys last: the attribute rules find a field by its name.
  return redactQuotingKeys({
    value: Object.fromEntries(
      Object.entries(redactObject(withoutTurns, redactions))
        .filter(([key]) => !droppedKeys.has(key))
        .map(([key, value]) => [key, read(attributeNamesOf(key), value)]),
    ),
    redactions,
  });
}

/** The content as stored, with `null` for an input or output that was not read. */
function withStoredText<Content extends TraceOutgoingContent>(content: Content): Content {
  if (content.input !== undefined && content.output !== undefined) return content;

  return { ...content, input: content.input ?? null, output: content.output ?? null };
}

/**
 * A trace's text as `protections` let it be read, with the redaction marker where a field is
 * hidden: a message has no lock icon to explain an empty line. What nothing hides is unchanged.
 */
export function redactOutgoingContent<Content extends TraceOutgoingContent>({
  content,
  protections,
}: {
  content: Content;
  protections: Protections;
}): Content {
  const hidden = [
    ...(protections.hiddenAttributes ?? []),
    ...hiddenContentCategoryRules({
      protections,
      contentKeyCatalog: contentPrivacy.contentKeyCatalog,
    }),
  ];
  // Costs are left out: an unknown reader never sees them, so they would hide every project's text.
  if (hidden.length === 0 && canReadCapturedContent(protections)) {
    return withStoredText(content);
  }

  const shown = redactV2Content(
    {
      input: content.input ?? null,
      output: content.output ?? null,
      params: content.metadata ? boundMetadata(content.metadata) : null,
    },
    protections,
    contentPrivacy,
  );
  const redact = createAttributeRedactor({ hidden });
  const read: ReadAttribute = (names, value) =>
    names
      .flatMap(pathsTo)
      .reduce((shownValue, path) => redact({ [path]: shownValue })[path], value);
  const redactions = hiddenStrings(content, protections);
  const turnRules = turnsHiddenForViewer(protections);
  // Turns first: once a quote in one is redacted, its type or its fields may no longer tell it.
  const redactText = (text: string | null) =>
    redactQuotingKeys({
      value: redactObject(redactHiddenTurns({ value: text, ...turnRules }), redactions),
      redactions,
    });
  const hidesModels =
    !!content.models?.length && read(MODEL_ATTRIBUTE_NAMES, content.models) !== content.models;

  return {
    ...content,
    input: shown.inputRedacted ? renderHiddenText(content.input) : redactText(shown.input),
    output: shown.outputRedacted ? renderHiddenText(content.output) : redactText(shown.output),
    ...(shown.params
      ? { metadata: redactMetadata({ metadata: shown.params, protections, redactions, read }) }
      : {}),
    ...(content.trackedEvents
      ? {
          trackedEvents: content.trackedEvents.map((event) =>
            redactEvent({ event, protections, redactions, read }),
          ),
        }
      : {}),
    ...(turnRules.stripToolCalls && content.spans
      ? { spans: content.spans.map(redactToolStep) }
      : {}),
    ...(hidesModels ? { models: [REDACTED] } : {}),
    ...(content.derivedText === undefined ? {} : { derivedText: REDACTED }),
  };
}
