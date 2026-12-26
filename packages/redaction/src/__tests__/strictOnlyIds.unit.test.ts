/**
 * Spec: modules/data-privacy/specs/pii-read-around-patterns.feature
 */
import { describe, expect, it } from "vitest";

import { STRICT_ONLY_PII_ENTITIES } from "../piiEntities.ts";
import { findStrictOnlyIds, STRICT_ONLY_ID_RECOGNIZERS } from "../strictOnlyIds.ts";

function foundIn({ entity, text }: { entity: string; text: string }): string[] {
  return STRICT_ONLY_ID_RECOGNIZERS.filter((recognizer) => recognizer.entity === entity).flatMap(
    ({ regex, validate }) =>
      Array.from(text.matchAll(regex), ([raw]) => raw).filter((raw) => validate?.(raw) ?? true),
  );
}

describe("STRICT_ONLY_ID_RECOGNIZERS", () => {
  /** @scenario "Identifiers only the analyzer found have a pattern of their own" */
  it("covers every strict identifier that is not a name or a place", () => {
    const entities = STRICT_ONLY_ID_RECOGNIZERS.map(({ entity }) => entity);
    const missing = STRICT_ONLY_PII_ENTITIES.filter((entity) => !entities.includes(entity));

    expect(missing).toEqual(["LOCATION", "PERSON"]);
    expect(entities).toHaveLength(5);
  });

  /** @scenario "Identifiers only the analyzer found have a pattern of their own" */
  it.each([
    ["AU_ACN", "ACN 004 085 616", "004 085 616"],
    ["AU_ACN", "ACN 004085616", "004085616"],
    ["AU_MEDICARE", "Medicare 2123 45670 1", "2123 45670 1"],
    ["AU_MEDICARE", "Medicare 2123456701/1", "2123456701/1"],
    ["IN_VEHICLE_REGISTRATION", "vehicle MH 12 AB 1234", "MH 12 AB 1234"],
    ["IN_VEHICLE_REGISTRATION", "vehicle KA01B0001", "KA01B0001"],
    ["IN_VOTER", "voter id ABC1234567", "ABC1234567"],
    ["IN_PASSPORT", "passport K12 34567", "K12 34567"],
  ])("finds %s in %j", (entity, text, id) => {
    expect(foundIn({ entity, text })).toEqual([id]);
  });

  it.each([
    ["AU_ACN", "ACN 004 085 617"],
    ["AU_MEDICARE", "Medicare 2123 45671 1"],
    ["AU_MEDICARE", "Medicare 7123 45670 1"],
    ["IN_VEHICLE_REGISTRATION", "vehicle XX 12 AB 1234"],
    ["IN_VOTER", "voter id AB1234567"],
    ["IN_PASSPORT", "passport Q1234567"],
  ])("leaves %s in %j", (entity, text) => {
    expect(foundIn({ entity, text })).toEqual([]);
  });

  it("never matches without a word that names the identifier", () => {
    for (const { contextRequired, contextWords } of STRICT_ONLY_ID_RECOGNIZERS) {
      expect(contextRequired && contextWords.length).toBeGreaterThan(0);
    }
  });
});

describe("findStrictOnlyIds", () => {
  /** @scenario "Identifiers only the analyzer found are masked with a word that names them" */
  it("finds the number near a word that names it", () => {
    expect(findStrictOnlyIds("Our ACN is 004 085 616.")).toEqual([
      { entity: "AU_ACN", start: 11, end: 22 },
    ]);
  });

  it.each([
    "acn: 004 085 616",
    `{"acn_number":"004 085 616"}`,
    `{"acnNumber":"004 085 616"}`,
    `{"companyACN":"004 085 616"}`,
    `{"ACNNumber":"004 085 616"}`,
    `{"MEDICARENumber":"2123 45670 1"}`,
    "ACNs 004 085 616",
    "004 085 616 is the ACN",
  ])("reads the word in %j", (text) => {
    expect(findStrictOnlyIds(text)).toHaveLength(1);
  });

  it.each(["Acne order 004 085 616", "ACNE order 004 085 616", "Macn 004 085 616"])(
    "leaves the number near another word that holds it: %j",
    (text) => {
      expect(findStrictOnlyIds(text)).toEqual([]);
    },
  );

  it("leaves the number without that word, or with it far away", () => {
    expect(findStrictOnlyIds("Order 004 085 616")).toEqual([]);
    expect(findStrictOnlyIds(`ACN ${"-".repeat(60)} 004 085 616`)).toEqual([]);
  });
});
