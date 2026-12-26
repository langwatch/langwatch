/**
 * The words in given stretches of a text that could name a person, with no model: what is masked
 * when the model may not be asked. Reads more words as names than there are, never fewer by choice.
 * Spec: modules/data-privacy/specs/pii-read-around-patterns.feature
 */
import { redactionMarkerRanges } from "@langwatch/redaction";

import { coveringIn } from "./covering-ranges.rules.ts";
import { readEscapedLetters } from "./pii-escaped-letters.rules.ts";
import { findNames, searchedSpellingsOf, type TextRange } from "./pii-name-rule.rules.ts";
import { mergedRanges, readableViewOf } from "./pii-read-around.rules.ts";

const LETTER = String.raw`[\p{L}\p{M}]`;

/** Capitalised words, with what joins them into one name: "J.M. van der Berg-Smit". */
const CAPITALISED_RUN = new RegExp(
  String.raw`(?<![\p{L}\d_@])(?:\p{Lu}\.\s?){0,5}` +
    String.raw`(?:(?:van|von|de|der|den|des|het|ter|ten|te|el|al|la|le|di|da|dos|du|bin|'t)\s){0,3}` +
    String.raw`\p{Lu}${LETTER}{1,30}(?:[-'‑’]${LETTER}{1,30}){0,3}(?![\p{L}\d_@])`,
  "gu",
);

/** The words of labels and greetings, which stand where names do and never name anyone. */
const LABEL_WORDS: ReadonlySet<string> = new Set(
  `from to cc bcc sender subject re fw fwd dear hi hello kind best regards sincerely cheers name
  contact person author client customer date sent phone tel email mail van aan onderwerp betreft
  verzonden datum beste geachte hallo hoi dag met vriendelijke hartelijke groet groeten naam
  contactpersoon telefoon heer mevrouw mr mrs ms dr von an betreff datum gesendet liebe lieber de
  para objet asunto assunto the this that you we it if in on at for and or not our your please thank
  thanks redacted de het een dit dat wij ik u uw op bij voor en of niet graag bedankt`.split(/\s+/),
);

/** The likely names in `within`, and every other place of the text the same words stand. */
export function likelyNamesIn({
  text,
  within,
}: {
  text: string;
  within: readonly TextRange[];
}): TextRange[] {
  const view = readableViewOf(text);
  const whole = readEscapedLetters(view);
  const ordinary = lowerCaseWordsOf(whole.text);
  const names = new Set<string>();
  const found: TextRange[] = [];
  const isMarker = coveringIn(redactionMarkerRanges(text));
  for (const { start: from, end: to } of within) {
    const stretch = readEscapedLetters(view.slice(from, to));
    for (const match of stretch.text.matchAll(CAPITALISED_RUN)) {
      const words = match[0].split(/\s+/).filter((word) => /^\p{Lu}[\p{L}\p{M}]/u.test(word));
      if (words.every((word) => isOrdinary({ word, ordinary }))) continue;
      const place = stretch.sourceOf({
        start: match.index,
        end: match.index + match[0].length,
      });
      const range = { start: from + place.start, end: from + place.end };
      if (isMarker(range)) continue;
      found.push(range);
      for (const name of searchedSpellingsOf(match[0])) names.add(name);
    }
  }
  return mergedRanges([
    ...found,
    ...findNames({ text: whole.text, names }).map((match) => whole.sourceOf(match)),
  ]);
}

function isOrdinary({ word, ordinary }: { word: string; ordinary: ReadonlySet<string> }): boolean {
  const lower = word.normalize("NFC").toLowerCase();
  return LABEL_WORDS.has(lower) || ordinary.has(lower);
}

/** The words the text itself writes without a capital: "Schade" is no name beside "schade". */
export function lowerCaseWordsOf(view: string): ReadonlySet<string> {
  return new Set(
    view.normalize("NFC").match(/(?<![\p{L}\d_@./-])\p{Ll}[\p{Ll}'’-]{2,30}(?![\p{L}\d_@])/gu),
  );
}
