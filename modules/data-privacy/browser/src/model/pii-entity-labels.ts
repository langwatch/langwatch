/**
 * Human-readable labels for the PII entities each redaction level detects,
 * shown in the rule drawer's tooltips. Pure constants, pinned by a test to
 * the engine's entity list so copy cannot drift from what is detected.
 */
import { NATIONAL_ID_PII_ENTITIES, NATIONAL_ID_PII_LABELS } from "@langwatch/redaction";

/** Entities the essential level detects natively (pattern + checksum based). */
export const ESSENTIAL_PII_ENTITY_LABELS: Record<string, string> = {
  EMAIL_ADDRESS: "Email addresses",
  PHONE_NUMBER: "Phone numbers",
  CREDIT_CARD: "Credit card numbers",
  IP_ADDRESS: "IP addresses",
  IBAN_CODE: "IBAN account numbers",
  CRYPTO: "Crypto wallet addresses",
  US_SSN: "US Social Security numbers",
  US_ITIN: "US taxpayer IDs (ITIN)",
  US_PASSPORT: "US passport numbers",
  US_BANK_NUMBER: "US bank account numbers",
  US_DRIVER_LICENSE: "US driver's licenses",
  MEDICAL_LICENSE: "Medical license numbers",
  UK_NHS: "UK NHS numbers",
  SG_NRIC_FIN: "Singapore NRIC/FIN",
  AU_ABN: "Australian business numbers (ABN)",
  AU_TFN: "Australian tax file numbers (TFN)",
  IN_PAN: "Indian PAN",
  IN_AADHAAR: "Indian Aadhaar numbers",
  BR_CPF: "Brazilian CPF",
  ...NATIONAL_ID_PII_LABELS,
};

/** Entities the strict level adds on top of essential. */
export const STRICT_ADDED_PII_ENTITY_LABELS: Record<string, string> = {
  PERSON: "Person names",
  LOCATION: "Locations and addresses",
  AU_ACN: "Australian company numbers (ACN)",
  AU_MEDICARE: "Australian Medicare numbers",
  IN_PASSPORT: "Indian passport numbers",
  IN_VEHICLE_REGISTRATION: "Indian vehicle registrations",
  IN_VOTER: "Indian voter IDs",
};

/** Countries the national ID entities cover: one per prefix, plus Lithuania and Slovakia. */
const NATIONAL_ID_COUNTRY_COUNT =
  new Set(NATIONAL_ID_PII_ENTITIES.map((entity) => entity.slice(0, 2))).size + 2;

/** The essential labels, with the national ID numbers counted rather than listed one by one. */
export const ESSENTIAL_PII_SUMMARY = [
  ...Object.entries(ESSENTIAL_PII_ENTITY_LABELS)
    .filter(([entity]) => !(entity in NATIONAL_ID_PII_LABELS))
    .map(([, label]) => label),
  `national ID and tax numbers from ${NATIONAL_ID_COUNTRY_COUNT} countries`,
].join(", ");

export const STRICT_ADDED_PII_SUMMARY = Object.values(STRICT_ADDED_PII_ENTITY_LABELS).join(", ");
