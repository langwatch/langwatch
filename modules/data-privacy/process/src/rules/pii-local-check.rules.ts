/**
 * The strict check of one text in this process, with no service: likely names, and the identifiers
 * a pattern finds. It misses some names, as the docs say.
 * Spec: modules/data-privacy/specs/span-pii-redaction.feature
 */
import { PLATFORM_DEFAULT_DATA_PRIVACY } from "@langwatch/data-privacy-contract";
import { formatPiiMarker, redactionMarkerRanges } from "@langwatch/redaction";
import {
  applyEdits,
  findNamedIds,
  findStrictOnlyIds,
  inTurns,
  matchesPiiException,
  redactAttributeInTurns,
  redactStringInTurns,
  type RedactionPolicy,
  type ScanSteps,
  subtractProtectedRanges,
} from "@langwatch/redaction/pii";
import type { PIIRedactionLevel } from "@langwatch/trace-contract";

import { overlappingIn } from "./covering-ranges.rules.ts";
import { readEscapedLineBreaks } from "./escaped-line-breaks.rules.ts";
import { withWholeEscapes } from "./json-analysis-text.rules.ts";
import {
  mergeOverlapping,
  NAME_AND_PLACE_ENTITIES,
  type PresidioFinding,
  presidioEntitiesFor,
  windowEndOf,
} from "./pii-analysis.rules.ts";
import { readEscapedCharacters } from "./pii-escaped-letters.rules.ts";
import { isProductAttribute } from "./pii-identifiers.rules.ts";
import { namesOfAttribute } from "./pii-keyed-names.rules.ts";
import { type LocalName, localNamesIn, withoutOverlaps } from "./pii-local-names.rules.ts";
import { maskRanges } from "./pii-redaction-split.rules.ts";

const NATIVE_FLOOR: RedactionPolicy = {
  pii: PLATFORM_DEFAULT_DATA_PRIVACY.pii,
  secrets: { enabled: false, customPatterns: [] },
};

type CheckedText = Readonly<{
  text: string;
  /** A model, provider or tool name, in which nothing is a person or a place. */
  isNameExempt: boolean;
  /** The attribute the text is the value of, whose name can say what the value is. */
  attributeName?: string | undefined;
}>;

/** What a call looks for: a level's identifiers, or the ones a custom rule chose. */
export type LocalCheckScope = Readonly<{
  level: PIIRedactionLevel;
  entities?: readonly string[] | undefined;
  /** The rule's do-not-redact exceptions, each matching a finding's whole text. */
  exceptions?: readonly RegExp[] | undefined;
  /** A Strict rule with exceptions names its entities too, and still hides every named number. */
  isStrictRule?: boolean | undefined;
}>;

/** Whole texts that are a span type or an HTTP method, written like a name in capitals. */
const FIXED_WORDS: ReadonlySet<string> = new Set(
  (
    "LLM CHAIN TOOL AGENT RETRIEVER EMBEDDING RERANKER GUARDRAIL EVALUATOR UNKNOWN " +
    "GET HEAD POST PUT PATCH DELETE OPTIONS CONNECT TRACE"
  ).split(" "),
);

/** A value that can be the name of a product or a company, and is no message or JSON. */
const SHORT_VALUE = /^[^"\n{]{1,64}$/;

/** Whether the scope asks for names or places, which this check only finds by their shape. */
export function asksForNames({ level, entities }: LocalCheckScope): boolean {
  return presidioEntitiesFor(level, entities).some((entity) => NAME_AND_PLACE_ENTITIES.has(entity));
}

async function withFloor({
  item: { text, attributeName },
  isPolicyUnread,
}: {
  item: CheckedText;
  isPolicyUnread: boolean;
}): Promise<string> {
  if (!isPolicyUnread) return (await redactStringInTurns({ text, policy: NATIVE_FLOOR })).text;
  const policy = PLATFORM_DEFAULT_DATA_PRIVACY;
  const redacted = attributeName
    ? await redactAttributeInTurns({ key: attributeName, value: text, policy })
    : await redactStringInTurns({ text, policy });
  return redacted.text;
}

/** The text with all this process can find masked; the same text where it found nothing. */
export async function locallyMaskedText({
  item,
  scope,
  hasNativeFloor,
  isPolicyUnread = false,
  segmenter,
}: {
  item: CheckedText;
  scope: LocalCheckScope;
  /** Whether the essential identifiers were already masked in this text. */
  hasNativeFloor: boolean;
  /** Then nothing masked secrets before, so the platform's default does it here. */
  isPolicyUnread?: boolean | undefined;
  segmenter: Intl.Segmenter;
}): Promise<string> {
  const text = hasNativeFloor ? item.text : await withFloor({ item, isPolicyUnread });
  const cleared = maskedText({
    item: { ...item, text },
    findings: await likelyFindingsIn({ item: { ...item, text }, scope, segmenter }),
    entities: presidioEntitiesFor(scope.level, scope.entities),
    exceptions: scope.exceptions,
    // A custom rule finds only what it lists; no entry there stands for a number found by its name.
    isNamedIdWanted: (entity) =>
      scope.isStrictRule || (scope.entities?.includes(entity) ?? scope.level === "STRICT"),
  });
  return withWholeEscapes({ sent: text, cleared });
}

async function likelyFindingsIn({
  item: { text, attributeName = "" },
  scope,
  segmenter,
}: {
  item: CheckedText;
  scope: LocalCheckScope;
  segmenter: Intl.Segmenter;
}): Promise<PresidioFinding[]> {
  if (!asksForNames(scope) || FIXED_WORDS.has(text)) return [];
  if (SHORT_VALUE.test(text) && isProductAttribute(attributeName)) return [];
  const entities = presidioEntitiesFor(scope.level, scope.entities);
  const whole = namesOfAttribute({ text, attributeName }).map((range) => ({
    ...range,
    entity_type: "PERSON",
    score: 1,
  }));
  const findings = whole.length > 0 ? whole : await namesInTurns({ text, segmenter });
  return findings.filter(({ entity_type }) => entities.includes(entity_type));
}

/** Characters read for names before the event loop gets a turn. */
export const NAME_SLICE = 50_000;

/** Characters read on both sides of a slice, so a name on its edge is read with its sentence. */
const SLICE_CONTEXT = 200;

/** The names and places of a text as sent, a long one read in slices. */
export async function namesInTurns({
  isSureOnly = false,
  ...input
}: {
  text: string;
  segmenter: Intl.Segmenter;
  /** Leaves out what only a capital letter speaks for. */
  isSureOnly?: boolean;
}): Promise<PresidioFinding[]> {
  const read = readEscapedCharacters(readEscapedLineBreaks(input.text));
  const names = await inTurns(namesBySlice({ ...input, text: read.text }));
  return names
    .filter(({ isSure }) => isSure || !isSureOnly)
    .map(({ entity, start, end }) => ({
      entity_type: entity,
      ...read.sourceOf({ start, end }),
      score: 1,
    }));
}

/** A name that two slices read, each in part or whole, comes back as one. */
function* namesBySlice({
  text,
  segmenter,
}: {
  text: string;
  segmenter: Intl.Segmenter;
}): ScanSteps<LocalName[]> {
  const found: LocalName[] = [];
  for (let from = 0; from < text.length;) {
    if (from > 0) yield;
    const first = Math.max(0, from - SLICE_CONTEXT);
    const limit = first + NAME_SLICE - SLICE_CONTEXT;
    const until = limit < text.length ? windowEndOf({ text, limit }) : text.length;
    const slice = text.slice(first, until + SLICE_CONTEXT);
    for (const name of localNamesIn({ text: slice, segmenter })) {
      const [start, end] = [first + name.start, first + name.end];
      if (end > from && start < until) found.push({ ...name, start, end });
    }
    from = until;
  }
  return withoutOverlaps(found);
}

/** The text with its findings and the identifiers only the analyzer knew masked, markers kept. */
export function maskedText({
  item: { text, isNameExempt, attributeName },
  findings,
  entities,
  exceptions = [],
  isNamedIdWanted,
}: {
  item: CheckedText;
  findings: readonly PresidioFinding[];
  /** The identifiers looked for by pattern; every one of them when absent. */
  entities?: readonly string[] | undefined;
  exceptions?: readonly RegExp[] | undefined;
  /** Which numbers found by their name or their groups are masked; none when absent. */
  isNamedIdWanted?: (entity: string) => boolean;
}): string {
  const read = readEscapedCharacters(readEscapedLineBreaks(text));
  const shaped = findStrictOnlyIds(read.text).filter(
    ({ entity }) => entities?.includes(entity) ?? true,
  );
  const named = isNamedIdWanted
    ? findNamedIds({ text: read.text, attributeName }).filter(({ entity }) =>
        isNamedIdWanted(entity),
      )
    : [];
  const ids = [...shaped, ...named].map(({ entity, ...range }) => ({
    entity_type: entity,
    ...read.sourceOf(range),
    score: 1,
  }));
  const kept = isNameExempt
    ? findings.filter(({ entity_type }) => !NAME_AND_PLACE_ENTITIES.has(entity_type))
    : findings;
  const markersAt = overlappingIn(redactionMarkerRanges(text));
  const wanted = [...kept, ...ids].filter(
    ({ start, end }) => !isExcepted({ finding: text.slice(start, end), exceptions }),
  );
  const apart = wanted.flatMap((finding) =>
    subtractProtectedRanges(finding, markersAt(finding)).map((range) => ({ ...finding, ...range })),
  );
  const ranges = mergeOverlapping(apart);
  if (ids.length === 0) return maskRanges({ text, ranges, marker: formatPiiMarker });
  // A number can stand bare in JSON, where its marker needs quotes.
  const edits = ranges.map(({ entity_type, start, end }) => ({
    start,
    end,
    marker: formatPiiMarker(entity_type),
  }));
  return applyEdits({ text, edits });
}
/** Whether an exception matches the finding as it was sent, or with its escapes read. */
function isExcepted({
  finding,
  exceptions,
}: {
  finding: string;
  exceptions: readonly RegExp[];
}): boolean {
  if (exceptions.length === 0) return false;
  const read = readEscapedCharacters(readEscapedLineBreaks(finding)).text;
  return [finding, read].some((text) => matchesPiiException(text, exceptions));
}
