/**
 * What the word lists say of one word: whether it is a first name, a surname or a place, and
 * whether it is also an ordinary word. Sources: modules/data-privacy/process/WORD-LISTS-NOTICE.md
 */
import { brotliDecompressSync } from "node:zlib";

import { PLACE_PHRASES, WORDS_BY_FACTS } from "./pii-name-words.generated.ts";

/** How strongly the lists know a word as each kind; zero is not at all. */
export type NameFacts = Readonly<{
  /** By how many people bear it: 0 to 3. */
  given: number;
  surname: number;
  /** By how many people live there: 0 to 3. */
  place: number;
  /** By how often it is written in small letters, in the language that writes it most: 0 to 3. */
  ordinary: number;
  /** By how often it stands in the middle of a sentence with a capital: 0 to 2. */
  capital: number;
  /** Found after a case ending was taken off: "Beogradu" by "Beograd". */
  isInflected: boolean;
}>;

const UNKNOWN: NameFacts = {
  given: 0,
  surname: 0,
  place: 0,
  ordinary: 0,
  capital: 0,
  isInflected: false,
};

type WordLists = Readonly<{
  facts: ReadonlyMap<string, NameFacts>;
  /** "new york", and every first word of one, so few words are looked at twice. */
  phrases: ReadonlySet<string>;
  phraseStarts: ReadonlySet<string>;
}>;

let loaded: WordLists | undefined;

/**
 * The one state a rule holds. The lists are packed in the source, as they are several times larger
 * unpacked. They are unpacked at the first use, so a process that checks no name holds none. The
 * result depends on no input and never changes: each caller gets the same answer.
 */
function lists(): WordLists {
  loaded ??= readLists();
  return loaded;
}

function readLists(): WordLists {
  const facts = new Map<string, NameFacts>();
  for (const line of unpacked(WORDS_BY_FACTS).split("\n")) {
    const [code = "", ...words] = line.split(" ");
    const [given = 0, surname = 0, place = 0, ordinary = 0, capital = 0] = Array.from(code, Number);
    const shared = { given, surname, place, ordinary, capital, isInflected: false };
    for (const word of words) facts.set(word, shared);
  }
  const phrases = new Set(unpacked(PLACE_PHRASES).split("\n"));
  const phraseStarts = new Set(Array.from(phrases, (phrase) => phrase.split(" ", 1)[0] ?? ""));
  return { facts, phrases, phraseStarts };
}

function unpacked(packed: string): string {
  return brotliDecompressSync(Buffer.from(packed, "base64")).toString("utf8");
}

const POSSESSIVE = /^(.+)['’]s?$/u;
const ELIDED = /^(?:d|l|dell|all|nell|dall|o)['’](.+)$/u;
const BEYOND_ASCII = /[^\p{ASCII}]/u;

/** The facts of a word in small letters, by itself, without its 's or l', or without its ending. */
export function nameFactsOf(written: string): NameFacts {
  const { facts } = lists();
  const word = written.replaceAll("’", "'");
  const owner = facts.get(POSSESSIVE.exec(word)?.[1] ?? "");
  if (owner && isClearName(owner)) return owner;
  const bare = POSSESSIVE.exec(word)?.[1] ?? ELIDED.exec(word)?.[1] ?? word;
  return facts.get(word) ?? facts.get(bare) ?? inflectedFactsOf(word);
}

/** Slavic, Baltic and other names change their ending: "Đinđića" is "Đinđić", "Anny" is "Anna". */
function inflectedFactsOf(word: string): NameFacts {
  const { facts } = lists();
  if (word.length < 4) return UNKNOWN;
  const longestEnding = Math.min(BEYOND_ASCII.test(word) ? 3 : 2, word.length - 3);
  for (let ending = 1; ending <= longestEnding; ending += 1) {
    const stem = word.slice(0, -ending);
    for (const base of [stem, stem + "a", stem + "а"]) {
      const found = base === word ? undefined : facts.get(base);
      if (found && isClearName(found)) return { ...found, isInflected: true };
    }
  }
  return UNKNOWN;
}

function isClearName({ given, surname, place, ordinary }: NameFacts): boolean {
  return (given >= 2 || surname >= 1 || place >= 1) && ordinary < 2;
}

/** Whether a place name of several words starts with this one. */
export function startsPlacePhrase(word: string): boolean {
  return lists().phraseStarts.has(word);
}

export function isPlacePhrase(words: string): boolean {
  return lists().phrases.has(words);
}
