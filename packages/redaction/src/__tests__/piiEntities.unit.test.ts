import { describe, expect, it } from "vitest";

import {
  NAMED_ID_MARKER_ENTITY,
  REDACTION_MARKER_ENTITIES,
  SECRET_MARKER_ENTITY,
} from "../markers.ts";
import {
  ESSENTIAL_PII_ENTITIES,
  NATIONAL_ID_PII_ENTITIES,
  PRESIDIO_STRICT_ENTITIES,
  STRICT_ONLY_PII_ENTITIES,
} from "../piiEntities.ts";

/**
 * Spec: modules/data-privacy/specs/span-pii-redaction.feature
 * These are LITERAL pins: reading the app's file would agree with it by
 * construction, hiding a dropped identifier that leaves data undetected.
 */
describe("given the identifiers the native engine covers", () => {
  /** @scenario "The two identifier lists say the same thing in both processes" */
  it("is exactly the application's essential list, in its order", () => {
    expect([...ESSENTIAL_PII_ENTITIES]).toEqual([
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
    ]);
  });
});

describe("given the identifiers the strict analyzer covers", () => {
  /** @scenario "The two identifier lists say the same thing in both processes" */
  it("is exactly the application's Presidio list, in its order", () => {
    expect([...PRESIDIO_STRICT_ENTITIES]).toEqual([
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
    ]);
  });
});

describe("given the split between the native floor and the analysis service", () => {
  /** @scenario "The two identifier lists say the same thing in both processes" */
  it("sends only the identifiers the native engine cannot detect out of process", () => {
    expect([...STRICT_ONLY_PII_ENTITIES]).toEqual([
      "LOCATION",
      "PERSON",
      "AU_ACN",
      "AU_MEDICARE",
      "IN_VEHICLE_REGISTRATION",
      "IN_VOTER",
      "IN_PASSPORT",
    ]);
  });

  /** @scenario "The two identifier lists say the same thing in both processes" */
  it("keeps the two sides disjoint, so no identifier is scanned twice", () => {
    const essential = new Set<string>(ESSENTIAL_PII_ENTITIES);
    expect(STRICT_ONLY_PII_ENTITIES.filter((entity) => essential.has(entity))).toEqual([]);
  });

  /** @scenario "The two identifier lists say the same thing in both processes" */
  it("covers the whole strict list between the two sides", () => {
    const essential = new Set<string>(ESSENTIAL_PII_ENTITIES);
    const covered = new Set<string>([
      ...PRESIDIO_STRICT_ENTITIES.filter((entity) => essential.has(entity)),
      ...STRICT_ONLY_PII_ENTITIES,
    ]);
    expect([...covered].toSorted()).toEqual([...PRESIDIO_STRICT_ENTITIES].toSorted());
  });
});

describe("given a redaction marker naming an identifier", () => {
  /** @scenario "The two identifier lists say the same thing in both processes" */
  it("can name every identifier either engine detects", () => {
    const detectable = new Set<string>([...ESSENTIAL_PII_ENTITIES, ...PRESIDIO_STRICT_ENTITIES]);
    for (const entity of detectable) {
      expect(REDACTION_MARKER_ENTITIES.has(entity)).toBe(true);
    }
  });

  /** @scenario "The two identifier lists say the same thing in both processes" */
  it("names nothing the engines cannot produce, apart from the secrets and named-identifier markers", () => {
    const detectable = new Set<string>([...ESSENTIAL_PII_ENTITIES, ...PRESIDIO_STRICT_ENTITIES]);
    const unexplained = [...REDACTION_MARKER_ENTITIES].filter(
      (entity) =>
        entity !== SECRET_MARKER_ENTITY &&
        entity !== NAMED_ID_MARKER_ENTITY &&
        !detectable.has(entity),
    );
    expect(unexplained).toEqual([]);
  });

  /** @scenario "The settings picker offers each identifier under the level that detects it" */
  it("keeps the Brazilian CPF and the national ID numbers as the native-only identifiers", () => {
    const analyzer = new Set<string>(PRESIDIO_STRICT_ENTITIES);
    expect(ESSENTIAL_PII_ENTITIES.filter((entity) => !analyzer.has(entity))).toEqual([
      "BR_CPF",
      ...NATIONAL_ID_PII_ENTITIES,
    ]);
  });
});
