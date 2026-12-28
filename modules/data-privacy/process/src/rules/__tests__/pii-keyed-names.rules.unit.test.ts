/** Spec: modules/data-privacy/specs/pii-local-names.feature */
import { describe, expect, it } from "vitest";

import { keyedNamesIn, namesOfAttribute } from "../pii-keyed-names.rules.ts";

const foundIn = (text: string): string[] =>
  keyedNamesIn(text).map(({ start, end }) => text.slice(start, end));

const FIRST_NAMES = ["April", "Mark", "Grace", "Faith", "Will", "Rose", "Quimby"];
const LAST_NAMES = ["Young", "Brown", "O'Neill", "O’Neill", "van der Berg", "Müller-Lüdenscheidt"];

const FIRST_NAME_KEYS = [
  "firstName first_name FirstName first-name FIRST_NAME givenName given_name middleName",
  "voornaam Vorname prénom prenom primer_nombre primeiro_nome customerFirstName user.firstName",
]
  .join(" ")
  .split(" ");
const LAST_NAME_KEYS = [
  "lastName last_name LastName surname familyName family_name fullName full_name patient_name",
  "achternaam Nachname nom_de_famille apellido cognome sobrenome contactName",
]
  .join(" ")
  .split(" ");

/** A field and its value as a trace writes them. */
const WAYS: readonly ((key: string, value: string) => string)[] = [
  (key, value) => JSON.stringify({ [key]: value }),
  (key, value) => JSON.stringify({ customer: { id: 7, person: { [key]: value } } }, null, 2),
  (key, value) => JSON.stringify({ arguments: JSON.stringify({ [key]: value, plan: "gold" }) }),
  (key, value) => `{'${key}': "${value}", 'plan': 'gold'}`,
  (key, value) => `<${key}>${value}</${key}>`,
  (key, value) => `${key}: ${value}\nplan: gold`,
];

describe("given a field that says it holds a person's name", () => {
  /** @scenario "The value of a field for a person's name is hidden, whatever the word" */
  it.each([
    ...FIRST_NAME_KEYS.map((key) => ({ key, values: FIRST_NAMES })),
    ...LAST_NAME_KEYS.map((key) => ({ key, values: LAST_NAMES })),
  ])("finds the whole value under $key", ({ key, values }) => {
    const missed = values
      .flatMap((value) => WAYS.map((write) => ({ value, text: write(key, value) })))
      .filter(({ value, text }) => foundIn(text).join() !== value);

    expect(missed).toEqual([]);
  });

  /** @scenario "The value of a field for a person's name is hidden, whatever the word" */
  it("finds each name of a list and of a line with two fields", () => {
    expect(foundIn('{"firstName": ["April", "Mark"]}')).toEqual(["April", "Mark"]);
    expect(foundIn("first_name=april&last_name=young")).toEqual(["april", "young"]);
    expect(foundIn("First name: April Last name: Young")).toEqual(["April", "Young"]);
  });

  /** @scenario "The value of a field for a person's name is hidden, whatever the word" */
  it("finds the whole value of an attribute with such a name", () => {
    const found = namesOfAttribute({ text: "April", attributeName: "customer.first_name" });

    expect(found).toEqual([{ start: 0, end: 5 }]);
    expect(namesOfAttribute({ text: "April", attributeName: "report.month" })).toEqual([]);
    expect(namesOfAttribute({ text: "April", attributeName: "company.full_name" })).toEqual([]);
  });

  /** @scenario "A field for the name of a thing keeps its value" */
  it.each([
    '{"productName":"April"}',
    '{"product_full_name":"Grace Hopper GPU"}',
    '{"companyFullName":"Rose Partners"}',
    '{"repository_full_name":"mark/tools"}',
    '{"file_name":"April"}',
    '{"username":"admin"}',
    '{"month":"April"}',
    '{"firstName":""}',
    '{"firstName":null,"month":"April"}',
    '{"first_name":"string","last_name":"optional"}',
    '{"columns":["first_name","last_name"]}',
    '{"fullName":"user can reset the order"}',
    "firstName: string;",
    "const lastName = getName(user)",
  ])("finds nothing in %s", (text) => {
    expect(foundIn(text)).toEqual([]);
  });
});
