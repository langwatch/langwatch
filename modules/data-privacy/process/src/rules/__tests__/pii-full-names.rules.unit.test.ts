/** Spec: modules/data-privacy/specs/pii-local-names.feature */
import { describe, expect, it } from "vitest";

import { localNamesIn } from "../pii-local-names.rules.ts";

const segmenter = new Intl.Segmenter("zh", { granularity: "word" });

function peopleIn(text: string): string[] {
  return localNamesIn({ text, segmenter })
    .filter(({ entity }) => entity === "PERSON")
    .map(({ start, end }) => text.slice(start, end));
}

describe("given a name whose form gives it away", () => {
  /** @scenario "A surname with an apostrophe is found whole" */
  it.each([
    ["Kevin O'Neill called.", "Kevin O'Neill"],
    ["Kevin O’Neill called.", "Kevin O’Neill"],
    ["Mrs O'Neill called.", "O'Neill"],
    ["Mrs O’Neill called.", "O’Neill"],
    ["Paolo D'Amico ha chiamato.", "Paolo D'Amico"],
    ["Jeanne d’Arcy est là.", "Jeanne d’Arcy"],
    ["Customer: KEVIN O'NEILL", "KEVIN O'NEILL"],
    ["Julia Brandt’s order is late", "Julia Brandt’s"],
  ])("finds the name in %s", (text, name) => {
    expect(peopleIn(text)).toEqual([name]);
  });

  /** @scenario "A surname with an apostrophe is found whole" */
  it.each([
    "DON'T CALL, WE'RE CLOSED",
    "I’ll check, it’s late",
    "L'équipe d'accueil",
    "Aujourd'hui",
  ])("finds nothing in %s", (text) => {
    expect(peopleIn(text)).toEqual([]);
  });

  /** @scenario "A name is found by its form" */
  it.each([
    ["Please call Ludwig van der Meer today", "Ludwig van der Meer"],
    ["Llame a María de la Cruz hoy", "María de la Cruz"],
    ["Pablo García Márquez llamó", "Pablo García Márquez"],
    ["Anne-Marie Dupont a appelé", "Anne-Marie Dupont"],
    ["Bel J. de Vries terug", "J. de Vries"],
    ["This is from R. J. Cooper today", "R. J. Cooper"],
    ["Rossi, Marco", "Rossi, Marco"],
    ["van der Meer, Ludwig", "van der Meer, Ludwig"],
    ["Dr. de la Cruz is in", "de la Cruz"],
    ["Sig.ra Rossi è qui", "Rossi"],
  ])("finds the whole name in %s", (text, name) => {
    expect(peopleIn(text)).toEqual([name]);
  });

  /** @scenario "A name in small letters is found after words that announce it" */
  it.each([
    ["my name is john smith and I need help", "john smith"],
    ["ik heet jan de vries en ik wil een nieuwe pas", "jan de vries"],
    ["je m'appelle marie dupont et je voudrais une facture", "marie dupont"],
    ["mi chiamo paolo d'amico e ho una domanda", "paolo d'amico"],
  ])("finds the name in small letters in %s", (text, name) => {
    expect(peopleIn(text)).toEqual([name]);
  });

  /** @scenario "A name is found by its form" */
  it.each([
    "The director of the Van Gogh Museum shop, de la carte",
    "It is in Santiago de Compostela",
    "Version A. B. and C. of the plan",
    "my name is not on the list",
    "this is will be done tomorrow",
  ])("finds no whole name in %s", (text) => {
    expect(peopleIn(text).filter((name) => name.includes(" "))).toEqual([]);
  });

  /** @scenario "A person and a place beside each other are two findings" */
  it.each([
    ["Julia Brandt in Hamburg", "[PERSON] in [LOCATION]"],
    ["Julia Brandt from Hamburg", "[PERSON] from [LOCATION]"],
    ["Julia Brandt at Hamburg", "[PERSON] at [LOCATION]"],
    ["Marie Dupont à Lyon", "[PERSON] à [LOCATION]"],
    ["Marco Rossi e Milano", "[PERSON] e [LOCATION]"],
    ["Ana García, Madrid", "[PERSON], [LOCATION]"],
  ])("finds both in %s", (text, expected) => {
    let out = "";
    let at = 0;
    for (const { entity, start, end } of localNamesIn({ text, segmenter })) {
      out += `${text.slice(at, start)}[${entity}]`;
      at = end;
    }

    expect(out + text.slice(at)).toBe(expected);
  });

  /** @scenario "One mark or word repeated for a whole text is read as fast as any text" */
  it.each(["van der Maria-", "van der Berg-de ", "Julia-", "J.", "Rossi, Marco ", "my name is j."])(
    "reads a text of nothing but %s to its end",
    (piece) => {
      expect(() => peopleIn(piece.repeat(50_000 / piece.length))).not.toThrow();
    },
  );
});
