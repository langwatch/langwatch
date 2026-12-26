/**
 * The ready-made patterns `pii.readAround` switches on by name: where letters, mails and records
 * write a person. Every repeat is bounded, so a match costs the same in any text.
 * Spec: modules/data-privacy/specs/pii-read-around-patterns.feature
 */

/** What is read around a match, in characters or in lines. */
export type PatternReach = Readonly<{
  unit: "characters" | "lines";
  before: number;
  after: number;
}>;

type ReachingPattern = PatternReach & Readonly<{ expression: RegExp }>;

const WORD_START = String.raw`(?<![\p{L}\d_])`;
const WORD_END = String.raw`(?![\p{L}\d_])`;
/** What may stand between a label and its colon: a closing quote, or a mail's bold stars. */
const LABEL_END = String.raw`["*]{0,3}\s{0,12}:`;
const LINE_LABEL_START = String.raw`(?:^|[\s"*>|])`;
const PARTICLES = String.raw`(?:(?:van|von|de|der|den|des|het|ter|ten|te|el|al|la|le|di|da|dos|du|bin|'t)[  ]){0,3}`;
/** A small letter, or one written as an escape such as `\\u00EB`. */
const SMALL = String.raw`(?:\p{Ll}|\\{1,4}u0[01][\da-fA-F]{2})`;
const NAME_WORD = String.raw`\p{Lu}${SMALL}{1,20}(?:[-'‑’]\p{Lu}${SMALL}{1,20})?`;

const SIGN_OFFS = `(?:(?:kind|best|warm|warmest) )?regards|sincerely|yours truly|cheers|best wishes|
  groet(?:en|jes)?|hoogachtend|mvg|gr(?:ü|ue)(?:ß|ss)en?|hochachtungsvoll|cordialement|salutations|
  saludos|atentamente|atenciosamente|abraços|cordiali saluti`;

const CONTACT_LINES = `t|m|e|tel|mob|mobile|mobiel|phone|telefoon|telefon|e-?mail|direct`;

const MAIL_FIELDS = `from|to|cc|bcc|sender|reply-to|subject|re|fwd?|van|aan|afzender|onderwerp|betreft|
  von|an|betreff|de|à|para|objet|asunto|assunto|da|a|oggetto`;

const GREETINGS = `dear|hi|hello|good (?:morning|afternoon|evening)|beste|geachte|hallo|hoi|dag|lieve|
  goede(?:morgen|middag|navond)|liebe[r]?|sehr geehrte[r]?|bonjour|chère?|hola|estimad[oa]|olá|
  prezad[oa]|ciao|gentile`;

const TITLES = `mr|mrs|ms|miss|dr|prof|heer|mevrouw|mevr|mw|dhr|fam|familie|herr|frau|monsieur|madame|
  mme|señora?|sra?|signora?|senhora?`;

const PERSON_ROLES = `attn|t\\.?a\\.?v|author|client|customer|patient|employee|manager|signed by|
  behandelaar|auteur|klant|relatie|ondergetekende|getekend|namens|adviseur|medewerker|eigenaar|
  bewoner|verzekerde|verzekeringnemer|opdrachtgever|ansprechpartner|kunde|cliente|responsable`;

const PERSON_LABELS = `contact|person|persoon|name|naam|nom|nombre|nome`;

function oneOf(words: string): string {
  return `(?:${words.replaceAll(/\|\s+/g, "|")})`;
}

const NAMED_PATTERNS = {
  sign_off: [
    {
      expression: new RegExp(`${WORD_START}${oneOf(SIGN_OFFS)}${WORD_END}`, "giu"),
      unit: "characters",
      before: 0,
      after: 160,
    },
    {
      // The phone or mail line of a signature, which stands under the name.
      expression: new RegExp(
        String.raw`^[ \t]{0,40}${oneOf(CONTACT_LINES)}(?:[.:]|\s{0,3}(?:$|[+\d[(]))`,
        "gimu",
      ),
      unit: "characters",
      before: 100,
      after: 0,
    },
  ],
  mail_header: [
    {
      expression: new RegExp(`${LINE_LABEL_START}${oneOf(MAIL_FIELDS)}${LABEL_END}`, "gimu"),
      unit: "characters",
      before: 0,
      after: 160,
    },
  ],
  greeting: [
    {
      expression: new RegExp(`${WORD_START}${oneOf(GREETINGS)}[ ,]`, "giu"),
      unit: "characters",
      before: 0,
      after: 60,
    },
    {
      expression: new RegExp(`${WORD_START}${oneOf(TITLES)}${WORD_END}`, "giu"),
      unit: "characters",
      before: 0,
      after: 60,
    },
  ],
  contact_person: [
    {
      // A label of prose, or a key such as "guestName", whose "values" may follow it.
      expression: new RegExp(
        `(?:${WORD_START}${oneOf(PERSON_ROLES)}|${oneOf(PERSON_LABELS)})${WORD_END}` +
          String.raw`(?:["\s,]{1,16}values?)?["*\s.]{0,16}:`,
        "giu",
      ),
      unit: "characters",
      before: 0,
      after: 160,
    },
  ],
  initials: [
    {
      expression: new RegExp(
        String.raw`(?<![\p{L}\d_.])(?:(?:\p{Lu}\.\s?){1,5}|\p{Lu}{2,4}\s)${PARTICLES}${NAME_WORD}`,
        "gu",
      ),
      unit: "characters",
      before: 20,
      after: 40,
    },
  ],
  full_name: [
    {
      expression: new RegExp(
        String.raw`(?<![\p{L}\d_@./-])${NAME_WORD}[  ]${PARTICLES}${NAME_WORD}(?![\p{L}\d_@])`,
        "gu",
      ),
      unit: "characters",
      before: 20,
      after: 30,
    },
  ],
} as const satisfies Record<string, readonly ReachingPattern[]>;

export type NamedPattern = keyof typeof NAMED_PATTERNS;

export function namedPatternsOf(name: NamedPattern): readonly ReachingPattern[] {
  return NAMED_PATTERNS[name];
}
