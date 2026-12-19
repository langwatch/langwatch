import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { redactEssentialPiiInText } from "../essentialPii.ts";
import { isBirthDate, luhnDigitsValid } from "../nationalIdChecks.ts";
import { NATIONAL_ID_SCAN_ENTITIES, NATIONAL_ID_VALIDATORS } from "../nationalIdFormats.ts";
import { scanNationalIds } from "../nationalIdScan.ts";
import { NATIONAL_ID_PII_ENTITIES } from "../piiEntities.ts";

/**
 * Spec: specs/data-privacy/pii-redaction.feature. National ID and tax numbers found by one
 * cheap scan and kept only when their check digit or structure proves them. Valid samples were
 * cross-checked against python-stdnum; each invalid one changes only the check character.
 */

/** Entity, two valid numbers in compact form, the first with a wrong check character. */
const VALIDATOR_CASES: [string, string[], string][] = [
  ["AR_CUIT", ["27940781618", "23880957015"], "27940781610"],
  ["CL_RUT", ["59277731", "14370629K"], "59277730"],
  ["MX_CURP", ["IYGB500713HTLWXL68", "MKPK480915MSRTQG35"], "IYGB500713HTLWXL60"],
  ["MX_RFC", ["UYNB870531540", "RTGS220523779"], "UYNB870531541"],
  ["CA_SIN", ["736320045", "554485888"], "736320040"],
  ["BR_PIS", ["95548499604", "61526639328"], "95548499600"],
  ["ES_NIF", ["69631780Q", "63102678Q"], "69631780A"],
  ["ES_NIE", ["Y0748190Z", "Z7391528T"], "Y0748190A"],
  ["PT_CC", ["917399829IJ9", "261560651ZX8"], "917399829IJ0"],
  ["FR_NIR", ["268032409074193", "171022A36728917"], "268032409074190"],
  ["FR_NIF", ["3922731619261", "2341997239435"], "3922731619260"],
  ["NL_BSN", ["419700407", "129958013"], "419700400"],
  ["BE_NRN", ["68122480485", "40030482810"], "68122480480"],
  ["PL_PESEL", ["79032641910", "75022523255"], "79032641911"],
  ["PL_NIP", ["0354411485", "1565818008"], "0354411480"],
  ["SE_PERSONNUMMER", ["720815-2087", "621218-5935"], "720815-2080"],
  ["NO_FNR", ["01111499205", "22112363878"], "01111499200"],
  ["FI_PERSONAL_IDENTITY_CODE", ["141294-611N", "200859-745L"], "141294-611A"],
  ["IS_KENNITALA", ["0201779269", "1507175239"], "0201779260"],
  ["EE_LT_PERSONAL_CODE", ["41801157055", "39511281632"], "41801157050"],
  ["LV_PERSONAL_CODE", ["18010712091", "25128419523"], "18010712090"],
  ["CZ_SK_BIRTH_NUMBER", ["0652179341", "2507056630"], "0652179340"],
  ["RO_CNP", ["6250913128785", "2770706282287"], "6250913128780"],
  ["SI_EMSO", ["2109941506541", "0702937501441"], "2109941506540"],
  ["RS_JMBG", ["0611950948522", "1612002753358"], "0611950948520"],
  ["IT_FISCAL_CODE", ["UUEJJQ53S68R411P", "KZFALF50E57S164W"], "UUEJJQ53S68R411A"],
  ["IE_PPS", ["0101693IA", "1190933EW"], "0101693IB"],
  ["UK_NINO", ["SX085075D", "YN586724B"], "SX085075E"],
  ["CH_AHV", ["7560805839197", "7569777688895"], "7560805839190"],
  ["CN_RIC", ["444413195501282707", "494581197608304187"], "444413195501282700"],
  ["HK_HKID", ["D710726A", "YM6185497"], "D710726B"],
  ["TW_NATIONAL_ID", ["G147684674", "O294478865"], "G147684670"],
  ["KR_RRN", ["0507174953741", "1709024814334"], "0507174953740"],
  ["MY_NRIC", ["760729742881", "741113992289"], "761329742881"],
  ["TH_TNIN", ["3555100484608", "3546199929632"], "3555100484600"],
  ["PK_CNIC", ["3507349089424", "7287291536732"], "3507349089420"],
  ["LK_NIC", ["851234567V", "853654321X"], "859994567V"],
  ["JP_MY_NUMBER", ["094278401701", "646810275518"], "094278401700"],
  ["SG_NRIC_FIN", ["F3865216T", "F3618652Q"], "F3865216A"],
  ["TR_TCKN", ["11484562540", "36186170800"], "11484562541"],
  ["AE_EMIRATES_ID", ["784195149229015", "784195409476041"], "784195149229010"],
  ["ZA_ID", ["7004122714145", "8607088659143"], "7004122714140"],
  ["RU_SNILS", ["85821396539", "86510734812"], "85821396530"],
];

/** Entity and the number as people write it, inside a sentence. */
const WRITTEN_FORMS: [string, string][] = [
  ["AR_CUIT", "27-94078161-8"],
  ["CL_RUT", "5.927.773-1"],
  ["CL_RUT", "14.370.629-K"],
  ["MX_CURP", "IYGB500713HTLWXL68"],
  ["MX_RFC", "UYNB870531540"],
  ["CA_SIN", "736-320-045"],
  ["BR_PIS", "955.48499.60-4"],
  ["ES_NIF", "69631780Q"],
  ["ES_NIF", "69631780-Q"],
  ["ES_NIE", "Y0748190Z"],
  ["PT_CC", "91739982 9 IJ9"],
  ["FR_NIR", "2 68 03 24 090 741 93"],
  ["FR_NIR", "268032409074193"],
  ["FR_NIF", "39 22 731 619 261"],
  ["NL_BSN", "4197.00.407"],
  ["BE_NRN", "68.12.24-804.85"],
  ["PL_PESEL", "79032641910"],
  ["PL_NIP", "035-441-14-85"],
  ["SE_PERSONNUMMER", "720815-2087"],
  ["NO_FNR", "011114 99205"],
  ["FI_PERSONAL_IDENTITY_CODE", "141294-611N"],
  ["IS_KENNITALA", "020177-9269"],
  ["EE_LT_PERSONAL_CODE", "41801157055"],
  ["LV_PERSONAL_CODE", "180107-12091"],
  ["CZ_SK_BIRTH_NUMBER", "065217/9341"],
  ["RO_CNP", "6250913128785"],
  ["SI_EMSO", "2109941506541"],
  ["RS_JMBG", "0611950948522"],
  ["IT_FISCAL_CODE", "UUEJJQ53S68R411P"],
  ["IE_PPS", "0101693IA"],
  ["UK_NINO", "SX 08 50 75 D"],
  ["CH_AHV", "756.0805.8391.97"],
  ["CN_RIC", "444413195501282707"],
  ["HK_HKID", "D710726(A)"],
  ["TW_NATIONAL_ID", "G147684674"],
  ["KR_RRN", "050717-4953741"],
  ["MY_NRIC", "760729-74-2881"],
  ["TH_TNIN", "3-5551-00484-60-8"],
  ["PK_CNIC", "35073-4908942-4"],
  ["LK_NIC", "851234567V"],
  ["JP_MY_NUMBER", "0942 7840 1701"],
  ["SG_NRIC_FIN", "F3865216T"],
  ["TR_TCKN", "11484562540"],
  ["AE_EMIRATES_ID", "784-1951-4922901-5"],
  ["ZA_ID", "7004122714145"],
  ["RU_SNILS", "858-213-965 39"],
];

const entitiesIn = (text: string) =>
  scanNationalIds({ text }).map(({ entity, raw }) => [entity, raw]);

describe("national ID validators", () => {
  it("has a validator for every national ID entity, plus the checked Singapore NRIC", () => {
    const expected = [...NATIONAL_ID_PII_ENTITIES, "SG_NRIC_FIN"].toSorted();

    expect([...NATIONAL_ID_VALIDATORS.keys()].toSorted()).toEqual(expected);
    expect([...NATIONAL_ID_SCAN_ENTITIES].toSorted()).toEqual(expected);
  });

  it.each(VALIDATOR_CASES)(
    "%s accepts valid numbers and rejects a wrong check character",
    (entity, valid, invalid) => {
      const validate = NATIONAL_ID_VALIDATORS.get(entity)!;

      expect(valid.map(validate)).toEqual(valid.map(() => true));
      expect(validate(invalid)).toBe(false);
    },
  );

  it("rejects the empty string and letters where digits belong", () => {
    for (const validate of NATIONAL_ID_VALIDATORS.values()) {
      expect(validate("")).toBe(false);
      expect(validate("ABCDEFGHIJKLM")).toBe(false);
    }
  });

  it("reads birth dates strictly", () => {
    expect(isBirthDate({ year: 2000, month: 2, day: 29 })).toBe(true);
    expect(isBirthDate({ year: 1900, month: 2, day: 29 })).toBe(false);
    expect(isBirthDate({ year: 1849, month: 1, day: 1 })).toBe(false);
    expect(isBirthDate({ year: new Date().getUTCFullYear() + 1, month: 1, day: 1 })).toBe(false);
  });

  it("checks Luhn digits", () => {
    expect(luhnDigitsValid("79927398713")).toBe(true);
    expect(luhnDigitsValid("79927398710")).toBe(false);
  });
});

describe("scanNationalIds", () => {
  /** @scenario "Every national ID document is found in each written form it supports" */
  it.each(WRITTEN_FORMS)("finds %s written as %s", (entity, written) => {
    expect(entitiesIn(`Customer record, number ${written}, please update.`)).toEqual([
      [entity, written],
    ]);
  });

  it("finds a number at the very start and end of the text", () => {
    expect(entitiesIn("69631780Q")).toEqual([["ES_NIF", "69631780Q"]]);
    expect(entitiesIn("id: 79032641910")).toEqual([["PL_PESEL", "79032641910"]]);
  });

  it("finds several numbers in one text", () => {
    expect(entitiesIn("DNI 69631780Q, PESEL 79032641910 and SIN 736-320-045.")).toEqual([
      ["ES_NIF", "69631780Q"],
      ["PL_PESEL", "79032641910"],
      ["CA_SIN", "736-320-045"],
    ]);
  });

  /** @scenario "A national ID shaped number whose check character fails is left intact" */
  it("skips numbers whose check character is wrong", () => {
    const text = VALIDATOR_CASES.map(([, , invalid]) => `value ${invalid}.`).join(" ");

    expect(entitiesIn(text)).toEqual([]);
  });

  /** @scenario "A national ID number glued to more letters or digits is left intact" */
  it("skips a valid number glued to more letters or digits, or inside a longer token", () => {
    expect(entitiesIn("ref 979032641910 x")).toEqual([]);
    expect(entitiesIn("ref 790326419100 x")).toEqual([]);
    expect(entitiesIn("ref A79032641910 x")).toEqual([]);
    expect(entitiesIn("path /users/79032641910_x")).toEqual([]);
    expect(entitiesIn("amount 79032641910,50 EUR")).toEqual([]);
    expect(entitiesIn("version 1.79032641910")).toEqual([]);
  });

  /** @scenario "Trace ids, phone numbers, dates, amounts and order numbers are not national IDs" */
  it("skips machine numbers that look nothing like a document", () => {
    const text = [
      "trace 4bf92f3577b34da6a3ce929d0e0e4736 span 00f067aa0ba902b7",
      "session c1d2e3f4-a5b6-4c7d-8e9f-0a1b2c3d4e5f",
      "call +31 6 12345678 or 612 345 678, total 612 345 678 EUR",
      "order 123456789 placed on 12/03/2026 for 49.99 EUR, ticket 2026-0042",
      "tracking 1Z999AA10123456784, version 3.9.0, at 2026-12-19T10:21:33.123Z",
    ].join("\n");

    expect(entitiesIn(text)).toEqual([]);
  });

  it("only the written shapes count: a spaced SIN reads as a phone number", () => {
    expect(entitiesIn("call 736 320 045")).toEqual([]);
  });

  describe("given a recent millisecond timestamp that passes a 13-digit check", () => {
    const TIMESTAMP = "1781001010126";

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2026-12-19T12:00:00Z"));
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    /** @scenario "A recent millisecond timestamp is a national ID only beside an ID word" */
    it("skips it with no ID word before it", () => {
      expect(NATIONAL_ID_VALIDATORS.get("RO_CNP")!(TIMESTAMP)).toBe(true);
      expect(entitiesIn(`{"created_at": ${TIMESTAMP}}`)).toEqual([]);
    });

    /** @scenario "A recent millisecond timestamp is a national ID only beside an ID word" */
    it("finds it when an ID word comes just before it", () => {
      expect(entitiesIn(`CNP: ${TIMESTAMP}`)).toEqual([["RO_CNP", TIMESTAMP]]);
    });
  });

  describe("when a number passes the checks of two documents written the same way", () => {
    /** @scenario "A selection of national ID kinds reads a shared shape as the selected kind" */
    it("reads it as the selected one, not the one first in the table", () => {
      const asOnly = (text: string, entity: string) =>
        scanNationalIds({ text, allowed: new Set([entity]) }).map((match) => match.entity);

      expect(asOnly("id 120101-0137", "FI_PERSONAL_IDENTITY_CODE")).toEqual([
        "FI_PERSONAL_IDENTITY_CODE",
      ]);
      expect(asOnly("id 40030482810", "BE_NRN")).toEqual(["BE_NRN"]);
      expect(asOnly("id 40030482810", "ES_NIF")).toEqual([]);
    });

    /** @scenario "A selection of national ID kinds reads a shared shape as the selected kind" */
    it("redacts it with the selected marker in a custom redaction", () => {
      const redacted = redactEssentialPiiInText({
        text: "id 120101-0137",
        entities: ["FI_PERSONAL_IDENTITY_CODE"],
      });

      expect(redacted.text).toBe("id [FI_PERSONAL_IDENTITY_CODE]");
    });
  });

  it("finds a PESEL of someone born in the 1800s (month plus 80)", () => {
    expect(entitiesIn("PESEL 99810100006")).toEqual([["PL_PESEL", "99810100006"]]);
  });

  it("finds a Hong Kong ID written without brackets", () => {
    expect(entitiesIn("HKID D710726A")).toEqual([["HK_HKID", "D710726A"]]);
  });

  it("returns nothing for text with no digits, fast, even when huge", () => {
    expect(scanNationalIds({ text: "lorem ipsum ".repeat(50_000) })).toEqual([]);
  });
});

describe("national IDs in default redaction", () => {
  /** @scenario "A national ID number in its written form is redacted with its own marker" */
  it("replaces each found number with its typed marker", () => {
    expect(redactEssentialPiiInText({ text: "DNI 69631780Q y NIE Y0748190Z" }).text).toBe(
      "DNI [ES_NIF] y NIE [ES_NIE]",
    );
    expect(redactEssentialPiiInText({ text: "NINO SX 08 50 75 D" }).text).toBe("NINO [UK_NINO]");
  });

  it("leaves a number with a wrong check character in place", () => {
    expect(redactEssentialPiiInText({ text: "DNI 69631780A" }).text).toBe("DNI 69631780A");
  });
});
