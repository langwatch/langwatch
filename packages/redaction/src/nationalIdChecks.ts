/**
 * Check-digit and structure validators for national ID and tax numbers. Each takes the number as
 * written and passes only one its issuer could have issued: right length and alphabet, a real
 * birth date where one is encoded, a valid check digit. See dev/docs/research/national-ids.md.
 */
import { nowEpochMs } from "@langwatch/time";

/** The number with every character but ASCII letters and digits dropped, letters upper-cased. */
function compactOf(raw: string): string {
  let out = "";
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if (code >= 48 && code <= 57) out += raw[i];
    else if (code >= 65 && code <= 90) out += raw[i];
    else if (code >= 97 && code <= 122) out += String.fromCharCode(code - 32);
  }
  return out;
}

const ALL_DIGITS = /^\d+$/;

/** The digit at `index` as a number. */
const digitAt = (s: string, index: number): number => s.charCodeAt(index) - 48;

/** The number the digits `[from, to)` of `s` spell. */
function numberAt(s: string, from: number, to: number): number {
  let n = 0;
  for (let i = from; i < to; i++) n = n * 10 + digitAt(s, i);
  return n;
}

/** Sum of each digit times its weight, digits read from `from`. */
function weightedSum(s: string, weights: readonly number[], from = 0): number {
  let sum = 0;
  for (let i = 0; i < weights.length; i++) sum += digitAt(s, from + i) * weights[i]!;
  return sum;
}

/** The digits `[0, length)` of `s` modulo `m`, read one digit at a time (no precision loss). */
function modOf(s: string, length: number, m: number): number {
  let r = 0;
  for (let i = 0; i < length; i++) r = (r * 10 + digitAt(s, i)) % m;
  return r;
}

/** Whether the digits of `s`, its check digit last, pass Luhn. */
export function luhnDigitsValid(s: string): boolean {
  let sum = 0;
  for (let i = 0; i < s.length; i++) {
    let d = digitAt(s, s.length - 1 - i);
    if (i % 2 === 1) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
  }
  return sum % 10 === 0;
}

const isLeapYear = (year: number): boolean =>
  (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;

const MONTH_LENGTHS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31] as const;

/** Days in `month` (1 to 12) of `year`. */
function monthLength(year: number, month: number): number {
  if (month === 2 && isLeapYear(year)) return 29;
  return MONTH_LENGTHS[month - 1]!;
}

const MS_PER_DAY = 86_400_000;

/** Days since 1970-01-01 of a proleptic Gregorian date, by integer arithmetic (no Date). */
function daysFromCivil(year: number, month: number, day: number): number {
  const y = month <= 2 ? year - 1 : year;
  const era = Math.floor(y / 400);
  const yearOfEra = y - era * 400;
  const dayOfYear = Math.floor((153 * (month > 2 ? month - 3 : month + 9) + 2) / 5) + day - 1;
  const dayOfEra = yearOfEra * 365 + Math.floor(yearOfEra / 4) - Math.floor(yearOfEra / 100);
  return era * 146_097 + dayOfEra + dayOfYear - 719_468;
}

/** The current UTC year. */
function currentYear(): number {
  const today = Math.floor(nowEpochMs() / MS_PER_DAY);
  let year = 1970 + Math.floor(today / 365.2425);
  if (daysFromCivil(year + 1, 1, 1) <= today) year++;
  if (daysFromCivil(year, 1, 1) > today) year--;
  return year;
}

/**
 * Whether year-month-day is a real date someone alive could have been born on: from 1850
 * to today. A number whose encoded birth date lies ahead was never issued.
 */
export function isBirthDate({
  year,
  month,
  day,
}: {
  year: number;
  month: number;
  day: number;
}): boolean {
  if (month < 1 || month > 12 || day < 1 || year < 1850) return false;
  if (day > monthLength(year, month)) return false;
  return daysFromCivil(year, month, day) * MS_PER_DAY <= nowEpochMs();
}

/** Whether `year` with the two-digit month and day at `month` and `day` in `s` is a birth date. */
function hasBirthDate({
  s,
  year,
  month,
  day,
}: {
  s: string;
  year: number;
  month: number;
  day: number;
}): boolean {
  return isBirthDate({
    year,
    month: numberAt(s, month, month + 2),
    day: numberAt(s, day, day + 2),
  });
}

/** The four-digit year of a two-digit one, the latest that is not ahead of today. */
function latestYear(twoDigits: number): number {
  const thisYear = currentYear();
  const year = Math.floor(thisYear / 100) * 100 + twoDigits;
  return year > thisYear ? year - 100 : year;
}

// Americas

/** Argentina CUIT/CUIL: type prefix, eight digits, a mod 11 check digit. */
export function arCuitValid(raw: string): boolean {
  const s = compactOf(raw);
  if (s.length !== 11 || !ALL_DIGITS.test(s)) return false;
  if (!["20", "23", "24", "25", "26", "27", "30", "33", "34"].includes(s.slice(0, 2))) return false;
  const check = 11 - (weightedSum(s, [5, 4, 3, 2, 7, 6, 5, 4, 3, 2]) % 11);
  return "012345678990"[check] === s[10];
}

/** Chile RUT/RUN: seven or eight digits and a mod 11 check character, 0-9 or K. */
export function clRutValid(raw: string): boolean {
  const s = compactOf(raw);
  if (s.length < 8 || s.length > 9) return false;
  const body = s.slice(0, -1);
  if (!ALL_DIGITS.test(body)) return false;
  let sum = 0;
  for (let i = 0; i < body.length; i++) {
    sum += digitAt(body, body.length - 1 - i) * (2 + (i % 6));
  }
  return "0K987654321"[sum % 11] === s[s.length - 1];
}

const CURP_STATES = new Set(
  "AS BC BS CC CL CM CS CH DF DG GT GR HG JC MC MN MS NT NL OC PL QT QR SP SL SR TC TS TL VZ YN ZS NE".split(
    " ",
  ),
);
const MX_ALPHABET = "0123456789ABCDEFGHIJKLMN&OPQRSTUVWXYZ";
const CURP_SHAPE = /^[A-Z]{4}\d{6}[HMX][A-Z]{2}[B-DF-HJ-NP-TV-Z]{3}[0-9A-Z]\d$/;

/** Mexico CURP: name letters, birth date, sex, state, consonants, a check digit. */
export function mxCurpValid(raw: string): boolean {
  const s = raw.toUpperCase();
  if (!CURP_SHAPE.test(s)) return false;
  if (!CURP_STATES.has(s.slice(11, 13))) return false;
  const century = s.charCodeAt(16) <= 57 ? 1900 : 2000;
  if (!hasBirthDate({ s, year: century + numberAt(s, 4, 6), month: 6, day: 8 })) return false;
  let sum = 0;
  for (let i = 0; i < 17; i++) sum += MX_ALPHABET.indexOf(s[i]!) * (18 - i);
  return (10 - (sum % 10)) % 10 === digitAt(s, 17);
}

const RFC_SHAPE = /^[A-Z]{4}\d{6}[1-9A-V][1-9A-Z][0-9A]$/;

/** Mexico RFC of a person: name letters, birth date, homoclave, a mod 11 check character. */
export function mxRfcValid(raw: string): boolean {
  const s = raw.toUpperCase();
  if (!RFC_SHAPE.test(s)) return false;
  if (!hasBirthDate({ s, year: 2000, month: 6, day: 8 })) return false;
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += MX_ALPHABET.indexOf(s[i]!) * (13 - i);
  return "0123456789A"[(11 - (sum % 11)) % 11] === s[12];
}

/** Canada SIN: nine digits, never starting 0 or 8, Luhn. */
export function caSinValid(raw: string): boolean {
  const s = compactOf(raw);
  if (s.length !== 9 || !ALL_DIGITS.test(s) || s[0] === "0" || s[0] === "8") return false;
  return luhnDigitsValid(s);
}

/** Brazil PIS/PASEP/NIS: eleven digits, a mod 11 check digit. */
export function brPisValid(raw: string): boolean {
  const s = compactOf(raw);
  if (s.length !== 11 || !ALL_DIGITS.test(s) || /^(\d)\1{10}$/.test(s)) return false;
  const r = 11 - (weightedSum(s, [3, 2, 9, 8, 7, 6, 5, 4, 3, 2]) % 11);
  return (r >= 10 ? 0 : r) === digitAt(s, 10);
}

// Europe

const NIF_LETTERS = "TRWAGMYFPDXBNJZSQVHLCKE";

/** Spain DNI (as NIF): eight digits and the mod 23 control letter. */
export function esNifValid(raw: string): boolean {
  const s = compactOf(raw);
  if (!/^\d{8}[A-Z]$/.test(s)) return false;
  return NIF_LETTERS[numberAt(s, 0, 8) % 23] === s[8];
}

/** Spain NIE: X, Y or Z, seven digits, the mod 23 control letter. */
export function esNieValid(raw: string): boolean {
  const s = compactOf(raw);
  if (!/^[XYZ]\d{7}[A-Z]$/.test(s)) return false;
  const lead = "XYZ".indexOf(s[0]!);
  return NIF_LETTERS[(lead * 10_000_000 + numberAt(s, 1, 8)) % 23] === s[8];
}

const ALNUM36 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";

/** Portugal Cartão de Cidadão: nine digits, two letters, a version digit, a Luhn-like check. */
export function ptCcValid(raw: string): boolean {
  const s = compactOf(raw);
  if (!/^\d{9}[A-Z0-9]{2}\d$/.test(s)) return false;
  let sum = 0;
  for (let i = 0; i < 11; i++) {
    const value = ALNUM36.indexOf(s[10 - i]!);
    if (i % 2 === 0) {
      const doubled = value * 2;
      sum += doubled > 9 ? doubled - 9 : doubled;
    } else {
      sum += value;
    }
  }
  return (10 - (sum % 10) + 10) % 10 === digitAt(s, 11);
}

/**
 * France NIR (social security number): sex, birth year and month, department (2A/2B for
 * Corsica), commune, order, and a two-digit mod 97 key.
 */
export function frNirValid(raw: string): boolean {
  let s = compactOf(raw);
  if (s.length !== 15 || !/^[1-478]\d{4}(?:\d\d|2A|2B)\d{8}$/.test(s)) return false;
  const month = numberAt(s, 3, 5);
  const unissuedMonth = (month > 12 && month < 20) || (month > 42 && month < 50);
  if (month === 0 || unissuedMonth) return false;
  if (s.slice(5, 7) === "2A") s = `${s.slice(0, 5)}19${s.slice(7)}`;
  else if (s.slice(5, 7) === "2B") s = `${s.slice(0, 5)}18${s.slice(7)}`;
  return 97 - modOf(s, 13, 97) === numberAt(s, 13, 15);
}

/** France NIF (numéro fiscal): thirteen digits, first 0-3, the last three the rest mod 511. */
export function frNifValid(raw: string): boolean {
  const s = compactOf(raw);
  if (s.length !== 13 || !ALL_DIGITS.test(s) || s[0]! > "3") return false;
  return modOf(s, 10, 511) === numberAt(s, 10, 13);
}

/** Netherlands BSN: nine digits passing the 11-proof. */
export function nlBsnValid(raw: string): boolean {
  const s = compactOf(raw);
  if (s.length !== 9 || !ALL_DIGITS.test(s) || s === "000000000") return false;
  return (weightedSum(s, [9, 8, 7, 6, 5, 4, 3, 2]) - digitAt(s, 8)) % 11 === 0;
}

/** Belgium national register number: birth date, serial, a mod 97 check (2000s prefixed 2). */
export function beNrnValid(raw: string): boolean {
  const s = compactOf(raw);
  if (s.length !== 11 || !ALL_DIGITS.test(s)) return false;
  const check = numberAt(s, 9, 11);
  const month = numberAt(s, 2, 4);
  const day = numberAt(s, 4, 6);
  const twoDigitYear = numberAt(s, 0, 2);
  if (97 - modOf(s, 9, 97) === check) return isBirthDate({ year: 1900 + twoDigitYear, month, day });
  const with2000 = (2_000_000_000 % 97) + modOf(s, 9, 97);
  if (97 - (with2000 % 97) === check) return isBirthDate({ year: 2000 + twoDigitYear, month, day });
  return false;
}

/** PESEL century by month block: +0 for 1900s, +20 for 2000s, ..., +80 for the 1800s. */
const PESEL_CENTURY: readonly number[] = [1900, 2000, 2100, 2200, 1800];

/** Poland PESEL: birth date with the century in the month, a weighted check digit. */
export function plPeselValid(raw: string): boolean {
  const s = compactOf(raw);
  if (s.length !== 11 || !ALL_DIGITS.test(s)) return false;
  const encodedMonth = numberAt(s, 2, 4);
  const century = PESEL_CENTURY[Math.floor(encodedMonth / 20)];
  if (century === undefined) return false;
  const year = century + numberAt(s, 0, 2);
  if (!isBirthDate({ year, month: encodedMonth % 20, day: numberAt(s, 4, 6) })) return false;
  const sum = weightedSum(s, [1, 3, 7, 9, 1, 3, 7, 9, 1, 3]);
  return (10 - (sum % 10)) % 10 === digitAt(s, 10);
}

/** Poland NIP: ten digits, a mod 11 check digit that is never 10. */
export function plNipValid(raw: string): boolean {
  const s = compactOf(raw);
  if (s.length !== 10 || !ALL_DIGITS.test(s)) return false;
  return weightedSum(s, [6, 5, 7, 2, 3, 4, 5, 6, 7]) % 11 === digitAt(s, 9);
}

/**
 * Sweden personnummer: birth date (day + 60 for a coordination number), serial, Luhn over the
 * ten digits. `+` before the serial marks someone over 100.
 */
export function sePersonnummerValid(raw: string): boolean {
  const s = compactOf(raw);
  if ((s.length !== 10 && s.length !== 12) || !ALL_DIGITS.test(s)) return false;
  const ten = s.slice(-10);
  const day = numberAt(ten, 4, 6);
  const realDay = day > 60 ? day - 60 : day;
  const year =
    s.length === 12
      ? numberAt(s, 0, 4)
      : latestYear(numberAt(ten, 0, 2)) - (raw.includes("+") ? 100 : 0);
  return isBirthDate({ year, month: numberAt(ten, 2, 4), day: realDay }) && luhnDigitsValid(ten);
}

const NO_CHECK_ONE = [3, 7, 6, 1, 8, 9, 4, 5, 2] as const;
const NO_CHECK_TWO = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2] as const;

/** The birth year a Norwegian fødselsnummer encodes, from its individual digits. */
function noBirthYear(twoDigitYear: number, individual: number): number | undefined {
  if (individual < 500) return 1900 + twoDigitYear;
  if (individual < 750 && twoDigitYear >= 54) return 1800 + twoDigitYear;
  if (twoDigitYear < 40) return 2000 + twoDigitYear;
  if (individual >= 900) return 1900 + twoDigitYear;
  return undefined;
}

/** Norway fødselsnummer or D-number: birth date, individual digits, two mod 11 check digits. */
export function noFnrValid(raw: string): boolean {
  const s = compactOf(raw);
  if (s.length !== 11 || !ALL_DIGITS.test(s)) return false;
  const one = (11 - (weightedSum(s, NO_CHECK_ONE) % 11)) % 11;
  const two = (11 - (weightedSum(s, NO_CHECK_TWO) % 11)) % 11;
  if (one !== digitAt(s, 9) || two !== digitAt(s, 10)) return false;
  const rawDay = numberAt(s, 0, 2);
  const day = rawDay > 40 ? rawDay - 40 : rawDay;
  const year = noBirthYear(numberAt(s, 4, 6), numberAt(s, 6, 9));
  return year !== undefined && rawDay < 80 && isBirthDate({ year, month: numberAt(s, 2, 4), day });
}

const HETU_CENTURY: Readonly<Record<string, number>> = {
  "+": 1800,
  "-": 1900,
  Y: 1900,
  X: 1900,
  W: 1900,
  V: 1900,
  U: 1900,
  A: 2000,
  B: 2000,
  C: 2000,
  D: 2000,
  E: 2000,
  F: 2000,
};

/** Finland henkilötunnus: birth date, century sign, individual number, a mod 31 check character. */
export function fiHetuValid(raw: string): boolean {
  const s = raw.toUpperCase();
  const match = /^(\d{6})([-+A-FU-Y])(\d{3})([0-9A-FHJ-NPR-Y])$/.exec(s);
  if (!match) return false;
  const [, date, sign, individual, control] = match;
  const century = HETU_CENTURY[sign!]!;
  const serial = Number(individual);
  if (serial < 2 || serial >= 900) return false;
  if (!hasBirthDate({ s: date!, year: century + numberAt(date!, 4, 6), month: 2, day: 0 }))
    return false;
  const value = Number(date) * 1000 + serial;
  return "0123456789ABCDEFHJKLMNPRSTUVWXY"[value % 31] === control;
}

const KENNITALA_CENTURY: Readonly<Record<string, number>> = { "9": 1900, "0": 2000 };

/** Iceland kennitala of a person: birth date, two random digits, a mod 11 check, the century. */
export function isKennitalaValid(raw: string): boolean {
  const s = compactOf(raw);
  if (s.length !== 10 || !ALL_DIGITS.test(s)) return false;
  const century = KENNITALA_CENTURY[s[9]!];
  if (century === undefined) return false;
  if (!hasBirthDate({ s, year: century + numberAt(s, 4, 6), month: 2, day: 0 })) return false;
  return weightedSum(s, [3, 2, 7, 6, 5, 4, 3, 2, 1]) % 11 === 0;
}

/** Estonia isikukood and Lithuania asmens kodas: sex-century, birth date, serial, check. */
export function eeLtPersonalCodeValid(raw: string): boolean {
  const s = compactOf(raw);
  if (s.length !== 11 || !ALL_DIGITS.test(s)) return false;
  const lead = digitAt(s, 0);
  if (lead < 1 || lead > 6) return false;
  const century = 1800 + Math.floor((lead - 1) / 2) * 100;
  if (!hasBirthDate({ s, year: century + numberAt(s, 1, 3), month: 3, day: 5 })) return false;
  let check = 0;
  for (let i = 0; i < 10; i++) check += ((i % 9) + 1) * digitAt(s, i);
  check %= 11;
  if (check === 10) {
    check = 0;
    for (let i = 0; i < 10; i++) check += (((i + 2) % 9) + 1) * digitAt(s, i);
    check %= 11;
  }
  return check % 10 === digitAt(s, 10);
}

/** Latvia personas kods (before 2017): birth date, century digit, serial, check digit. The 2017
 * `32` series carries no birth date and no check digit, so it is left out. */
export function lvPersonalCodeValid(raw: string): boolean {
  const s = compactOf(raw);
  if (s.length !== 11 || !ALL_DIGITS.test(s) || s[0]! > "3") return false;
  if (s.startsWith("32")) return false;
  const year = 1800 + digitAt(s, 6) * 100 + numberAt(s, 4, 6);
  if (!hasBirthDate({ s, year, month: 2, day: 0 })) return false;
  const check = ((1 + weightedSum(s, [10, 5, 8, 4, 2, 1, 6, 3, 7, 9])) % 11) % 10;
  return check === digitAt(s, 10);
}

/** Czech or Slovak rodné číslo (from 1954): birth date (month + 50 for women), divisible by 11. */
export function czSkBirthNumberValid(raw: string): boolean {
  const s = compactOf(raw);
  if (s.length !== 10 || !ALL_DIGITS.test(s)) return false;
  const twoDigitYear = numberAt(s, 0, 2);
  const year = twoDigitYear < 54 ? 2000 + twoDigitYear : 1900 + twoDigitYear;
  const month = (numberAt(s, 2, 4) % 50) % 20;
  const day = numberAt(s, 4, 6);
  if (!isBirthDate({ year, month, day })) return false;
  return modOf(s, 9, 11) % 10 === digitAt(s, 9);
}

const RO_CENTURY: Readonly<Record<string, number>> = {
  "1": 1900,
  "2": 1900,
  "3": 1800,
  "4": 1800,
  "5": 2000,
  "6": 2000,
  "7": 1900,
  "8": 1900,
};

/** Romania CNP: sex-century, birth date, county code, serial, a weighted mod 11 check. */
export function roCnpValid(raw: string): boolean {
  const s = compactOf(raw);
  if (s.length !== 13 || !ALL_DIGITS.test(s)) return false;
  const century = RO_CENTURY[s[0]!];
  if (century === undefined) return false;
  if (!hasBirthDate({ s, year: century + numberAt(s, 1, 3), month: 3, day: 5 })) return false;
  const county = numberAt(s, 7, 9);
  if (county < 1 || (county > 48 && county !== 51 && county !== 52)) return false;
  const check = weightedSum(s, [2, 7, 9, 1, 4, 6, 3, 5, 8, 2, 7, 9]) % 11;
  return (check === 10 ? 1 : check) === digitAt(s, 12);
}

/**
 * The register region of a valid JMBG (the former Yugoslav 13-digit number, EMŠO in Slovenia):
 * birth date, region, serial, a weighted mod 11 check digit. Undefined when it is not valid.
 */
export function jmbgRegion(raw: string): number | undefined {
  const s = compactOf(raw);
  if (s.length !== 13 || !ALL_DIGITS.test(s)) return undefined;
  const threeDigitYear = numberAt(s, 4, 7);
  const year = threeDigitYear < 800 ? 2000 + threeDigitYear : 1000 + threeDigitYear;
  if (!hasBirthDate({ s, year, month: 2, day: 0 })) return undefined;
  const remainder = weightedSum(s, [7, 6, 5, 4, 3, 2, 7, 6, 5, 4, 3, 2]) % 11;
  const check = remainder <= 1 ? 0 : 11 - remainder;
  return check === digitAt(s, 12) ? numberAt(s, 7, 9) : undefined;
}

/** Slovenia EMŠO: a valid JMBG from a Slovenian register (regions 50 to 59). */
export function siEmsoValid(raw: string): boolean {
  const region = jmbgRegion(raw);
  return region !== undefined && region >= 50 && region <= 59;
}

/** Serbia JMBG: a valid JMBG from a Serbian register (regions 70 to 99). */
export function rsJmbgValid(raw: string): boolean {
  const region = jmbgRegion(raw);
  return region !== undefined && region >= 70 && region <= 99;
}

const CF_ODD = [
  1, 0, 5, 7, 9, 13, 15, 17, 19, 21, 2, 4, 18, 20, 11, 3, 6, 8, 12, 14, 16, 10, 22, 25, 24, 23,
];
const CF_SHAPE =
  /^[A-Z]{6}[0-9LMNPQRSTUV]{2}[ABCDEHLMPRST][0-9LMNPQRSTUV]{2}[A-Z][0-9LMNPQRSTUV]{3}[A-Z]$/;

/** A codice fiscale digit, which a duplicate code may write as one of the letters L to V. */
function cfDigit(char: string): number {
  const omocodia = "LMNPQRSTUV".indexOf(char);
  return omocodia === -1 ? char.charCodeAt(0) - 48 : omocodia;
}

/** Italy codice fiscale: name letters, birth date and place, a control letter. */
export function itFiscalCodeValid(raw: string): boolean {
  const s = raw.toUpperCase();
  if (!CF_SHAPE.test(s)) return false;
  const encodedDay = cfDigit(s[9]!) * 10 + cfDigit(s[10]!);
  const day = encodedDay > 40 ? encodedDay - 40 : encodedDay;
  if (!isBirthDate({ year: 2000, month: "ABCDEHLMPRST".indexOf(s[8]!) + 1, day })) return false;
  let sum = 0;
  for (let i = 0; i < 15; i++) {
    const code = s.charCodeAt(i);
    const index = code <= 57 ? code - 48 : code - 65;
    sum += i % 2 === 0 ? CF_ODD[index]! : index;
  }
  return String.fromCharCode(65 + (sum % 26)) === s[15];
}

const PPS_ALPHABET = "WABCDEFGHIJKLMNOPQRSTUV";

/** Ireland PPS number: seven digits, a mod 23 check letter, and an optional second letter. */
export function iePpsValid(raw: string): boolean {
  const s = compactOf(raw);
  if (!/^\d{7}[A-W][ABHWTX]?$/.test(s)) return false;
  const second = s.length === 9 && "ABH".includes(s[8]!) ? PPS_ALPHABET.indexOf(s[8]!) : 0;
  const sum = weightedSum(s, [8, 7, 6, 5, 4, 3, 2]) + 9 * second;
  return PPS_ALPHABET[sum % 23] === s[7];
}

const NINO_SHAPE = /^[A-CEGHJ-PR-TW-Z][A-CEGHJ-NPR-TW-Z]\d{6}[A-D]$/;
const NINO_UNUSED_PREFIXES = new Set(["BG", "GB", "KN", "NK", "NT", "TN", "ZZ"]);

/** UK National Insurance number: no check digit, so its allocation rules are the proof. */
export function ukNinoValid(raw: string): boolean {
  const s = raw.replaceAll(" ", "");
  return NINO_SHAPE.test(s) && !NINO_UNUSED_PREFIXES.has(s.slice(0, 2));
}

/** Switzerland AHV/AVS number: 756, nine digits, an EAN-13 check digit. */
export function chAhvValid(raw: string): boolean {
  const s = compactOf(raw);
  if (s.length !== 13 || !ALL_DIGITS.test(s) || !s.startsWith("756")) return false;
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += digitAt(s, i) * (i % 2 === 0 ? 1 : 3);
  return (10 - (sum % 10)) % 10 === digitAt(s, 12);
}

// Asia-Pacific

/** China resident identity card: region, birth date, serial, an ISO 7064 mod 11-2 check. */
export function cnRicValid(raw: string): boolean {
  const s = raw.toUpperCase();
  if (!/^[1-8]\d{16}[0-9X]$/.test(s)) return false;
  if (!hasBirthDate({ s, year: numberAt(s, 6, 10), month: 10, day: 12 })) return false;
  let sum = 0;
  let weight = 1;
  for (let i = 16; i >= 0; i--) {
    weight = (weight * 2) % 11;
    sum += digitAt(s, i) * weight;
  }
  const check = (12 - (sum % 11)) % 11;
  return (check === 10 ? "X" : String(check)) === s[17];
}

/** Hong Kong identity card: one or two letters, six digits, a mod 11 check digit (0-9 or A). */
export function hkHkidValid(raw: string): boolean {
  const s = compactOf(raw);
  const match = /^([A-Z]{1,2})(\d{6})([0-9A])$/.exec(s);
  if (!match) return false;
  const [, letters, digits, check] = match;
  const prefix =
    letters!.length === 1
      ? [36, letters!.charCodeAt(0) - 55]
      : letters!.split("").map((c) => c.charCodeAt(0) - 55);
  let sum = prefix[0]! * 9 + prefix[1]! * 8;
  for (let i = 0; i < 6; i++) sum += digitAt(digits!, i) * (7 - i);
  const value = (11 - (sum % 11)) % 11;
  return (value === 10 ? "A" : String(value)) === check;
}

const TW_LETTER_CODES = "ABCDEFGHJKLMNPQRSTUVXYWZIO";

/** Taiwan national ID: area letter, sex digit (1, 2, or 8, 9 for residents), a check digit. */
export function twNationalIdValid(raw: string): boolean {
  const s = raw.toUpperCase();
  if (!/^[A-Z][1289]\d{8}$/.test(s)) return false;
  const code = TW_LETTER_CODES.indexOf(s[0]!) + 10;
  let sum = Math.floor(code / 10) + (code % 10) * 9;
  for (let i = 1; i < 9; i++) sum += digitAt(s, i) * (9 - i);
  sum += digitAt(s, 9);
  return sum % 10 === 0;
}

const KR_CENTURY: Readonly<Record<string, number>> = {
  "0": 1800,
  "1": 1900,
  "2": 1900,
  "3": 2000,
  "4": 2000,
  "5": 1900,
  "6": 1900,
  "7": 2000,
  "8": 2000,
  "9": 1800,
};

/** South Korea resident registration number: birth date, sex-century, place, a check digit. */
export function krRrnValid(raw: string): boolean {
  const s = compactOf(raw);
  if (s.length !== 13 || !ALL_DIGITS.test(s)) return false;
  const century = KR_CENTURY[s[6]!]!;
  if (!hasBirthDate({ s, year: century + numberAt(s, 0, 2), month: 2, day: 4 })) return false;
  if (numberAt(s, 7, 9) > 96) return false;
  const sum = weightedSum(s, [2, 3, 4, 5, 6, 7, 8, 9, 2, 3, 4, 5]);
  return (11 - (sum % 11)) % 10 === digitAt(s, 12);
}

const MY_BIRTHPLACES = new Set([
  ...Array.from({ length: 16 }, (_, i) => i + 1),
  ...Array.from({ length: 48 }, (_, i) => i + 21),
  71,
  72,
  74,
  75,
  76,
  77,
  78,
  79,
  ...Array.from({ length: 12 }, (_, i) => i + 82),
  98,
  99,
]);

/** Malaysia MyKad number: birth date, birthplace code, serial. No check digit. */
export function myNricValid(raw: string): boolean {
  const s = compactOf(raw);
  if (s.length !== 12 || !ALL_DIGITS.test(s)) return false;
  if (!MY_BIRTHPLACES.has(numberAt(s, 6, 8))) return false;
  const month = numberAt(s, 2, 4);
  const day = numberAt(s, 4, 6);
  const twoDigitYear = numberAt(s, 0, 2);
  return (
    isBirthDate({ year: latestYear(twoDigitYear), month, day }) ||
    isBirthDate({ year: 1900 + twoDigitYear, month, day })
  );
}

/** Thailand personal identification number: thirteen digits, first 1 to 8, a mod 11 check. */
export function thTninValid(raw: string): boolean {
  const s = compactOf(raw);
  if (s.length !== 13 || !ALL_DIGITS.test(s) || s[0] === "0" || s[0] === "9") return false;
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += digitAt(s, i) * (13 - i);
  return (11 - (sum % 11)) % 10 === digitAt(s, 12);
}

/** Pakistan CNIC: province digit 1 to 7, thirteen digits, the last odd or even by sex. */
export function pkCnicValid(raw: string): boolean {
  const s = compactOf(raw);
  if (s.length !== 13 || !ALL_DIGITS.test(s)) return false;
  return s[0]! >= "1" && s[0]! <= "7" && s[12] !== "0";
}

/** Sri Lanka NIC (old format): birth year, day of year (+500 for women), serial, V or X. */
export function lkNicValid(raw: string): boolean {
  const s = raw.toUpperCase();
  if (!/^\d{9}[VX]$/.test(s)) return false;
  const encodedDay = numberAt(s, 2, 5);
  const dayOfYear = encodedDay > 500 ? encodedDay - 500 : encodedDay;
  return dayOfYear >= 1 && dayOfYear <= 366;
}

/** Japan My Number (individual number): eleven digits and a weighted mod 11 check digit. */
export function jpMyNumberValid(raw: string): boolean {
  const s = compactOf(raw);
  if (s.length !== 12 || !ALL_DIGITS.test(s)) return false;
  const sum = weightedSum(s, [6, 5, 4, 3, 2, 7, 6, 5, 4, 3, 2]);
  const remainder = sum % 11;
  return (remainder <= 1 ? 0 : 11 - remainder) === digitAt(s, 11);
}

const NRIC_ST = "JZIHGFEDCBA";
const NRIC_FG = "XWUTRQPNMLK";

/** Singapore NRIC/FIN (S, T, F, G series): prefix letter, seven digits, a check letter. */
export function sgNricFinValid(raw: string): boolean {
  const s = raw.toUpperCase();
  if (!/^[STFG]\d{7}[A-Z]$/.test(s)) return false;
  const sum = weightedSum(s, [2, 7, 6, 5, 4, 3, 2], 1) + (s[0] === "T" || s[0] === "G" ? 4 : 0);
  const table = s[0] === "S" || s[0] === "T" ? NRIC_ST : NRIC_FG;
  return table[sum % 11] === s[8];
}

// Middle East, Africa and Russia

/** Turkey TC Kimlik No: eleven digits, first not 0, two check digits. */
export function trTcknValid(raw: string): boolean {
  const s = compactOf(raw);
  if (s.length !== 11 || !ALL_DIGITS.test(s) || s[0] === "0") return false;
  const odd = digitAt(s, 0) + digitAt(s, 2) + digitAt(s, 4) + digitAt(s, 6) + digitAt(s, 8);
  const even = digitAt(s, 1) + digitAt(s, 3) + digitAt(s, 5) + digitAt(s, 7);
  const tenth = (((odd * 7 - even) % 10) + 10) % 10;
  return tenth === digitAt(s, 9) && (odd + even + tenth) % 10 === digitAt(s, 10);
}

/** United Arab Emirates ID: 784, birth year, serial, Luhn. */
export function aeEmiratesIdValid(raw: string): boolean {
  const s = compactOf(raw);
  if (s.length !== 15 || !ALL_DIGITS.test(s) || !s.startsWith("784")) return false;
  const year = numberAt(s, 3, 7);
  if (year < 1900 || year > currentYear()) return false;
  return luhnDigitsValid(s);
}

/** South Africa ID number: birth date, serial, citizenship 0 or 1, Luhn. */
export function zaIdValid(raw: string): boolean {
  const s = compactOf(raw);
  if (s.length !== 13 || !ALL_DIGITS.test(s) || !"012".includes(s[10]!)) return false;
  const year = latestYear(numberAt(s, 0, 2));
  return (
    isBirthDate({ year, month: numberAt(s, 2, 4), day: numberAt(s, 4, 6) }) && luhnDigitsValid(s)
  );
}

/** Russia SNILS: nine digits and a two-digit mod 101 check. */
export function ruSnilsValid(raw: string): boolean {
  const s = compactOf(raw);
  if (s.length !== 11 || !ALL_DIGITS.test(s)) return false;
  const sum = weightedSum(s, [9, 8, 7, 6, 5, 4, 3, 2, 1]);
  const check = sum < 100 ? sum : (sum % 101) % 100;
  return check === numberAt(s, 9, 11);
}
