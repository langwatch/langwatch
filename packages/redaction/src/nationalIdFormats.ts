/**
 * The documents the national ID scan knows, by the shape they are written in, with their
 * validators. Spec: specs/data-privacy/pii-redaction.feature
 */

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
export interface IdFormat {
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
export const FORMATS: ReadonlyMap<string, readonly IdFormat[]> = new Map<
  string,
  readonly IdFormat[]
>([
  ["d11", [TR_TCKN, NO_FNR, BE_NRN, EE_LT, PL_PESEL]],
  ["d13", [RO_CNP, SI_EMSO, RS_JMBG, CH_AHV, ZA_ID]],
  ["d15", [FR_NIR, AE_EMIRATES_ID]],
  ["x15", [FR_NIR]],
  ["d18", [CN_RIC]],
  ["x18", [CN_RIC, MX_CURP]],
  ["x13", [MX_RFC]],
  ["x16", [IT_FISCAL_CODE]],
  ["x9", [ES_NIF, ES_NIE, SG_NRIC_FIN, UK_NINO, IE_PPS, HK_HKID]],
  ["x8", [IE_PPS, HK_HKID]],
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
export const MAX_WINDOW_RUNS = 7;
export const MAX_WINDOW_LENGTH = 18;

/**
 * Each table shape's run count and length as `runs * 100 + length`, so a window whose size no
 * document has is skipped before its key is built.
 */
export const WINDOW_SIZES: ReadonlySet<number> = new Set(
  [...FORMATS.keys()].map((key) => {
    const runs = key.match(/[dx]\d+/g) ?? [];
    return runs.length * 100 + runs.reduce((sum, run) => sum + Number(run.slice(1)), 0);
  }),
);
