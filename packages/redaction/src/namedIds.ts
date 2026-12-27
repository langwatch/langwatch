import { isRegisteredIban, ibanValid } from "./essentialPii.ts";
import { NAMED_ID_MARKER_ENTITY } from "./markers.ts";
import { nlBsnValid } from "./nationalIdChecks.ts";
import { isNamedNearby } from "./strictOnlyIds.ts";

/**
 * Identifiers with no fixed shape of their own, such as passport, driving licence, medical record
 * and customer numbers. Each is found only straight after the words that name it.
 */

/** What announces an identifier, in the languages the name lists are written in. */
const ID_NAMES = [
  // English
  "passport",
  "driv(?:er|ing)(?:['’]?s)?[ _-]?licen[cs]e",
  "(?:id|identity|identification)[ _-]?card",
  "national[ _-]?id(?:entity)?",
  "medical[ _-]?record",
  "mrn",
  "health[ _-]?(?:plan|insurance)(?:[ _-]?(?:beneficiary|member))?",
  // No space before "id" here: a "Policy ID" in prose is often the name of a document.
  "(?:policy|claim)[_-]?id(?![a-z])",
  "(?:customer|patient|employee|member|beneficiary)(?=[ _-]?(?:id|no|nr|num|number|#)(?![a-z]))",
  "(?:policy|claim)(?=[ _-]?(?:no|nr|num|number)(?![a-z]))",
  "(?:certificate|certification|professional)[ _/-]{0,3}licen[cs]e",
  "licen[cs]e(?=[ _-]?(?:no|number|#)(?![a-z]))",
  "(?:licen[cs]e|number|registration)[ _-]?plate",
  "vehicle[ _-]?(?:identifier|identification|registration)",
  "vin",
  "social[ _-]?security",
  "tax(?:payer)?[ _-]?(?:id|identification|number)",
  // German
  "(?:reise)?pass(?=[ _-]?(?:nummer|nr))",
  "reisepass",
  "(?:personal)?ausweis",
  "führerschein",
  "(?:kunden|personal|mitarbeiter|patienten|versicherten|sozialversicherungs|steuer)(?=[ _-]?(?:nummer|nr|id))",
  "(?:kfz-?)?kennzeichen",
  // Dutch
  "paspoort",
  "rijbewijs",
  "(?:identiteits|id-?)kaart",
  "(?:klant|relatie|personeels|pati[eë]nt|polis|schade|claim|dossier)(?=[ _-]?(?:nummer|nr|id))",
  "kenteken",
  "(?:bsn|burger ?service ?nummer)",
  // French
  "passeport",
  "permis de conduire",
  "carte (?:nationale )?d['’]identité",
  "(?:numéro|n°|code) (?:de |du )?(?:client|patient|salarié)",
  "matricule",
  "(?:plaque d['’])?immatriculation",
  "sécurité sociale",
  "numéro fiscal",
  // Spanish
  "pasaporte",
  "(?:permiso|licencia|carn[eé]t?) de conduc(?:ir|ción)",
  "(?:documento|tarjeta|carn[eé]t?) (?:nacional )?de identidad",
  "dni",
  "número de identificación",
  "(?:número|código) de (?:cliente|paciente|empleado)",
  "historia clínica",
  "matrícula",
  "seguridad social",
  // Italian
  "passaporto",
  "patente(?: di guida)?",
  "carta d['’]identità",
  "(?:numero|codice) (?:di )?(?:cliente|paziente|dipendente)",
  "cartella clinica",
  "matricola",
  "targa",
  "codice fiscale",
  // Hindi
  "पासपोर्ट",
  "ड्राइविंग लाइसेंस",
  "पहचान पत्र",
  "(?:आईडी|आधार) कार्ड",
  "(?:ग्राहक|कर्मचारी|मरीज) (?:आईडी|संख्या|नंबर)",
  // Telugu
  "పాస్‌?పోర్ట్",
  "డ్రైవింగ్ లైసెన్స్",
  "గుర్తింపు కార్డు?",
  "ఐడి కార్డ్",
  "(?:కస్టమర్|ఉద్యోగి|రోగి) (?:ఐడి|నంబర్|సంఖ్య)",
];

/** What may stand between the name and the identifier: "number", "is", a colon, quotes. */
const LINK =
  "(?:[\\s\"'\\\\*_:=#|()<>-]|(?:numbers?|num|no\\.?|nr\\.?|id|code|of|is|was|nummer|ist|lautet|" +
  "numéro|n°|est|número|numero|es|è|di guida|संख्या|नंबर|నంబర్|సంఖ్య)(?![\\p{L}\\d])){1,30}";

const NAMED = new RegExp(`(?<![\\p{L}\\d])(?:${ID_NAMES.join("|")})${LINK}`, "giu");
const NAMED_BANK_CODE = new RegExp(
  `(?<![\\p{L}\\d])(?:(?:swift[ _/-]{0,3})?bic|swift(?=[ _-]?(?:code|number|no|id)(?![a-z]))|swift(?=["'*\\s]{0,4}[:=|]))${LINK}`,
  "giu",
);

/** Capitals and digits, where a part after a space or a full stop holds a digit; or one word. */
const ID_VALUE =
  /(?:[A-Z\d](?:[A-Z\d]|[-/](?=[A-Z\d])|[. ](?=[A-Z\d]{0,12}\d)){4,23}|[a-z\d](?:[a-z\d]|[-_/](?=[a-z\d])){4,23})(?![-_/]?[\p{L}\d])/uy;
const BANK_CODE = /[A-Z]{6}[A-Z\d]{2}(?:[A-Z\d]{3})?(?![-_/]?[\p{L}\d])/uy;
const DATE = /^(?:\d{4}[-/. ]\d{1,2}[-/. ]\d{1,2}|\d{1,2}[-/. ]\d{1,2}[-/. ]\d{2,4})$/;

function isIdentifier(raw: string): boolean {
  return raw.replace(/\D/g, "").length >= 3 && !DATE.test(raw);
}

function valuesAfter({
  text,
  named,
  value,
  isLeft = () => false,
}: {
  text: string;
  named: RegExp;
  value: RegExp;
  /** Whether the number after these words stays. */
  isLeft?: (words: string) => boolean;
}): { raw: string; start: number }[] {
  const found = Array.from(text.matchAll(named)).flatMap(({ 0: words, index }) => {
    if (isLeft(words)) return [];
    const start = index + words.length;
    const read = new RegExp(value);
    read.lastIndex = start;
    const raw = read.exec(text)?.[0];
    return raw === undefined ? [] : [{ raw, start }];
  });
  // "MRN MRN-1234567" names the number twice; the whole of it counts.
  return found.filter(({ start }, index) => {
    const before = found[index - 1];
    return before === undefined || start >= before.start + before.raw.length;
  });
}

/** An IBAN written in groups of four, up to where its country's length ends. */
const GROUPED_IBAN = /\b[A-Z]{2}\d{2}(?:[ -][A-Z\d]{4}){2,7}(?:[ -][A-Z\d]{1,3})?(?![A-Z\d])/g;

function groupedIbans(text: string): { raw: string; start: number }[] {
  return Array.from(text.matchAll(GROUPED_IBAN)).flatMap(({ 0: groups, index: start }) => {
    const ends = Array.from(groups.matchAll(/[ -]|$/g), ({ index }) => index);
    const raw = ends
      .map((end) => groups.slice(0, end))
      .find((iban) => isRegisteredIban(iban) && ibanValid(iban.replaceAll("-", "")));
    return raw === undefined ? [] : [{ raw, start }];
  });
}

/** A Dutch citizen service number, as nine digits or in groups: order numbers look like it too. */
const CITIZEN_NUMBER = /(?<![\d.,-])(?:\d{3}[ .]?\d{3}[ .]?\d{3}|\d{4} \d{2} \d{3})(?![.,-]?\d)/g;
const CITIZEN_NUMBER_NAMES = ["bsn", "burger ?service ?nummer", "sofi-?nummer"];

function citizenNumbers(text: string): { raw: string; start: number }[] {
  return Array.from(text.matchAll(CITIZEN_NUMBER), ({ 0: raw, index: start }) => ({
    raw,
    start,
  })).filter(({ raw, start }) => {
    const range = { start, end: start + raw.length };
    return nlBsnValid(raw) && isNamedNearby({ text, range, words: CITIZEN_NUMBER_NAMES });
  });
}

const CUSTOMER_ID = /^customer[_-]?id(?![a-z])/i;

/** Traces are grouped by the customer id in their metadata, so it has to stay readable there. */
const isMetadata = (attributeName: string) => /metadata/i.test(attributeName);

/** The longest attribute value read as one number under the attribute's own name. */
const MAX_NAMED_VALUE_LENGTH = 64;

/** A short value written after the last part of its attribute's name, as a sentence would be. */
function labelOf({ text, attributeName }: { text: string; attributeName: string }): string {
  const name = attributeName.slice(attributeName.lastIndexOf(".") + 1);
  const isRead = text.length <= MAX_NAMED_VALUE_LENGTH && !CUSTOMER_ID.test(name);
  return isRead ? `${name}: ` : "";
}

/**
 * The identifiers that the essential patterns leave: a number straight after the words that name
 * it, an IBAN in groups, and a Dutch citizen service number near its name. The attribute that
 * holds the text names it too.
 */
export function findNamedIds({
  text: value,
  attributeName = "",
}: {
  text: string;
  attributeName?: string | undefined;
}): { entity: string; start: number; end: number }[] {
  const label = labelOf({ text: value, attributeName });
  const text = label + value;
  const isLeft = (words: string) => isMetadata(attributeName) && CUSTOMER_ID.test(words);
  const named = [
    ...valuesAfter({ text, named: NAMED, value: ID_VALUE, isLeft }).filter(({ raw }) =>
      isIdentifier(raw),
    ),
    ...valuesAfter({ text, named: NAMED_BANK_CODE, value: BANK_CODE }),
  ];
  return [
    { entity: "NL_BSN", found: citizenNumbers(text) },
    { entity: "IBAN_CODE", found: groupedIbans(text) },
    { entity: NAMED_ID_MARKER_ENTITY, found: named },
  ].flatMap(({ entity, found }) =>
    found
      .map(({ raw, start }) => ({ raw, start: start - label.length }))
      .filter(({ start }) => start >= 0)
      .map(({ raw, start }) => ({ entity, start, end: start + raw.length })),
  );
}
