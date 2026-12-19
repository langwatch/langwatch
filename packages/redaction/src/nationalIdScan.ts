/**
 * One linear pass that finds national ID and tax numbers by their check digits: one regex finds
 * digit spots, each widens to its runs, and only a window whose shape (`d3.d3.d3-d2`) the table
 * knows reaches that shape's validators. Spec: specs/data-privacy/pii-redaction.feature
 */
import { nowEpochMs } from "@langwatch/time";

import {
  aeEmiratesIdValid,
  arCuitValid,
  beNrnValid,
  brPisValid,
  caSinValid,
  chAhvValid,
  clRutValid,
  cnRicValid,
  czSkBirthNumberValid,
  eeLtPersonalCodeValid,
  esNieValid,
  esNifValid,
  fiHetuValid,
  frNifValid,
  frNirValid,
  hkHkidValid,
  iePpsValid,
  isKennitalaValid,
  itFiscalCodeValid,
  jpMyNumberValid,
  krRrnValid,
  lkNicValid,
  lvPersonalCodeValid,
  mxCurpValid,
  mxRfcValid,
  myNricValid,
  nlBsnValid,
  noFnrValid,
  pkCnicValid,
  plNipValid,
  plPeselValid,
  ptCcValid,
  roCnpValid,
  rsJmbgValid,
  ruSnilsValid,
  sePersonnummerValid,
  sgNricFinValid,
  siEmsoValid,
  thTninValid,
  trTcknValid,
  twNationalIdValid,
  ukNinoValid,
  zaIdValid,
} from "./nationalIdChecks.ts";

/** One document a window of a given shape may be, tried in table order. */
interface IdFormat {
  entity: string;
  validate: (raw: string) => boolean;
  /** Strong enough to redact a value that is otherwise one identifier-shaped token. */
  isSelfProving?: boolean;
}

const f = (
  entity: string,
  validate: (raw: string) => boolean,
  isSelfProving = false,
): IdFormat => ({ entity, validate, isSelfProving });

const AR_CUIT = f("AR_CUIT", arCuitValid);
const CL_RUT = f("CL_RUT", clRutValid);
const MX_CURP = f("MX_CURP", mxCurpValid, true);
const MX_RFC = f("MX_RFC", mxRfcValid, true);
const CA_SIN = f("CA_SIN", caSinValid);
const BR_PIS = f("BR_PIS", brPisValid);
const ES_NIF = f("ES_NIF", esNifValid, true);
const ES_NIE = f("ES_NIE", esNieValid, true);
const PT_CC = f("PT_CC", ptCcValid, true);
const FR_NIR = f("FR_NIR", frNirValid, true);
const FR_NIF = f("FR_NIF", frNifValid);
const NL_BSN = f("NL_BSN", nlBsnValid);
const BE_NRN = f("BE_NRN", beNrnValid);
const PL_PESEL = f("PL_PESEL", plPeselValid);
const PL_NIP = f("PL_NIP", plNipValid);
const SE_PERSONNUMMER = f("SE_PERSONNUMMER", sePersonnummerValid);
const NO_FNR = f("NO_FNR", noFnrValid);
const FI_HETU = f("FI_PERSONAL_IDENTITY_CODE", fiHetuValid, true);
const IS_KENNITALA = f("IS_KENNITALA", isKennitalaValid);
const EE_LT = f("EE_LT_PERSONAL_CODE", eeLtPersonalCodeValid);
const LV_PERSONAL_CODE = f("LV_PERSONAL_CODE", lvPersonalCodeValid);
const CZ_SK = f("CZ_SK_BIRTH_NUMBER", czSkBirthNumberValid);
const RO_CNP = f("RO_CNP", roCnpValid);
const SI_EMSO = f("SI_EMSO", siEmsoValid);
const RS_JMBG = f("RS_JMBG", rsJmbgValid);
const IT_FISCAL_CODE = f("IT_FISCAL_CODE", itFiscalCodeValid, true);
const IE_PPS = f("IE_PPS", iePpsValid);
const UK_NINO = f("UK_NINO", ukNinoValid);
const CH_AHV = f("CH_AHV", chAhvValid);
const CN_RIC = f("CN_RIC", cnRicValid, true);
const HK_HKID = f("HK_HKID", hkHkidValid, true);
const TW_NATIONAL_ID = f("TW_NATIONAL_ID", twNationalIdValid);
const KR_RRN = f("KR_RRN", krRrnValid);
const MY_NRIC = f("MY_NRIC", myNricValid);
const TH_TNIN = f("TH_TNIN", thTninValid);
const PK_CNIC = f("PK_CNIC", pkCnicValid);
const LK_NIC = f("LK_NIC", lkNicValid);
const JP_MY_NUMBER = f("JP_MY_NUMBER", jpMyNumberValid);
const SG_NRIC_FIN = f("SG_NRIC_FIN", sgNricFinValid);
const TR_TCKN = f("TR_TCKN", trTcknValid);
const AE_EMIRATES_ID = f("AE_EMIRATES_ID", aeEmiratesIdValid);
const ZA_ID = f("ZA_ID", zaIdValid);
const RU_SNILS = f("RU_SNILS", ruSnilsValid);

/**
 * Window shape to the documents written that way, strongest check first. A run is `d` and its
 * length when all digits, else `x` and its length; separators stand as written. `(` shapes need a
 * closing `)` right after the window.
 */
const FORMATS: ReadonlyMap<string, readonly IdFormat[]> = new Map<string, readonly IdFormat[]>([
  ["d11", [TR_TCKN, NO_FNR, BE_NRN, EE_LT, PL_PESEL]],
  ["d13", [RO_CNP, SI_EMSO, RS_JMBG, CH_AHV, ZA_ID]],
  ["d15", [FR_NIR, AE_EMIRATES_ID]],
  ["x15", [FR_NIR]],
  ["d18", [CN_RIC]],
  ["x18", [CN_RIC, MX_CURP]],
  ["x13", [MX_RFC]],
  ["x16", [IT_FISCAL_CODE]],
  ["x9", [ES_NIF, ES_NIE, SG_NRIC_FIN, UK_NINO, IE_PPS]],
  ["x8", [IE_PPS]],
  ["x10", [TW_NATIONAL_ID, LK_NIC]],
  ["x11", [FI_HETU]],
  ["x12", [PT_CC]],
  ["d8 d1 x3", [PT_CC]],
  ["d1 d2 d2 d2 d3 d3 d2", [FR_NIR]],
  ["d1 d2 d2 x2 d3 d3 d2", [FR_NIR]],
  ["d2 d2 d3 d3 d3", [FR_NIF]],
  ["d2-d8-d1", [AR_CUIT]],
  ["d1.d3.d3-d1", [CL_RUT]],
  ["d2.d3.d3-d1", [CL_RUT]],
  ["d1.d3.d3-x1", [CL_RUT]],
  ["d2.d3.d3-x1", [CL_RUT]],
  ["d3-d3-d3", [CA_SIN]],
  ["d3.d5.d2-d1", [BR_PIS]],
  ["d8-x1", [ES_NIF]],
  ["d4.d2.d3", [NL_BSN]],
  ["d2.d2.d2-d3.d2", [BE_NRN]],
  ["d3-d3-d2-d2", [PL_NIP]],
  ["d3-d2-d2-d3", [PL_NIP]],
  ["d6-d4", [SE_PERSONNUMMER, FI_HETU, IS_KENNITALA]],
  ["d6+d4", [SE_PERSONNUMMER, FI_HETU]],
  ["d6-x4", [FI_HETU]],
  ["d6+x4", [FI_HETU]],
  ["d8-d4", [SE_PERSONNUMMER]],
  ["d6-d5", [LV_PERSONAL_CODE]],
  ["d6 d5", [NO_FNR]],
  ["d6/d4", [CZ_SK]],
  ["d6-d7", [KR_RRN]],
  ["d6-d2-d4", [MY_NRIC]],
  ["d1-d4-d5-d2-d1", [TH_TNIN]],
  ["d5-d7-d1", [PK_CNIC]],
  ["d3-d4-d7-d1", [AE_EMIRATES_ID]],
  ["x7(d1", [HK_HKID]],
  ["x7(x1", [HK_HKID]],
  ["x8(d1", [HK_HKID]],
  ["x8(x1", [HK_HKID]],
  ["d3.d4.d4.d2", [CH_AHV]],
  ["x2 d2 d2 d2 x1", [UK_NINO]],
  ["d3-d3-d3 d2", [RU_SNILS]],
  ["d4 d4 d4", [JP_MY_NUMBER]],
  ["d4-d4-d4", [JP_MY_NUMBER]],
]);

/** Every entity the scan can report, in table order without repeats. */
export const NATIONAL_ID_SCAN_ENTITIES: readonly string[] = [
  ...new Set([...FORMATS.values()].flat().map(({ entity }) => entity)),
];

/** The validator of each entity the scan reports, for callers that check a found number again. */
export const NATIONAL_ID_VALIDATORS: ReadonlyMap<string, (raw: string) => boolean> = new Map(
  [...FORMATS.values()].flat().map(({ entity, validate }) => [entity, validate]),
);

/** Most runs one window holds (the spaced French NIR has seven) and most letters and digits. */
const MAX_WINDOW_RUNS = 7;
const MAX_WINDOW_LENGTH = 18;

/**
 * Each table shape's run count and length as `runs * 100 + length`, so a window whose size no
 * document has is skipped before its key is built.
 */
const WINDOW_SIZES: ReadonlySet<number> = new Set(
  [...FORMATS.keys()].map((key) => {
    const runs = key.match(/[dx]\d+/g) ?? [];
    return runs.length * 100 + runs.reduce((sum, run) => sum + Number(run.slice(1)), 0);
  }),
);

const D_KEYS = Array.from({ length: MAX_WINDOW_LENGTH + 1 }, (_, n) => `d${n}`);
const X_KEYS = Array.from({ length: MAX_WINDOW_LENGTH + 1 }, (_, n) => `x${n}`);

/** One national ID the scan found: the text as written, where it starts, its entity. */
export interface NationalIdMatch {
  raw: string;
  index: number;
  entity: string;
  isSelfProving: boolean;
}

const isDigitCode = (code: number): boolean => code >= 48 && code <= 57;
const isUpperCode = (code: number): boolean => code >= 65 && code <= 90;
const isLowerCode = (code: number): boolean => code >= 97 && code <= 122;
const isAlnumCode = (code: number): boolean =>
  isDigitCode(code) || isUpperCode(code) || isLowerCode(code);

/** Space, `.`, `-`, `/`, `(` and `+`: what a document writes between its digit groups. */
const isSeparatorCode = (code: number): boolean =>
  code === 32 || code === 46 || code === 45 || code === 47 || code === 40 || code === 43;

/** Characters that glue a number into something longer: `_`, `+`, `#`, `@`, `$`, `%`, `&`, `\`. */
const isGlueCode = (code: number): boolean =>
  code === 95 ||
  code === 43 ||
  code === 35 ||
  code === 64 ||
  code === 36 ||
  code === 37 ||
  code === 38 ||
  code === 92;

/**
 * Whether the window starting at `start` continues a longer value to its left: glued to it, or
 * joined by a separator other than a space, or, in a window spaced itself, by a space to a digit.
 */
function continuesLeft(text: string, start: number, spaced: boolean): boolean {
  if (start === 0) return false;
  const before = text.charCodeAt(start - 1);
  if (isGlueCode(before) || isAlnumCode(before)) return true;
  if (!isSeparatorCode(before) || start < 2) return false;
  const previous = text.charCodeAt(start - 2);
  if (!isAlnumCode(previous)) return false;
  return before !== 32 || (spaced && isDigitCode(previous));
}

/** The same for the right edge, plus a decimal comma (`12345678,5`). */
function continuesRight(text: string, end: number, spaced: boolean): boolean {
  if (end >= text.length) return false;
  const after = text.charCodeAt(end);
  const next = text.charCodeAt(end + 1);
  if (after === 95 || after === 64 || after === 37 || isAlnumCode(after)) return true;
  if (after === 44) return isDigitCode(next);
  if (!isSeparatorCode(after) || !isAlnumCode(next)) return false;
  return after !== 32 || (spaced && isDigitCode(next));
}

const MS_PER_YEAR = 365.25 * 24 * 3600 * 1000;

/**
 * Whether thirteen bare digits read as a millisecond timestamp from three years back to one year
 * ahead. Traces are full of those, and their digits drift through date-like values for weeks, so
 * one there counts as a national ID only beside an ID word.
 */
function isRecentMsTimestamp(digits: string): boolean {
  const value = Number(digits);
  const now = nowEpochMs();
  return value >= now - 3 * MS_PER_YEAR && value <= now + MS_PER_YEAR;
}

const ID_CUE =
  /\b(?:cnp|jmbg|em[sš]o|id(?:entity)?\s*(?:no|nr|number|card)|national\s*id|identity|identificaci[oó]n)\b/i;
const ID_CUE_WINDOW = 40;

/** Whether an ID word stands in the few characters before `start`. */
function hasIdCue(text: string, start: number): boolean {
  return ID_CUE.test(text.slice(Math.max(0, start - ID_CUE_WINDOW), start));
}

/** The first document a window of this shape proves itself to be, if any. */
function matchWindow({
  text,
  start,
  end,
  formats,
  key,
}: {
  text: string;
  start: number;
  end: number;
  formats: readonly IdFormat[];
  key: string;
}): NationalIdMatch | undefined {
  let stop = end;
  if (key.includes("(")) {
    if (text.charCodeAt(end) !== 41) return undefined;
    stop = end + 1;
  }
  const spaced = key.includes(" ");
  if (continuesLeft(text, start, spaced) || continuesRight(text, stop, spaced)) return undefined;
  const raw = text.slice(start, stop);
  const format = formats.find(({ validate }) => validate(raw));
  if (format === undefined) return undefined;
  if (key === "d13" && isRecentMsTimestamp(raw) && !hasIdCue(text, start)) return undefined;
  return { raw, index: start, entity: format.entity, isSelfProving: !!format.isSelfProving };
}

/**
 * The shape key of the run `[start, end)`, or undefined when no window may hold it: a run longer
 * than any document, one with a lower-case letter (except Chile's `k`), or a word of three
 * letters or more with no digit.
 */
function runKey(text: string, start: number, end: number): string | undefined {
  const length = end - start;
  if (length > MAX_WINDOW_LENGTH) return undefined;
  let digits = 0;
  for (let i = start; i < end; i++) {
    const code = text.charCodeAt(i);
    if (isDigitCode(code)) digits++;
    else if (isLowerCode(code) && !(length === 1 && code === 107)) return undefined;
  }
  if (digits === length) return D_KEYS[length];
  if (digits === 0 && length > 2) return undefined;
  return X_KEYS[length];
}

/** The shortest document as written (an Irish PPS number has eight characters). */
const MIN_LENGTH = 8;

const OTHER = 0;
const DIGIT = 1;
const CAPITAL = 2;
const SEPARATOR = 3;

/** What each ASCII character is to the first pass; anything else ends a compound. */
const CHAR_CLASS = (() => {
  const table = new Uint8Array(128);
  for (let code = 48; code <= 57; code++) table[code] = DIGIT;
  for (let code = 65; code <= 90; code++) table[code] = CAPITAL;
  table[107] = CAPITAL; // Chile writes its check character K as k as well.
  for (const separator of " .-/(+") table[separator.charCodeAt(0)] = SEPARATOR;
  return table;
})();

/**
 * Six digits, each at most three capitals or separators after the one before: every document
 * has such a spot, so the first pass is this one native sweep. A gap never holds a digit, so a
 * failed start costs a few characters, never a backtracking search.
 */
const DIGIT_SPOT = /\d(?:[A-Z .\-/(+]{0,3}\d){5}/g;

const kindAt = (text: string, index: number): number => {
  const code = text.charCodeAt(index);
  return code < 128 ? CHAR_CLASS[code]! : OTHER;
};

const isRunKind = (kind: number): boolean => kind === DIGIT || kind === CAPITAL;

/** Where the compound around `index` starts: back over runs joined by single separators. */
function compoundStart(text: string, index: number): number {
  let start = index;
  while (start > 0) {
    const kind = kindAt(text, start - 1);
    if (isRunKind(kind)) start--;
    else if (kind === SEPARATOR && start > 1 && isRunKind(kindAt(text, start - 2))) start -= 2;
    else break;
  }
  return start;
}

/** Where the compound from `index` ends, the same way forward. */
function compoundEnd(text: string, index: number): number {
  let end = index;
  while (end < text.length) {
    const kind = kindAt(text, end);
    if (isRunKind(kind)) end++;
    else if (kind === SEPARATOR && end + 1 < text.length && isRunKind(kindAt(text, end + 1))) {
      end += 2;
    } else break;
  }
  return end;
}

/**
 * Every check-digit-valid national ID in `text`, in order of where its window ends. Each digit
 * spot is widened to its compound (runs of digits and capitals joined by single separators),
 * read once when it has eight characters or more; the sweep resumes after it.
 */
export function scanNationalIds(text: string): NationalIdMatch[] {
  const found: NationalIdMatch[] = [];
  const spots = new RegExp(DIGIT_SPOT);
  let spot = spots.exec(text);
  while (spot !== null) {
    const from = compoundStart(text, spot.index);
    const to = compoundEnd(text, spot.index);
    if (to - from >= MIN_LENGTH) scanCompound({ text, from, to, found });
    spots.lastIndex = Math.max(to, spot.index + 1);
    spot = spots.exec(text);
  }
  return found;
}

/** The windows of one compound, read run by run. */
function scanCompound({
  text,
  from,
  to,
  found,
}: {
  text: string;
  from: number;
  to: number;
  found: NationalIdMatch[];
}): void {
  const starts: number[] = [];
  const ends: number[] = [];
  const keys: string[] = [];
  let i = from;
  while (i < to) {
    if (!isAlnumCode(text.charCodeAt(i))) {
      i++;
      continue;
    }
    const start = i;
    while (i < to && isAlnumCode(text.charCodeAt(i))) i++;
    const key = runKey(text, start, i);
    const last = ends.length - 1;
    const joined =
      last >= 0 && start - ends[last]! === 1 && isSeparatorCode(text.charCodeAt(start - 1));
    if (key === undefined || !joined) {
      starts.length = 0;
      ends.length = 0;
      keys.length = 0;
    }
    if (key === undefined) continue;
    if (starts.length === MAX_WINDOW_RUNS) {
      starts.shift();
      ends.shift();
      keys.shift();
    }
    starts.push(start);
    ends.push(i);
    keys.push(key);
    collectWindowsEndingHere({ text, starts, ends, keys, found });
  }
}

/** Tries every window that ends at the newest run, longest last, while it fits a document. */
function collectWindowsEndingHere({
  text,
  starts,
  ends,
  keys,
  found,
}: {
  text: string;
  starts: readonly number[];
  ends: readonly number[];
  keys: readonly string[];
  found: NationalIdMatch[];
}): void {
  const newest = keys.length - 1;
  const end = ends[newest]!;
  let length = 0;
  for (let first = newest; first >= 0; first--) {
    length += ends[first]! - starts[first]!;
    if (length > MAX_WINDOW_LENGTH) return;
    const runs = newest - first + 1;
    if (!WINDOW_SIZES.has(runs * 100 + length)) continue;
    let windowKey = keys[first]!;
    for (let run = first + 1; run <= newest; run++) {
      windowKey += text[ends[run - 1]!]! + keys[run]!;
    }
    const formats = FORMATS.get(windowKey);
    if (formats === undefined) continue;
    const match = matchWindow({ text, start: starts[first]!, end, formats, key: windowKey });
    if (match) found.push(match);
  }
}
