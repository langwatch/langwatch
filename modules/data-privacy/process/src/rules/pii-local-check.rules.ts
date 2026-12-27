/**
 * The strict check of one text in this process, with no service: likely names, and the identifiers
 * a pattern finds. It misses some names, so its callers mark what they store.
 * Spec: modules/data-privacy/specs/span-pii-redaction.feature
 */
import { PLATFORM_DEFAULT_DATA_PRIVACY } from "@langwatch/data-privacy-contract";
import { formatPiiMarker, redactionMarkerRanges } from "@langwatch/redaction";
import {
  findStrictOnlyIds,
  redactStringInTurns,
  type RedactionPolicy,
  subtractProtectedRanges,
} from "@langwatch/redaction/pii";
import type { PIIRedactionLevel } from "@langwatch/trace-contract";

import { overlappingIn } from "./covering-ranges.rules.ts";
import { readEscapedLineBreaks } from "./escaped-line-breaks.rules.ts";
import {
  mergeOverlapping,
  NAME_AND_PLACE_ENTITIES,
  type PresidioFinding,
  presidioEntitiesFor,
} from "./pii-analysis.rules.ts";
import { readEscapedCharacters } from "./pii-escaped-letters.rules.ts";
import { localNamesIn } from "./pii-local-names.rules.ts";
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
}>;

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
  return maskedText({
    item: { ...item, text },
    findings: likelyFindingsIn({ text, scope }),
    entities: presidioEntitiesFor(scope.level, scope.entities),
  });
}

function likelyFindingsIn({
  text,
  scope,
}: {
  text: string;
  scope: LocalCheckScope;
}): PresidioFinding[] {
  if (!asksForNames(scope)) return [];
  const entities = presidioEntitiesFor(scope.level, scope.entities);
  const read = readEscapedCharacters(readEscapedLineBreaks(text));
  return localNamesIn(read.text)
    .filter(({ entity }) => entities.includes(entity))
    .map(({ entity, ...range }) => ({ entity_type: entity, ...read.sourceOf(range), score: 1 }));
}

/** The text with its findings and the identifiers only the analyzer knew masked, markers kept. */
export function maskedText({
  item: { text, isNameExempt },
  findings,
  entities,
}: {
  item: CheckedText;
  findings: readonly PresidioFinding[];
  /** The identifiers looked for by pattern; every one of them when absent. */
  entities?: readonly string[] | undefined;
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
  const apart = [...kept, ...ids].flatMap((finding) =>
    subtractProtectedRanges(finding, markersAt(finding)).map((range) => ({ ...finding, ...range })),
  );
  const ranges = mergeOverlapping(apart);
  return maskRanges({ text, ranges, marker: formatPiiMarker });
}
