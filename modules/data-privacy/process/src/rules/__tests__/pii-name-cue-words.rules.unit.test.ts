/** Spec: modules/data-privacy/specs/pii-local-names.feature */
import { describe, expect, it } from "vitest";

import { localNamesIn } from "../pii-local-names.rules.ts";
import * as cues from "../pii-name-cue-words.rules.ts";
import { ADDRESS_BOOKS, type AddressBook, textsOf } from "./made-up-addresses.fixture.ts";

const segmenter = new Intl.Segmenter("zh", { granularity: "word" });

function hides({ text, name }: { text: string; name: string }): boolean {
  const start = text.indexOf(name);
  const found: { start: number; end: number }[] = localNamesIn({ text, segmenter });
  return found.some((range) => range.start <= start && start + name.length <= range.end);
}

const listOfNames = (names: string) => names.trim().split(/\s+/);
const HALVES = ["tune", "check"] as const;
const isLetter = (sign: string) => /[\p{L}\p{M}]/u.test(sign);

/** For every letter of a text: is it hidden? */
function lettersOf(text: string): { at: number; isHidden: boolean }[] {
  const found: { start: number; end: number }[] = localNamesIn({ text, segmenter });
  return Array.from({ length: text.length }, (_, at) => ({
    at,
    isHidden: found.some(({ start, end }) => start <= at && at < end),
  })).filter(({ at }) => isLetter(text.charAt(at)));
}

function shareOfPlacesFound(book: AddressBook): number {
  const texts = HALVES.flatMap((half) => textsOf({ book, half }).withPlace);
  const found = texts.flatMap(({ text, places }) => {
    const letters = lettersOf(text);
    return places.map(({ start, end }) =>
      letters.every(({ at, isHidden }) => isHidden || at < start || at >= end),
    );
  });
  return found.filter(Boolean).length / found.length;
}

function shareOfPlainTextHidden(book: AddressBook): number {
  const letters = HALVES.flatMap((half) => textsOf({ book, half }).plain).flatMap(lettersOf);
  return letters.filter(({ isHidden }) => isHidden).length / letters.length;
}

/** Hindi, Telugu and Chinese have no capitals, and no word beside a street makes it a name. */
const WITH_CAPITALS = ADDRESS_BOOKS.filter(
  ({ language }) => !["Hindi", "Telugu", "Chinese"].includes(language),
);

const { CUE_WORDS, INNER_CAPITAL_STARTS, JOINING_WORDS, ...oneWordLists } = cues;
const kinds = Object.entries(CUE_WORDS).map(([kind, words]) => ({ kind, words: words.split(" ") }));

describe("the words beside a name", () => {
  it.each(kinds)("$kind words are single, in small letters and NFC", ({ words }) => {
    expect(words.length).toBeGreaterThan(20);
    expect(words.filter((word) => word === "" || /\s/.test(word))).toEqual([]);
    expect(words.filter((word) => word !== word.normalize("NFC").toLowerCase())).toEqual([]);
  });

  it("holds each word once", () => {
    const all = kinds.flatMap(({ words }) => words);
    expect(all.filter((word, at) => all.indexOf(word) !== at)).toEqual([]);
  });

  it("has short lists that read as they are inside an expression", () => {
    const lists = [INNER_CAPITAL_STARTS, JOINING_WORDS, ...Object.values(oneWordLists)];
    for (const list of lists) {
      expect(list.length).toBeGreaterThan(0);
      expect(list.filter((word) => word === "" || /[.*+?^${}()|[\]\\]/.test(word))).toEqual([]);
    }
  });

  it.each([
    ["after a title", "we asked Dr. Marlowe Finch", "Marlowe Finch"],
    ["after a greeting", "Beste Marijke,", "Marijke"],
    ["after a word that names", "Mein Name ist Hannelore Voss", "Hannelore Voss"],
    ["with a joining word", "Hij heet Gerben van der Berg.", "Gerben van der Berg"],
    ["with an inner capital", "asked Colm McGarrity today", "Colm McGarrity"],
  ])("hides a person %s", (_, text, name) => {
    expect(hides({ text, name })).toBe(true);
  });

  it.each([
    ["after a preposition", "Ik woon in Eindhoven", "Eindhoven"],
    ["as a street", "Bezoek ons op de Molenstraat 14", "Molenstraat"],
    ["in a JSON value", '{"city": "Rotterdam"}', "Rotterdam"],
  ])("hides a place %s", (_, text, name) => {
    expect(hides({ text, name })).toBe(true);
  });

  it.each(WITH_CAPITALS)("finds most made-up addresses in $language", (book) => {
    expect(shareOfPlacesFound(book)).toBeGreaterThan(0.7);
  });

  it.each(ADDRESS_BOOKS)("leaves $language text without a place nearly whole", (book) => {
    expect(shareOfPlainTextHidden(book)).toBeLessThan(0.07);
  });

  it.each([
    ["Italian", "Una casa nel Salento.", "Salento"],
    ["Italian", "Ci vediamo in piazza del Popolo.", "Popolo"],
    ["Spanish", "Viene del Bierzo.", "Bierzo"],
    ["Portuguese", "Viajou pelo Pantanal.", "Pantanal"],
    ["German", "Wir fahren ins Allgäu.", "Allgäu"],
    ["French", "Un voyage au Portugal.", "Portugal"],
  ])("finds a place after a joined preposition in %s: %s", (_, text, name) => {
    expect(hides({ text, name })).toBe(true);
  });

  it.each(
    listOfNames(`
      Julia Claude Ruby Christian Frans Bert Roman German Siri Alexa Ram Tim Mia Hans Elke Jan Julio
      Maja Augusta Domingo Avril
    `),
  )("hides the first name %s, which is also another word", (first) => {
    for (const text of [`Ich heiße ${first} Brandt.`, `Did you ask ${first} Brandt?`]) {
      expect(hides({ text, name: `${first} Brandt` }), text).toBe(true);
    }
  });

  it.each([
    "The meeting is in April.",
    "It opens in June, not on May 5.",
    "We met in May and in August.",
  ])("leaves %j as it is", (text) => {
    expect(localNamesIn({ text, segmenter })).toEqual([]);
  });

  it.each([
    ["It was late. Julia came home.", "Julia"],
    ["Christian called about the order.", "Christian"],
  ])("hides the lone first name in %j", (text, name) => {
    expect(hides({ text, name })).toBe(true);
  });

  it.each([
    "Ask Claude to review it.",
    "You are Claude, a helpful assistant.",
    "Written in Ruby.",
    "Siri, Alexa",
    "French, German and Dutch",
    "Jan 5",
  ])("leaves the product, language or month in %j readable", (text) => {
    expect(localNamesIn({ text, segmenter })).toEqual([]);
  });

  it.each(["The meeting is on Monday in March.", "Python and Docker are used here."])(
    "leaves %j as it is",
    (text) => {
      expect(localNamesIn({ text, segmenter })).toEqual([]);
    },
  );
});
