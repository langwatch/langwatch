/**
 * The strict check of one text in this process, with no service: likely names, and the identifiers
 * a pattern finds. It misses some names, so its callers mark what they store.
 * Spec: modules/data-privacy/specs/span-pii-redaction.feature
 */
import { PLATFORM_DEFAULT_DATA_PRIVACY } from "@langwatch/data-privacy-contract";
import { formatPiiMarker, redactionMarkerRanges } from "@langwatch/redaction";
import {
  findStrictOnlyIds,
  matchesPiiException,
  redactStringInTurns,
  type RedactionPolicy,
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
} from "./pii-analysis.rules.ts";
import { readEscapedCharacters } from "./pii-escaped-letters.rules.ts";
import { likelyNamesIn } from "./pii-likely-names.rules.ts";
import { maskRanges } from "./pii-redaction-split.rules.ts";

const NATIVE_FLOOR: RedactionPolicy = {
  pii: PLATFORM_DEFAULT_DATA_PRIVACY.pii,
  secrets: { enabled: false, customPatterns: [] },
};

type CheckedText = Readonly<{
  text: string;
  /** A model, provider or tool name, in which nothing is a person or a place. */
  isNameExempt: boolean;
}>;

/** What a call looks for: a level's identifiers, or the ones a custom rule chose. */
export type LocalCheckScope = Readonly<{
  level: PIIRedactionLevel;
  entities?: readonly string[] | undefined;
  /** The rule's do-not-redact exceptions, each matching a finding's whole text. */
  exceptions?: readonly RegExp[] | undefined;
}>;

/** Whole texts that are a span type or an HTTP method, written like a name in capitals. */
const FIXED_WORDS: ReadonlySet<string> = new Set(
  (
    "LLM CHAIN TOOL AGENT RETRIEVER EMBEDDING RERANKER GUARDRAIL EVALUATOR UNKNOWN " +
    "GET HEAD POST PUT PATCH DELETE OPTIONS CONNECT TRACE"
  ).split(" "),
);

/** Whether the scope asks for names or places, which this check only finds by their shape. */
export function asksForNames({ level, entities }: LocalCheckScope): boolean {
  return presidioEntitiesFor(level, entities).some((entity) => NAME_AND_PLACE_ENTITIES.has(entity));
}

/** The text with all this process can find masked; the same text where it found nothing. */
export async function locallyMaskedText({
  item,
  scope,
  hasNativeFloor,
}: {
  item: CheckedText;
  scope: LocalCheckScope;
  /** Whether the essential identifiers were already masked in this text. */
  hasNativeFloor: boolean;
}): Promise<string> {
  const { text } = hasNativeFloor
    ? item
    : await redactStringInTurns({ text: item.text, policy: NATIVE_FLOOR });
  const cleared = maskedText({
    item: { ...item, text },
    findings: likelyFindingsIn({ text, scope }),
    entities: presidioEntitiesFor(scope.level, scope.entities),
    exceptions: scope.exceptions,
  });
  return withWholeEscapes({ sent: text, cleared });
}

function likelyFindingsIn({
  text,
  scope,
}: {
  text: string;
  scope: LocalCheckScope;
}): PresidioFinding[] {
  if (!asksForNames(scope) || FIXED_WORDS.has(text)) return [];
  const isPerson = presidioEntitiesFor(scope.level, scope.entities).includes("PERSON");
  return likelyNamesIn({ text, within: [{ start: 0, end: text.length }] }).map((range) => ({
    entity_type: isPerson ? "PERSON" : "LOCATION",
    ...range,
    score: 1,
  }));
}

/** The text with its findings and the identifiers only the analyzer knew masked, markers kept. */
export function maskedText({
  item: { text, isNameExempt },
  findings,
  entities,
  exceptions = [],
}: {
  item: CheckedText;
  findings: readonly PresidioFinding[];
  /** The identifiers looked for by pattern; every one of them when absent. */
  entities?: readonly string[] | undefined;
  exceptions?: readonly RegExp[] | undefined;
}): string {
  const read = readEscapedCharacters(readEscapedLineBreaks(text));
  const ids = findStrictOnlyIds(read.text)
    .filter(({ entity }) => entities?.includes(entity) ?? true)
    .map(({ entity, ...range }) => ({
      entity_type: entity,
      ...read.sourceOf(range),
      score: 1,
    }));
  const kept = isNameExempt
    ? findings.filter(({ entity_type }) => !NAME_AND_PLACE_ENTITIES.has(entity_type))
    : findings;
  const markersAt = overlappingIn(redactionMarkerRanges(text));
  const wanted = [...kept, ...ids].filter(
    ({ start, end }) => !matchesPiiException(text.slice(start, end), exceptions),
  );
  const apart = wanted.flatMap((finding) =>
    subtractProtectedRanges(finding, markersAt(finding)).map((range) => ({ ...finding, ...range })),
  );
  const ranges = mergeOverlapping(apart);
  return maskRanges({ text, ranges, marker: formatPiiMarker });
}
