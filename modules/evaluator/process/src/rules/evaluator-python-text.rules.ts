/**
 * Python's own rules for the texts an exact check reads, where JavaScript's differ: which
 * characters are white space, and what reads as a number (ADR-287).
 */

/** The white space float() drops around a text. */
const NUMBER_SPACE =
  "\t\n\v\f\r \x85\xa0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a" +
  "\u2028\u2029\u202f\u205f\u3000";
/** The characters str.isspace() knows; JavaScript's own list lacks some and holds one more. */
const SPACE = `${NUMBER_SPACE}\x1c\x1d\x1e\x1f`;
const NOT_KEPT = new RegExp(`[^\\p{L}\\p{N}${SPACE}]`, "gu");

const DECIMAL = /^\p{Nd}$/u;
/** The digits of other scripts; ASCII ones already are what they become. */
const EACH_DECIMAL = /(?![0-9])\p{Nd}/gu;
/** float()'s grammar: an underscore only between two digits. Each digit has one place to match. */
const DIGITS = "[0-9]+(?:_[0-9]+)*";
const FLOAT = new RegExp(
  `^[+-]?(?:${DIGITS}(?:\\.(?:${DIGITS})?)?|\\.${DIGITS})(?:e[+-]?${DIGITS})?$`,
  "i",
);
const NOT_FINITE = /^([+-]?)(?:(inf|infinity)|nan)$/i;

/** Python's text.strip(). */
export const pythonStrip = (text: string): string => stripped({ text, space: SPACE });

function stripped({ text, space }: { text: string; space: string }): string {
  let start = 0;
  let end = text.length;
  while (start < end && space.includes(text.charAt(start))) start++;
  while (end > start && space.includes(text.charAt(end - 1))) end--;
  return text.slice(start, end);
}

/** The text with only its letters, digits and white space, as isalnum() and isspace() pick them. */
export const lettersAndDigitsOf = (text: string): string => text.replace(NOT_KEPT, "");

/** Each digit asked for so far: working one out is slow, and Unicode has only some hundreds. */
const asciiDigits = new Map<string, string>();

function asciiDigitOf(digit: string): string {
  const known = asciiDigits.get(digit) ?? workOutDigit(digit);
  asciiDigits.set(digit, known);
  return known;
}

/** A digit of any script as 0 to 9. Unicode gives each script its ten digits in a row, from 0. */
function workOutDigit(digit: string): string {
  const code = digit.codePointAt(0) ?? 0;
  // The mathematical digits are five rows of ten with no gap between them.
  if (code >= 0x1d7ce && code <= 0x1d7ff) return String((code - 0x1d7ce) % 10);
  let value = 0;
  while (value < 9 && DECIMAL.test(String.fromCodePoint(code - value - 1))) value++;
  return String(value);
}

/** A text as float() reads it: a number, or only text where float() raises. */
export type NumberReading =
  | Readonly<{ kind: "number"; value: number }>
  | Readonly<{ kind: "text" }>;

const numberReadingOf = (value: number): NumberReading => ({ kind: "number", value });

/** What Python's float(text) gives. */
export function pythonFloatOf(text: string): NumberReading {
  const plain = stripped({ text, space: NUMBER_SPACE }).replace(EACH_DECIMAL, asciiDigitOf);
  const notFinite = NOT_FINITE.exec(plain);
  if (notFinite) {
    if (!notFinite[2]) return numberReadingOf(Number.NaN);
    return numberReadingOf(notFinite[1] === "-" ? -Infinity : Infinity);
  }
  return FLOAT.test(plain) ? numberReadingOf(Number(plain.replaceAll("_", ""))) : { kind: "text" };
}
