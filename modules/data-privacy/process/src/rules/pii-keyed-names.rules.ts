/**
 * The values of a field that says it holds a person's name: "firstName", "last_name", "Surname".
 * The whole value is a name there, also where its word is an ordinary one, such as "April".
 * Spec: modules/data-privacy/specs/pii-local-names.feature
 */
import { isProductObject } from "./pii-identifiers.rules.ts";
import { jsonOwnersOf } from "./pii-json-objects.rules.ts";
import { CUE_WORDS } from "./pii-name-cue-words.rules.ts";
import type { TextRange } from "./pii-name-rule.rules.ts";
import { nameFactsOf } from "./pii-name-words.rules.ts";

/** People whose name a field can hold: "patient_name". A user name is no name of a person. */
const PEOPLE =
  "patient|employee|passenger|guest|attendee|participant|student|teacher|doctor|manager|sender|" +
  "recipient|author|contact|cardholder|card ?holder|applicant|candidate|driver|customer|member|" +
  "caller|claimant|policy ?holder|spouse|guardian|parent|child|person";

/** What names the field in English and in the other languages the check is measured on. */
const NAME_FIELDS: readonly string[] = [
  "(?:first|last|middle|given|family|full|maiden|second)[ _-]?names?",
  "(?:sur|fore)names?",
  `(?:${PEOPLE.replaceAll(" ?", "[ _-]?")})(?:['’]?s)?[ _-]?(?:full[ _-]?)?name`,
  "(?:voor|achter|familie|roep|tussen)[ _-]?na(?:am|men)|(?:volledige|meisjes)[ _-]?naam",
  "(?:vor|nach|zu|familien|ruf|geburts)namen?|vollständiger?[ _-]?name",
  "pr[ée]noms?|nom[ _-]?(?:de[ _-]?famille|complet|de[ _-]?jeune[ _-]?fille)",
  "(?:primer|segundo)[ _-]?(?:nombre|apellido)|nombre[ _-]?completo|apellidos?",
  "cognome|(?:nome|nombre)[ _-]?completo|(?:primeiro|segundo|último)[ _-]?nome|sobrenome",
  "(?:पहला|पूरा|अंतिम|मध्य)[ _-]?नाम|उपनाम|कुलनाम",
  "(?:మొదటి|పూర్తి|చివరి)[ _-]?పేరు|ఇంటి[ _-]?పేరు",
];

const NAME_FIELD = new RegExp(`(?:${NAME_FIELDS.join("|")})(?![\\p{L}\\p{M}\\d])`, "giu");

/** Words right before the field's name that make it the name of a thing: "company full name". */
const THINGS: ReadonlySet<string> = new Set(
  (
    "product company organisation organization org business brand project repo repository file " +
    "model class function tool app test package variable field column"
  ).split(" "),
);
const WORD_BEFORE = /(\p{Lu}?\p{Ll}+|\p{Lu}+)[ _.-]?$/u;
const THING_REACH = 16;

/** Between a field and its value in quotes, which may be the first of a list. */
const QUOTED = /\\*["'*_]{0,3}[ \t]{0,8}(?::|=>?)\s{0,40}(?:\[\s{0,40})?(\\*["'])/y;
const NEXT_IN_LIST = /\s{0,40},\s{0,40}(\\*["'])/y;
/** Between a field and its value on a line, in a table's cell or in a web address. */
const LABELLED = /[*_]{0,3}([ \t]{0,8}[:=])[*_]{0,3}([ \t]{0,40})/y;
const TAGGED = /(?:\s[^<>\n]{0,80})?>\s{0,40}([^<>\n]{1,80}?)\s{0,40}<\//y;

const LONGEST_VALUE = 80;
const MOST_WORDS = 6;

const PART = "\\p{L}[\\p{L}\\p{M}]*(?:['’‑-][\\p{L}\\p{M}]+)*";
const NAME_VALUE = /^['’]?\p{L}[\p{L}\p{M}'’‑., -]*$/u;
/** A row of words on a line: capitals, letters without case, and the small words inside a name. */
const PARTICLE =
  "van|von|der|den|de|del|della|di|da|do|dos|das|du|la|le|zu|zur|ter|ten|el|al|bin|ibn|y|e";
const BIG_PART = `(?:\\p{Lu}\\.|(?!\\p{Ll})${PART}|[dl]['’]\\p{Lu}[\\p{L}\\p{M}]+)`;
const NAME_ROW = new RegExp(
  `(?:(?:${PARTICLE}) |['’]t ){0,3}${BIG_PART}(?: (?:(?:${PARTICLE}|['’]t) ){0,3}${BIG_PART}){0,5}`,
  "uy",
);
const SMALL_ROW = new RegExp(`${PART}(?: ${PART}){0,2}`, "uy");

/** What stands in place of a name: a type, an empty value or a remark of a form. */
const NO_NAMES: ReadonlySet<string> = new Set(
  (
    "string str text varchar char any object null none nil undefined unknown empty blank true false " +
    "yes no not optional required nullable maybe missing hidden redacted anonymous asc desc n.a. na " +
    "tbd name input value data field label placeholder verplicht optioneel onbekend pflichtfeld " +
    "erforderlich unbekannt obligatoire facultatif inconnu obligatorio opcional desconocido " +
    "obbligatorio facoltativo sconosciuto"
  ).split(" "),
);

const COMPANY: ReadonlySet<string> = new Set(CUE_WORDS.company.split(" "));

/** Every value of a name field in the text, in order. */
export function keyedNamesIn(text: string): TextRange[] {
  const ownerAt = jsonOwnersOf(text);
  const fields = Array.from(text.matchAll(NAME_FIELD), ({ 0: name, index: start }) => ({
    start,
    end: start + name.length,
    // The full name of a company, in `"company":{"full_name":`.
    isOfProduct: /^full/i.test(name) && isProductObject(ownerAt(start)),
  })).filter(({ start, isOfProduct }) => !isOfProduct && isNameOfPerson({ text, start }));
  return fields.flatMap(({ start, end }, at) => {
    const until = fields[at + 1]?.start ?? text.length;
    const found = quotedAfter({ text, end });
    if (found.length > 0) return found;
    const tagged = taggedAfter({ text, start, end });
    return tagged.length > 0 ? tagged : labelledAfter({ text, end, until });
  });
}

/** The whole text, where the attribute that holds it is a name field: "customer.first_name". */
export function namesOfAttribute({
  text,
  attributeName,
}: {
  text: string;
  attributeName: string;
}): TextRange[] {
  const last = Array.from(attributeName.matchAll(NAME_FIELD)).at(-1);
  if (!last || last.index + last[0].length !== attributeName.length) return [];
  if (!isNameOfPerson({ text: attributeName, start: last.index })) return [];
  return nameRangesOf({ value: text, start: 0 });
}

/** A field on its own or after another word, "user.firstName", and not the name of a thing. */
function isNameOfPerson({ text, start }: { text: string; start: number }): boolean {
  const before = text.slice(Math.max(0, start - THING_REACH), start);
  const owner = WORD_BEFORE.exec(before)?.[1] ?? "";
  if (THINGS.has(owner.toLowerCase())) return false;
  if (!/[\p{L}\p{M}\d]$/u.test(before)) return true;
  // Inside a word only a capital starts a name of its own: "customerFirstName".
  return /^\p{Lu}/u.test(text.slice(start, start + 2));
}

function quotedAfter({ text, end }: { text: string; end: number }): TextRange[] {
  const found: TextRange[] = [];
  let opening = matchAt({ expression: QUOTED, text, at: end });
  const isList = opening?.[0].includes("[") ?? false;
  while (opening) {
    const quote = opening[1] ?? "";
    const start = opening.index + opening[0].length;
    const until = text.slice(start, start + LONGEST_VALUE + quote.length).indexOf(quote);
    if (until < 0) return found;
    found.push(...nameRangesOf({ value: text.slice(start, start + until), start }));
    const after = start + until + quote.length;
    opening = isList ? matchAt({ expression: NEXT_IN_LIST, text, at: after }) : null;
  }
  return found;
}

function taggedAfter({ text, start, end }: TextRange & { text: string }): TextRange[] {
  const before = text.slice(Math.max(0, start - 42), start);
  if (!/<[\w:.-]{0,40}$/.test(before)) return [];
  const tag = matchAt({ expression: TAGGED, text, at: end });
  const value = tag?.[1];
  if (!tag || value === undefined) return [];
  return nameRangesOf({ value, start: tag.index + tag[0].lastIndexOf(value) });
}

/** "First name: April" on a line, and "first_name=April" in an address or a log line. */
function labelledAfter({
  text,
  end,
  until,
}: {
  text: string;
  end: number;
  /** Where the next name field starts. */
  until: number;
}): TextRange[] {
  const label = matchAt({ expression: LABELLED, text, at: end });
  if (!label) return [];
  const start = label.index + label[0].length;
  const line = text.slice(start, Math.min(until, start + LONGEST_VALUE));
  const row = matchAt({ expression: NAME_ROW, text: line, at: 0 })?.[0];
  const rest = text.slice(start + (row?.length ?? 0));
  if (row !== undefined) {
    if (/^(?:[([{<@$_/\\\d]|\.\p{L})/u.test(rest)) return [];
    const isLabelNext = /^ ?[:=]/.test(rest);
    return nameRangesOf({ value: isLabelNext ? row.replace(/ ?[^ ]+$/, "") : row, start });
  }
  const isAddress = label[1] === "=" && label[2] === "";
  const small = matchAt({ expression: SMALL_ROW, text: line, at: 0 })?.[0] ?? "";
  const after = text.slice(start + small.length, start + small.length + 2);
  const isWhole = isAddress ? /^(?:$|[&\s])/.test(after) : /^[ \t]?(?:$|[\r\n])/.test(after);
  return isWhole ? nameRangesOf({ value: small, start }) : [];
}

function matchAt({ expression, text, at }: { expression: RegExp; text: string; at: number }) {
  expression.lastIndex = at;
  return expression.exec(text);
}

/** Where the name in a field's value stands; none for a value that is no name. */
function nameRangesOf({ value, start }: { value: string; start: number }): TextRange[] {
  const name = value.trim();
  if (name.length > LONGEST_VALUE || !NAME_VALUE.test(name)) return [];
  const words = name.toLowerCase().split(/[\s,]+/);
  if (words.length > MOST_WORDS || NO_NAMES.has(words[0] ?? "")) return [];
  const isNameOfField = Array.from(name.matchAll(NAME_FIELD)).length > 0;
  const isCompany = words.length > 1 && COMPANY.has(words.at(-1) ?? "");
  if (isNameOfField || isCompany || isSentence({ name, words })) return [];
  const from = start + value.indexOf(name);
  return [{ start: from, end: from + name.length }];
}

/** A sentence in small letters under "fullName" is the name of a test, not of a person. */
function isSentence({ name, words }: { name: string; words: readonly string[] }): boolean {
  return words.length > 2 && name === name.toLowerCase() && !words.some(isListedName);
}

function isListedName(word: string): boolean {
  const { given, surname, ordinary } = nameFactsOf(word);
  return (given >= 2 || surname >= 2) && ordinary < 2;
}
