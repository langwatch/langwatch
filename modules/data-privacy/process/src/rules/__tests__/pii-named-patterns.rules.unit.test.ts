/** Spec: modules/data-privacy/specs/pii-read-around-patterns.feature */
import { describe, expect, it } from "vitest";

import { type NamedPattern, namedPatternsOf } from "../pii-named-patterns.rules.ts";
import { matcherOf, windowsAround } from "../pii-read-around.rules.ts";
import { LETTERS_WITHOUT_A_PERSON, MADE_UP_LETTERS } from "./made-up-letters.fixture.ts";

const ALL: readonly NamedPattern[] = [
  "sign_off",
  "mail_header",
  "greeting",
  "contact_person",
  "initials",
  "full_name",
];

function readBy(names: readonly NamedPattern[], text: string): string[] {
  const matchers = names.flatMap((name) =>
    namedPatternsOf(name).map(({ expression, ...reach }) => ({
      ...reach,
      matcher: matcherOf(expression),
    })),
  );
  const { windows, unsearched } = windowsAround({ text, matchers });
  expect(unsearched).toBeUndefined();
  return windows.map(({ start, end }) => text.slice(start, end));
}

const isRead = ({ by, text, person }: { by: NamedPattern; text: string; person: string }) =>
  readBy([by], text).some((stretch) => stretch.includes(person));

describe("namedPatternsOf", () => {
  describe("given made-up letters in ten languages", () => {
    /** @scenario "Each named pattern finds its place in invented letters" */
    it.each(MADE_UP_LETTERS)("reads the person in the $language $by: $text", ({ by, text }) => {
      const persons = [...text.matchAll(/‹([^›]+)›/g)].map(([, person]) => person ?? "");
      const plain = text.replaceAll(/[‹›]/g, "");
      expect(persons.filter((person) => !isRead({ by, text: plain, person }))).toEqual([]);
    });

    it("reads letters without a person hardly at all", () => {
      const whole = LETTERS_WITHOUT_A_PERSON.join("").length;
      const read = LETTERS_WITHOUT_A_PERSON.flatMap((text) => readBy(ALL, text)).join("").length;
      expect(read / whole).toBeLessThan(0.1);
    }, 20_000);
  });

  describe("given a label, title or role before a person", () => {
    it.each([
      ["Policyholder: Wendel Abara", "Wendel Abara"],
      ["we spoke to Dr. Anders about it", "Anders"],
      ["we spoke to Mr. Julio Garcia about it", "Julio Garcia"],
      ["Contact: Mia", "Mia"],
      ["**First Name:** Ilka", "Ilka"],
      ["| Last Name          | Drummond   |", "Drummond"],
      ["Contactpersoon: mevrouw J. Tersteeg", "Tersteeg"],
      ["Ansprechpartner: Veit Morgenroth", "Veit Morgenroth"],
      ["Prénom : Capucine", "Capucine"],
      ["Apellidos: Larrañaga", "Larrañaga"],
      ["Cognome: Tessitore", "Tessitore"],
      ["Sobrenome: Figueiroa", "Figueiroa"],
      ["we spoke to Dr. Vandermeer about it", "Vandermeer"],
      ["the claimant, Osric Pell, was not at home", "Osric Pell"],
      ["Der Kunde Holtkamp wartet", "Holtkamp"],
      ["my name is anouk verstraete and I moved", "anouk verstraete"],
      ['{"customer_name": "ana lucia prado"}', "ana lucia prado"],
      ["Yesterday Ingeborg has paid. Ingeborg has a receipt.", "Ingeborg"],
      ["This is about Mireille's new car", "Mireille"],
    ])("reads the name in %s", (text, person) => {
      expect(isRead({ by: "contact_person", text, person })).toBe(true);
    });

    it.each([
      "Product Name: Kettle",
      "Patient Information",
      '{"name": "get_weather", "description": "Gets the weather"}',
      "Policyholder Signature: ____________",
    ])("reads nothing in %s", (text) => {
      expect(readBy(["contact_person"], text)).toEqual([]);
    });
  });

  describe("given a greeting", () => {
    it.each([
      ["Dear Mia,", "Mia"],
      ["Hello Mark", "Mark"],
    ])("reads the name in %s, though it is also an ordinary word", (text, person) => {
      expect(isRead({ by: "greeting", text, person })).toBe(true);
    });

    it.each(["Hello World", "Dear Customer,", "How To Order"])("reads nothing in %s", (text) => {
      expect(readBy(["greeting"], text)).toEqual([]);
    });
  });

  describe("given a person in JSON", () => {
    it.each([
      ['{"from":"Lorna Bickerstaff"}', "mail_header"],
      ['{"from":"Lorna"}', "mail_header"],
      ['{"sender":"Lorna"}', "mail_header"],
      ['{"sender": "Lorna"}', "contact_person"],
      ['{"person":"Lorna"}', "contact_person"],
      ['{"to": ["Pim", "Lorna"]}', "mail_header"],
      ['{"from":{"name":"Lorna","id":7}}', "mail_header"],
      ['{"replyTo":"Lorna <lorna@example.org>"}', "mail_header"],
      ['{\\"sender\\": \\"Lorna\\"}', "mail_header"],
      ['{"assignedTo":"Ms. Lorna Pell"}', "contact_person"],
      ['{"klant":"Lorna"}', "contact_person"],
      ['{"Ansprechpartner":"Lorna"}', "contact_person"],
      ['{"empfänger":"Lorna"}', "mail_header"],
      ['{"participants":["Ana","Bo","Lorna"]}', "contact_person"],
    ] as const)("reads the name in %s by %s", (text, by) => {
      expect(isRead({ by, text, person: "Lorna" })).toBe(true);
    });

    it.each([
      '{"sender":"system"}',
      '{"sender":"System"}',
      '{"from":"Billing Service"}',
      '{"from":"BillingService"}',
      '{"sender":"noreply@example.org"}',
      '{"from":"12 Lindley Street"}',
      '{"to":"Lindley Street"}',
      '{"to":"Kerkstraat"}',
      '{"person":"P-10293"}',
      '{"person":"usr_81ab"}',
      '{"user":"Admin"}',
      '{"from":"2024-01-02"}',
      '{"to":"https://example.org"}',
      '{"client":"Chrome"}',
      '{"contact":"Support Team"}',
      '{"from":"EUR","to":"USD"}',
      '{"host":"localhost"}',
      '{"from":"Monday"}',
    ])("reads nothing in %s", (text) => {
      expect(readBy(["mail_header", "contact_person"], text)).toEqual([]);
    });
  });

  describe("given initials beside a surname", () => {
    it.each([
      ["signed by J. Oosterling", "Oosterling"],
      ["zie ook A.B. van der Laan", "van der Laan"],
      ["(Kowalczyk, M. 2019)", "Kowalczyk"],
      ["with Harriet Q. Lund there", "Harriet Q. Lund"],
    ])("reads the surname in %s", (text, person) => {
      expect(isRead({ by: "initials", text, person })).toBe(true);
    });

    it.each(["A. Introduction", "the U.S. Army", "at 9 a.m. Monday"])(
      "reads nothing in %s",
      (text) => {
        expect(readBy(["initials"], text)).toEqual([]);
      },
    );
  });

  describe("given words in a row", () => {
    it.each([
      ["then Tobias Wennerholm rang", "Tobias Wennerholm"],
      ["met Ruud van den Boogaard gesproken", "Ruud van den Boogaard"],
      ["SIGNED BY MARGOT TILLEMANS", "MARGOT TILLEMANS"],
      ["avec Anne-Sophie d'Aubrac hier", "Anne-Sophie d'Aubrac"],
      ["звонила Дарья Лебедева утром", "Дарья Лебедева"],
      ["with Siobhán O'Malley there", "Siobhán O'Malley"],
    ])("reads the full name in %s", (text, person) => {
      expect(isRead({ by: "full_name", text, person })).toBe(true);
    });

    it.each([
      "Health Insurance Company",
      "Next Monday Morning",
      "Terms And Conditions",
      "TOTAL AMOUNT DUE",
      "12 Lindley Street",
      "the PayRoll Tool",
    ])("reads nothing in %s", (text) => {
      expect(readBy(["full_name"], text)).toEqual([]);
    });
  });

  it("gives every expression the g flag and a bounded reach", () => {
    for (const { expression, unit, before, after } of ALL.flatMap(namedPatternsOf)) {
      expect(expression.flags).toContain("g");
      expect(Math.max(before, after)).toBeLessThanOrEqual(unit === "lines" ? 20 : 1_000);
      const bare = expression.source.replaceAll(/\\.|\[[^\]]*\]/g, "");
      expect(/[*+]/.test(bare), expression.source.slice(0, 80)).toBe(false);
    }
  });
});
