/**
 * The names the model found in one text of a trace's batch, masked in its other texts. A lone name
 * that is also an ordinary word stays; whole, as in "Hope Bakker", it is masked everywhere.
 * Spec: modules/data-privacy/specs/pii-read-around-patterns.feature
 */
import { redactionMarkerRanges } from "@langwatch/redaction";

import type { PresidioFinding } from "./pii-analysis.rules.ts";
import { lowerCaseWordsOf } from "./pii-likely-names.rules.ts";
import {
  findNames,
  isUncasedName,
  searchedNamesOf,
  type TextRange,
} from "./pii-name-rule.rules.ts";
import { ORDINARY_NAME_WORDS } from "./pii-ordinary-names.rules.ts";
import { readableViewOf } from "./pii-read-around.rules.ts";

const NAME_ENTITY = "PERSON";
const NAME_RULE_SCORE = 1;

/** "M." or "J.P.", which beside an ordinary word makes it a name. */
const INITIALS = /^(?:\p{Lu}\.)+$/u;

/** A name in letters without a case matches inside other words, so a short one is left. */
const MIN_UNCASED_LETTERS = 3;

/** How a letter outside ASCII is written in JSON, and in JSON inside JSON. */
const ESCAPES = ["\\u", "\\\\u"] as const;

type TextFindings = Readonly<{ text: string; findings: readonly PresidioFinding[] }>;

/** Each text's findings and the batch's `names` in it; `names` are as the model found them. */
export function withNamesAcrossTexts({
  texts,
  names,
}: {
  texts: readonly TextFindings[];
  names: ReadonlySet<string>;
}): PresidioFinding[][] {
  if (names.size === 0) return texts.map(({ findings }) => [...findings]);
  const views = texts.map(({ text }) => readableViewOf(text));
  const searched = searchedAcrossTexts({ names, views });
  return texts.map(({ text, findings }, index) => {
    const taken = [...redactionMarkerRanges(text), ...findings.filter(isName)];
    const added = findNames({ text: views[index] ?? text, names: searched })
      .filter((match) => !taken.some((range) => covers({ range, match })))
      .map(({ start, end }) => ({
        entity_type: NAME_ENTITY,
        start,
        end,
        score: NAME_RULE_SCORE,
      }));
    return [...findings, ...added].toSorted((a, b) => a.start - b.start || a.end - b.end);
  });
}

function isName(finding: PresidioFinding): boolean {
  return finding.entity_type === NAME_ENTITY;
}

function covers({ range, match }: { range: TextRange; match: TextRange }): boolean {
  return range.start <= match.start && range.end >= match.end;
}

/** What the names are searched as in the texts, escaped letters included. */
function searchedAcrossTexts({
  names,
  views,
}: {
  names: ReadonlySet<string>;
  views: readonly string[];
}): ReadonlySet<string> {
  const written = new Set(views.flatMap((view) => [...lowerCaseWordsOf(view)]));
  const isOrdinary = (word: string) => {
    const lower = word.toLowerCase();
    return ORDINARY_NAME_WORDS.has(lower) || written.has(lower);
  };
  const forms = [...names].flatMap((name) => spreadFormsOf({ name, isOrdinary }));
  return new Set(forms.flatMap(writtenFormsOf));
}

/** The whole name where two words or initials make it one, and each word that is only a name. */
function spreadFormsOf({
  name,
  isOrdinary,
}: {
  name: string;
  isOrdinary: (word: string) => boolean;
}): string[] {
  const trimmed = name.trim();
  if (isUncasedName(trimmed)) {
    return Array.from(trimmed).length >= MIN_UNCASED_LETTERS ? [trimmed] : [];
  }
  const words = searchedNamesOf(trimmed);
  const initials = trimmed.split(/\s+/).filter((word) => INITIALS.test(word));
  const isWhole = words.length > 0 && words.length + initials.length > 1;
  return [...(isWhole ? [trimmed] : []), ...words.filter((word) => !isOrdinary(word))];
}

/** The name as it is, and with its letters outside ASCII as JSON may escape them. */
function writtenFormsOf(name: string): string[] {
  if (!/[\u0080-\uffff]/.test(name)) return [name];
  const written = (escape: string, code: (hex: string) => string) =>
    name.replace(
      /[\u0080-\uffff]/g,
      (letter) => escape + code(letter.charCodeAt(0).toString(16).padStart(4, "0")),
    );
  const escaped = ESCAPES.flatMap((escape) => [
    written(escape, (hex) => hex),
    written(escape, (hex) => hex.toUpperCase()),
  ]);
  return [name, ...escaped];
}
