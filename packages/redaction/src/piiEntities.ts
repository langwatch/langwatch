/**
 * The PII vocabulary: which identifiers each redaction level covers.
 * Dependency-free and pinned by literal so the settings screen lists them
 * without a browser bundle pulling in the recognizer tables.
 */

/**
 * National ID and tax numbers the native engine proves by check digit or allocation rules, one
 * entity per document, each its own marker and setting. Research: dev/docs/research/national-ids.md
 */
export const NATIONAL_ID_PII_ENTITIES = [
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
] as const;

/** What each national ID entity is called in settings, so every screen names it the same way. */
export const NATIONAL_ID_PII_LABELS: Readonly<
  Record<(typeof NATIONAL_ID_PII_ENTITIES)[number], string>
> = {
  AR_CUIT: "Argentine CUIT/CUIL",
  BR_PIS: "Brazilian PIS/PASEP",
  CA_SIN: "Canadian SIN",
  CL_RUT: "Chilean RUT/RUN",
  MX_CURP: "Mexican CURP",
  MX_RFC: "Mexican RFC (personal)",
  ES_NIF: "Spanish DNI/NIF",
  ES_NIE: "Spanish NIE",
  PT_CC: "Portuguese Citizen Card numbers",
  FR_NIR: "French social security numbers (NIR)",
  FR_NIF: "French tax numbers (SPI)",
  NL_BSN: "Dutch BSN",
  BE_NRN: "Belgian national register numbers",
  PL_PESEL: "Polish PESEL",
  PL_NIP: "Polish NIP",
  SE_PERSONNUMMER: "Swedish personal identity numbers",
  NO_FNR: "Norwegian national identity numbers",
  FI_PERSONAL_IDENTITY_CODE: "Finnish personal identity codes",
  IS_KENNITALA: "Icelandic kennitala",
  EE_LT_PERSONAL_CODE: "Estonian and Lithuanian personal codes",
  LV_PERSONAL_CODE: "Latvian personal codes",
  CZ_SK_BIRTH_NUMBER: "Czech and Slovak birth numbers",
  RO_CNP: "Romanian CNP",
  SI_EMSO: "Slovenian EMSO",
  RS_JMBG: "Serbian JMBG",
  IT_FISCAL_CODE: "Italian fiscal codes",
  IE_PPS: "Irish PPS numbers",
  UK_NINO: "UK National Insurance numbers",
  CH_AHV: "Swiss AHV numbers",
  CN_RIC: "Chinese resident ID numbers",
  HK_HKID: "Hong Kong ID numbers",
  TW_NATIONAL_ID: "Taiwanese national ID numbers",
  JP_MY_NUMBER: "Japanese My Number",
  KR_RRN: "South Korean resident registration numbers",
  MY_NRIC: "Malaysian NRIC",
  TH_TNIN: "Thai national ID numbers",
  PK_CNIC: "Pakistani CNIC",
  LK_NIC: "Sri Lankan NIC",
  TR_TCKN: "Turkish identity numbers",
  AE_EMIRATES_ID: "Emirates ID numbers",
  ZA_ID: "South African ID numbers",
  RU_SNILS: "Russian SNILS",
};

/** Identifiers the native, in-process engine detects (pattern + checksum based). */
export const ESSENTIAL_PII_ENTITIES = [
  "EMAIL_ADDRESS",
  "IP_ADDRESS",
  "CREDIT_CARD",
  "IBAN_CODE",
  "CRYPTO",
  "PHONE_NUMBER",
  "US_SSN",
  "US_ITIN",
  "US_PASSPORT",
  "US_BANK_NUMBER",
  "US_DRIVER_LICENSE",
  "MEDICAL_LICENSE",
  "UK_NHS",
  "SG_NRIC_FIN",
  "AU_ABN",
  "AU_TFN",
  "IN_PAN",
  "IN_AADHAAR",
  "BR_CPF",
  ...NATIONAL_ID_PII_ENTITIES,
] as const;

/**
 * Entities the Presidio analyzer detects at the strict level. Exported so the
 * settings tooltip's entity labels are test-pinned to this list.
 */
export const PRESIDIO_STRICT_ENTITIES = [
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
] as const;

/**
 * Identifiers the strict analyzer detects that the native engine cannot
 * (names, locations, a few national IDs). For custom, these are the only
 * selections still requiring the analysis service; everything else is native.
 */
export const STRICT_ONLY_PII_ENTITIES: readonly string[] = PRESIDIO_STRICT_ENTITIES.filter(
  (entity) => !new Set<string>(ESSENTIAL_PII_ENTITIES).has(entity),
);
