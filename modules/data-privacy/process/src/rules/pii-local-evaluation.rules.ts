/**
 * One evaluator or guardrail text checked in this process, answered as the PII model answers.
 * Spec: modules/data-privacy/specs/pii-local-evaluation.feature
 */
import type { PiiLocalEvaluation } from "@langwatch/data-privacy-contract";
import { STRICT_ONLY_PII_ENTITIES } from "@langwatch/redaction";
import {
  ESSENTIAL_PII_ENTITIES,
  findEssentialPiiInTurns,
  findStrictOnlyIds,
} from "@langwatch/redaction/pii";

import { overlappingIn } from "./covering-ranges.rules.ts";
import { readEscapedLineBreaks } from "./escaped-line-breaks.rules.ts";
import {
  codeUnitToCodepointConverter,
  mergeOverlapping,
  NAME_AND_PLACE_ENTITIES,
  type PresidioFinding,
} from "./pii-analysis.rules.ts";
import { readEscapedCharacters } from "./pii-escaped-letters.rules.ts";
import { namesInTurns } from "./pii-local-check.rules.ts";
import { maskRanges } from "./pii-redaction-split.rules.ts";

const LOOKED_FOR: ReadonlySet<string> = new Set([
  ...ESSENTIAL_PII_ENTITIES,
  ...STRICT_ONLY_PII_ENTITIES,
]);

/** Two letters of a script the word lists do not hold; one may be a drawing such as "ツ". */
const UNREAD_SCRIPT =
  /(?:(?![\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Greek}\p{Script=Arabic}\p{Script=Devanagari}\p{Script=Telugu}\p{Script=Han}\p{Script=Common}\p{Script=Inherited}])\p{L}\p{M}{0,8}){2}/u;

/** Every asked entity found by its pattern or by the word lists, in code points of the text. */
export async function locallyEvaluated({
  text,
  entities,
  segmenter,
}: {
  text: string;
  entities: readonly string[];
  segmenter: Intl.Segmenter;
}): Promise<PiiLocalEvaluation> {
  const asked = new Set(entities.map((entity) => entity.toUpperCase()));
  const read = readEscapedCharacters(readEscapedLineBreaks(text));
  const patterns = [
    ...(await findEssentialPiiInTurns({ text, entities: [...asked] })),
    ...findStrictOnlyIds(read.text)
      .filter(({ entity }) => asked.has(entity))
      .map(({ entity, start, end }) => ({ entity, ...read.sourceOf({ start, end }) })),
  ].map(({ entity, start, end }) => ({ entity_type: entity, start, end, score: 1 }));
  const found = [
    ...patterns,
    ...(await namesOutside({ text, asked, patterns, segmenter })),
  ].toSorted((a, b) => a.start - b.start);
  const toCodePoint = codeUnitToCodepointConverter(text);
  const hasUnreadScript = UNREAD_SCRIPT.test(read.text);
  return {
    kind: "answered",
    findings: found.map((finding) => ({
      ...finding,
      start: toCodePoint(finding.start),
      end: toCodePoint(finding.end),
    })),
    anonymized: maskRanges({
      text,
      ranges: mergeOverlapping(found),
      marker: (entity) => `<${entity}>`,
    }),
    notLookedFor: [...asked].filter(
      (entity) =>
        !LOOKED_FOR.has(entity) || (hasUnreadScript && NAME_AND_PLACE_ENTITIES.has(entity)),
    ),
  };
}

/** The asked names and places, without one that is part of an identifier, such as an email. */
async function namesOutside({
  text,
  asked,
  patterns,
  segmenter,
}: {
  text: string;
  asked: ReadonlySet<string>;
  patterns: readonly PresidioFinding[];
  segmenter: Intl.Segmenter;
}): Promise<PresidioFinding[]> {
  if (![...NAME_AND_PLACE_ENTITIES].some((entity) => asked.has(entity))) return [];
  const patternsAt = overlappingIn(patterns);
  return (await namesInTurns({ text, segmenter, isSureOnly: true })).filter(
    (name) =>
      asked.has(name.entity_type) &&
      !patternsAt(name).some(({ start, end }) => start < name.end && end > name.start),
  );
}
