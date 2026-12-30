/**
 * Typed redaction markers and the catalog that reads them back.
 */

/**
 * Redaction replaces a match with a marker naming WHAT was removed (`[PHONE_NUMBER]`,
 * `[SECRET]`, ...), not a generic `[REDACTED]` — so the PII/secrets evaluators can still flag a
 * leak redacted at the door instead of the evaluation going silently green.
 */

/**
 * Dependency-free on purpose: the trace-view banner imports it from the client bundle, so it
 * must not pull in the redaction engines or `libphonenumber-js`. The entity set is pinned to
 * the engines by a unit test (markers.unit.test.ts).
 */

/** The marker written in place of a detected credential. */
export const SECRET_MARKER_ENTITY = "SECRET";
export const SECRET_MARKER = "[SECRET]";

/** The marker entity of an identifier found by the words before it, as in "passport number". */
export const NAMED_ID_MARKER_ENTITY = "PERSONAL_ID_NUMBER";

/** Wrap a PII entity name as its redaction marker, e.g. `PHONE_NUMBER` -> `[PHONE_NUMBER]`. */
export function formatPiiMarker(entity: string): string {
  return `[${entity}]`;
}

/**
 * Every entity name a redaction marker can carry: the Presidio strict set, native-only
 * identifiers, an identifier found by its name (namedIds.ts) and `SECRET`.
 * Tells a real marker apart from incidental text like `[INFO]` or `<div>`.
 */
export const REDACTION_MARKER_ENTITIES: ReadonlySet<string> = new Set([
  "CREDIT_CARD",
  "CRYPTO",
  "EMAIL_ADDRESS",
  "IBAN_CODE",
  "IP_ADDRESS",
  "LOCATION",
  "PERSON",
  "PHONE_NUMBER",
  "MEDICAL_LICENSE",
  "US_BANK_NUMBER",
  "US_DRIVER_LICENSE",
  "US_ITIN",
  "US_PASSPORT",
  "US_SSN",
  "UK_NHS",
  "SG_NRIC_FIN",
  "AU_ABN",
  "AU_ACN",
  "AU_TFN",
  "AU_MEDICARE",
  "IN_PAN",
  "IN_AADHAAR",
  "IN_VEHICLE_REGISTRATION",
  "IN_VOTER",
  "IN_PASSPORT",
  "BR_CPF",
  "AR_CUIT",
  "BR_PIS",
  "CA_SIN",
  "CL_RUT",
  "MX_CURP",
  "MX_RFC",
  "ES_NIF",
  "ES_NIE",
  "PT_CC",
  "FR_NIR",
  "FR_NIF",
  "NL_BSN",
  "BE_NRN",
  "PL_PESEL",
  "PL_NIP",
  "SE_PERSONNUMMER",
  "NO_FNR",
  "FI_PERSONAL_IDENTITY_CODE",
  "IS_KENNITALA",
  "EE_LT_PERSONAL_CODE",
  "LV_PERSONAL_CODE",
  "CZ_SK_BIRTH_NUMBER",
  "RO_CNP",
  "SI_EMSO",
  "RS_JMBG",
  "IT_FISCAL_CODE",
  "IE_PPS",
  "UK_NINO",
  "CH_AHV",
  "CN_RIC",
  "HK_HKID",
  "TW_NATIONAL_ID",
  "JP_MY_NUMBER",
  "KR_RRN",
  "MY_NRIC",
  "TH_TNIN",
  "PK_CNIC",
  "LK_NIC",
  "TR_TCKN",
  "AE_EMIRATES_ID",
  "ZA_ID",
  "RU_SNILS",
  NAMED_ID_MARKER_ENTITY,
  SECRET_MARKER_ENTITY,
]);

/**
 * The types only a numbered marker carries (`[NAME_1]`), each read as the entity it stands for.
 * Unnumbered, they stay ordinary text: `[NAME]` is too common in templates to count.
 */
const NUMBERED_MARKER_ALIASES: ReadonlyMap<string, string> = new Map([
  ["NAME", "PERSON"],
  ["ADDRESS", "LOCATION"],
  ["EMAIL", "EMAIL_ADDRESS"],
  ["PHONE", "PHONE_NUMBER"],
]);

// Both bracket styles: `[ENTITY]` (native, normalized strict, secrets) and `<ENTITY>` (raw
// Presidio output on older traces). The type may hold underscores and may be followed by a
// number from 1 (`[PHONE_NUMBER_2]`); the lazy type leaves that number to the second group.
const MARKER_REGEX = /[[<]([A-Z][A-Z0-9_]*?)(?:_([1-9]\d*))?[\]>]/g;

/** The entity a marker names, or undefined when it names none. */
function markerEntity(type: string, number: string | undefined): string | undefined {
  if (REDACTION_MARKER_ENTITIES.has(type)) return type;
  if (number === undefined) return undefined;
  return NUMBERED_MARKER_ALIASES.get(type);
}

/**
 * Count the redaction markers in a piece of text, grouped by entity; a numbered
 * marker counts under its entity. Only markers naming a known entity are counted,
 * so ordinary bracketed log text (`[INFO]`, `<html>`) is ignored.
 */
export function findRedactionMarkers(text: string | null | undefined): Map<string, number> {
  const counts = new Map<string, number>();
  if (typeof text !== "string" || text.length === 0) return counts;
  for (const match of text.matchAll(MARKER_REGEX)) {
    const entity = markerEntity(match[1]!, match[2]);
    if (entity === undefined) continue;
    counts.set(entity, (counts.get(entity) ?? 0) + 1);
  }
  return counts;
}

/** Brackets a marker can arrive wrapped in once more: `<[PERSON]>` or `[<PERSON>]`. */
const WRAPS: ReadonlyMap<string, string> = new Map([
  ["<", ">"],
  ["[", "]"],
]);

/**
 * Where each recognized redaction marker stands in `text`, `[start, end)` in UTF-16, one more
 * bracket on each side included when the marker is wrapped in it, so a mask is never written
 * inside or over one.
 */
export function redactionMarkerRanges(
  text: string | null | undefined,
): { start: number; end: number }[] {
  if (typeof text !== "string" || text.length === 0) return [];
  const ranges: { start: number; end: number }[] = [];
  for (const match of text.matchAll(MARKER_REGEX)) {
    if (markerEntity(match[1]!, match[2]) === undefined) continue;
    let start = match.index;
    let end = start + match[0].length;
    const close = WRAPS.get(text[start - 1] ?? "");
    if (close !== undefined && text[end] === close) {
      start -= 1;
      end += 1;
    }
    ranges.push({ start, end });
  }
  return ranges;
}

/** Whether the text carries any recognized redaction marker. */
export function hasRedactionMarker(text: string | null | undefined): boolean {
  return findRedactionMarkers(text).size > 0;
}

/**
 * Normalize the raw Presidio anonymizer output (`<ENTITY>`) to the bracket
 * marker the rest of the platform uses (`[ENTITY]`), for known entities only so
 * legitimate angle-bracket content is left untouched.
 */
export function normalizePresidioMarkers(text: string): string {
  if (typeof text !== "string" || text.length === 0) return text;
  return text.replace(
    /<([A-Z][A-Z0-9_]*?)(_[1-9]\d*)?>/g,
    (whole, type: string, number: string | undefined) =>
      markerEntity(type, number?.slice(1)) === undefined ? whole : `[${type}${number ?? ""}]`,
  );
}
