/**
 * A text as the words the local name check reads, each with its shape, what the lists know of it
 * and the kind of word it is beside a name: a title, a greeting, a street word.
 * Spec: modules/data-privacy/specs/pii-local-names.feature
 */
import { type NameFacts, nameFactsOf } from "./pii-name-words.rules.ts";

/** How a word is written. A script without capitals is "uncased". */
export type WordShape =
  | "capitalised"
  | "capitals"
  | "initial"
  | "small"
  | "inner-capital"
  | "camel"
  | "uncased"
  | "number";

/** What a word says of the name beside it. */
export type CueKind =
  | ""
  | "title"
  | "greeting"
  | "named"
  | "speech"
  | "place"
  | "street"
  | "company"
  | "article"
  | "calendar"
  | "term";

export type NameToken = Readonly<{
  start: number;
  end: number;
  word: string;
  lower: string;
  shape: WordShape;
  facts: NameFacts;
  /** One letter for what the lists make of the word: G first name, S surname, P place, o other. */
  kind: string;
  cue: CueKind;
  /** The text between the word before and this one. */
  gap: string;
}>;

const CUE_WORDS: Readonly<Record<Exclude<CueKind, "">, string>> = {
  title:
    "mr mrs ms mx dr prof professor sir madam mister miss herr herrn frau doktor señor señora sr sra srta don doña monsieur madame mme mlle signor signora sig dott meneer mevrouw dhr mw heer dottor docteur doctor doutor doutora dra hr fru pan pani pán paní gospodin gospođa г-н г-жа господин госпожа श्री श्रीमती डॉ శ్రీ డాక్టర్ senator president king queen prince princess saint pope captain general judge coach minister premier chancellor koning keizer kaiser könig roi reine rey papa papst paus presidente präsident",
  greeting:
    "dear hi hello hey hallo hola bonjour salut ciao olá oi caro cara querido querida estimado estimada cher chère liebe lieber geachte beste sehr hej hei привет здравствуйте уважаемый уважаемая नमस्ते प्रिय హలో ప్రియమైన regards sincerely cheers groeten groet grüße thanks thank merci gracias grazie danke bedankt",
  named:
    "name names named called nome nombre nom naam namens name's heiße heisst heißt heet llamo llama appelle chiamo chiama chamo chama зовут имя नाम పేరు i'm iam signed surname lastname firstname fullname username user contact patient client customer employee author owner recipient sender applicant holder manager klant patiënt paciente paziente cliente kunde autor auteur attendee attendees participant passenger guest tenant student teacher",
  speech:
    "said says told asked by with and met spoke wrote replied according married sagte dit dijo disse zei thinks believes joined born kaže rekao powiedział сказал",
  place:
    "in at from near to around visit visiting visited city town country state region province county capital village district nach aus bei stadt stad dorp plaats gemeente à au aux en dans vers depuis ville pays région ciudad país región provincia pueblo cidade cittá città paese regione nella nel nell a alla da di em no na nos nas w do z v ve u iz grad gradu i til fra stad från в из на город городе города живет lives living live located location destination origin address wohnt woon woont vive habite abita mora uit te naar",
  company:
    "solutions inc ltd llc llp plc corp corporation company co gmbh ag bv nv sa srl spa partners group holdings institute university universität universiteit université universidad università school college bank hospital clinic foundation association agency consulting technologies systems industries enterprises studio studios services agreement act award motors airlines press times journal magazine museum church league cup fc club team party ministry department committee council",
  calendar:
    "monday tuesday wednesday thursday friday saturday sunday january february march april may june july august september october november december mon tue tues wed thu thur thurs fri sat sun jan feb mar apr jun jul aug sep sept oct nov dec maandag dinsdag woensdag donderdag vrijdag zaterdag zondag januari februari maart mei juni juli augustus oktober montag dienstag mittwoch donnerstag freitag samstag sonntag januar februar märz mai dezember lundi mardi mercredi jeudi vendredi samedi dimanche janvier février mars avril juin juillet août septembre octobre novembre décembre lunes martes miércoles jueves viernes sábado domingo enero febrero marzo abril mayo junio julio agosto septiembre octubre noviembre diciembre christmas easter ramadan",
  term: "english spanish french german dutch italian portuguese chinese japanese korean russian arabic hindi turkish polish swedish danish norwegian finnish greek hebrew latin european american british canadian australian indian african asian mexican brazilian irish scottish deutsch englisch französisch spanisch engels frans duits nederlands español inglés francés français anglais allemand inglese italiano português inglês prompt prompts agent agents assistant workflow workflows dataset datasets token tokens embedding embeddings query schema endpoint webhook ticket invoice refund dashboard backend frontend plugin chatbot llm llms json yaml xml html css sql api apis url http https pdf csv email login website software hardware markdown metadata timestamp boolean null undefined true false error warning debug input output summary overview introduction conclusion analysis strategy checklist template tutorial claude anthropic openai gemini gemma mistral llama grok copilot perplexity deepseek qwen cohere whisper sonnet opus haiku alexa siri cortana python java javascript typescript ruby rust scala kotlin swift django flask jenkins kafka cassandra redis postgres mongo docker kubernetes terraform ansible airflow spark hadoop elastic grafana datadog sentry slack jira confluence notion figma trello asana github gitlab apple google amazon microsoft azure oracle adobe salesforce sap stripe shopify samsung intel nvidia tesla android safari chrome firefox excel react angular vue svelte node vercel supabase pascal fortran perl langchain langfuse langwatch presidio",
  article:
    "the this that der die das den dem des ein eine einen einem einer la las los les el il lo gli het een os as o",
  street:
    "street st road rd avenue ave lane drive boulevard blvd way court square plaza straße strasse str platz weg allee straat laan plein gracht rue calle avenida via viale piazza rua praça vej gade gatan ulica ulice улица मार्ग रोड రోడ్ ln ct pkwy cir ter trl hwy pl building apartment apt suite floor north south east west lake river mount mountain island islands bay beach valley park",
};

/** A word in several lists is the first of these. */
const CUE_ORDER = [
  "title",
  "greeting",
  "named",
  "calendar",
  "term",
  "speech",
  "place",
  "article",
  "company",
  "street",
] as const;

const CUES: ReadonlyMap<string, CueKind> = new Map(
  CUE_ORDER.toReversed().flatMap((cue) =>
    CUE_WORDS[cue].split(" ").map((word) => [word, cue] as const),
  ),
);

const WORD = /[\p{L}\p{M}]+(?:['’‑][\p{L}\p{M}]+)*|\p{N}+/gu;

/** Name particles written with a capital inside: "McDonald", "DeWitt", which are not camel case. */
const INNER_CAPITAL_NAME = /^(?:Mc|Mac|De|Di|La|Le|Van|O['’])/u;

/** The words of a text in order, numbers included. */
export function nameTokensOf(text: string): NameToken[] {
  const tokens: NameToken[] = [];
  let end = 0;
  for (const match of text.matchAll(WORD)) {
    const word = match[0];
    const lower = word.normalize("NFC").toLowerCase();
    const shape = shapeOf(word);
    const facts = nameFactsOf(shape === "number" ? "" : lower);
    const gap = text.slice(end, match.index);
    end = match.index + word.length;
    const kind = kindOf({ shape, facts });
    const cue = CUES.get(lower) ?? "";
    tokens.push({ start: match.index, end, word, lower, shape, facts, kind, cue, gap });
  }
  return tokens;
}

/** "J. Smith" and "St. Moritz" are one name; the full stop of "Brandt. The" ends a sentence. */
const LONGEST_SHORT_FORM = 3;

/** Whether the full stop between a word and the next ends a sentence, not a short form. */
export function isSentenceEnd({ before, gap }: { before: NameToken; gap: string }): boolean {
  if (!/^\. ?$/.test(gap) || before.word.length === 1) return false;
  if (before.cue === "title" || before.cue === "street") return false;
  if (before.word.length > LONGEST_SHORT_FORM) return true;
  const { given, surname } = before.facts;
  return given + surname > 0;
}

function shapeOf(word: string): WordShape {
  const first = word[0] ?? "";
  if (/^\p{N}/u.test(word)) return "number";
  if (first === first.toLowerCase()) {
    if (first === first.toUpperCase()) return "uncased";
    return /\p{Lu}/u.test(word) ? "inner-capital" : "small";
  }
  if (word.length === 1) return "initial";
  if (word === word.toUpperCase()) return "capitals";
  return /\p{Ll}\p{Lu}/u.test(word) && !INNER_CAPITAL_NAME.test(word) ? "camel" : "capitalised";
}

function kindOf({ shape, facts }: { shape: WordShape; facts: NameFacts }): string {
  const { given, surname, ordinary } = facts;
  if (shape === "number") return "N";
  if (shape === "initial") return "I";
  if (ordinary >= 2) return given >= 2 || surname >= 2 ? "a" : "o";
  return listedKindOf(facts);
}

/** The kind of a word that is not an everyday one: what the lists say it is most often. */
function listedKindOf({ given, surname, place, ordinary, capital }: NameFacts): string {
  if (given >= 2 && given >= surname) return "G";
  if (surname >= 2) return place >= 2 ? "P" : "S";
  if (place >= 1) return "P";
  if (given > 0 || surname > 0) return capital > 0 ? "d" : "g";
  return ordinary > 0 || capital > 0 ? "o" : "?";
}
