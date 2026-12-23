/**
 * Spec: modules/evaluation/specs/pii-evaluator-on-model.feature
 */
import { describe, expect, it } from "vitest";

import {
  maskNationalIdsInText,
  withNationalIdFindings,
} from "../pii-national-id-findings.rules.ts";

const BOTH = ["in_aadhaar", "br_cpf"];

describe("withNationalIdFindings", () => {
  describe("when the word Aadhaar stands beside a number whose check digit fails", () => {
    /** @scenario "A number that fails its check digit is not a national ID finding" */
    it("adds no finding, though the redaction floor would mask it on the word", () => {
      const text = "Aadhaar 2345 6789 0125";

      const merged = withNationalIdFindings({
        text,
        entities: BOTH,
        findings: [],
        anonymized: text,
      });

      expect(merged).toEqual({ findings: [], anonymized: text });
    });
  });

  describe("when the model masked the text around a number it missed", () => {
    it("masks the number in the model's anonymized text by its own digits", () => {
      const text = "aadhaar@example.com 234567890124";

      const merged = withNationalIdFindings({
        text,
        entities: BOTH,
        findings: [{ entity_type: "EMAIL_ADDRESS", score: 1, start: 0, end: 19 }],
        anonymized: "<EMAIL_ADDRESS> 234567890124",
      });

      expect(merged).toEqual({
        findings: [
          { entity_type: "EMAIL_ADDRESS", score: 1, start: 0, end: 19 },
          { entity_type: "IN_AADHAAR", score: 1, start: 20, end: 32 },
        ],
        anonymized: "<EMAIL_ADDRESS> <IN_AADHAAR>",
      });
    });
  });

  describe("when the model already reported the number under another entity", () => {
    it("keeps the model's finding alone", () => {
      const text = "CPF 123.456.789-09";
      const findings = [{ entity_type: "US_BANK_NUMBER", score: 0.6, start: 4, end: 18 }];

      const merged = withNationalIdFindings({ text, entities: BOTH, findings, anonymized: text });

      expect(merged.findings).toEqual(findings);
    });
  });

  describe("when a model finding covers only part of the number", () => {
    /** @scenario "A found number the model only partly covered is masked whole" */
    it("adds the whole number and masks the digits the model left", () => {
      const text = "CPF 123.456.789-09";
      const findings = [{ entity_type: "US_BANK_NUMBER", score: 0.6, start: 4, end: 11 }];

      const merged = withNationalIdFindings({
        text,
        entities: BOTH,
        findings,
        anonymized: "CPF <US_BANK_NUMBER>.789-09",
      });

      expect(merged.findings).toContainEqual({
        entity_type: "BR_CPF",
        score: 1,
        start: 4,
        end: 18,
      });
      expect(merged.anonymized).toBe("CPF <BR_CPF>");
    });

    /** @scenario "A found number the model only partly covered is masked whole" */
    it("masks the digits left when the model's text cannot be rebuilt from offsets", () => {
      const text = "CPF 123.456.789-09";
      const findings = [{ entity_type: "US_BANK_NUMBER", score: 0.6, start: 4, end: 11 }];

      const merged = withNationalIdFindings({
        text,
        entities: BOTH,
        findings,
        anonymized: "Cpf <US_BANK_NUMBER>.789-09",
      });

      expect(merged.anonymized).toBe("CPF <BR_CPF>");
    });
  });

  describe("when a grouped Aadhaar shape is the start of a longer grouped number", () => {
    /** @scenario "A number inside a longer grouped number is not a national ID finding" */
    it("adds no finding for the twelve digits inside it", () => {
      const text = "Aadhaar 2345 6789 0124 5678";

      const merged = withNationalIdFindings({
        text,
        entities: BOTH,
        findings: [],
        anonymized: text,
      });

      expect(merged).toEqual({ findings: [], anonymized: text });
    });
  });

  describe("when two CPF numbers stand side by side in a rewritten answer", () => {
    /** @scenario "Found numbers stay masked however the model rewrote the text" */
    it("masks each of them", () => {
      const text = "CPF 123.456.789-09 529.982.247-25";

      const merged = withNationalIdFindings({
        text,
        entities: BOTH,
        findings: [],
        anonymized: "Cpf 123.456.789-09 529.982.247-25",
      });

      expect(merged.anonymized).toBe("Cpf <BR_CPF> <BR_CPF>");
    });
  });

  describe("when the model's rewrite writes a found number in other groups", () => {
    /** @scenario "Found numbers stay masked however the model rewrote the text" */
    it("masks it by rebuilding the answer from the original text", () => {
      const text = "Aadhaar 2345 6789 0124";

      const merged = withNationalIdFindings({
        text,
        entities: BOTH,
        findings: [],
        anonymized: "The id is 234567890124",
      });

      expect(merged.anonymized).toBe("Aadhaar <IN_AADHAAR>");
    });
  });

  describe("when the text is longer than one native scan reads", () => {
    it("finds a number at the end of a 600,000 character text and one across a window edge", () => {
      const padding = "x ".repeat(99_995);
      const text = `${padding}CPF 123.456.789-09 ${"y ".repeat(200_000)}id 2345 6789 0124`;

      const merged = withNationalIdFindings({
        text,
        entities: BOTH,
        findings: [],
        anonymized: undefined,
      });

      expect(merged.findings.map((finding) => finding.entity_type)).toEqual([
        "BR_CPF",
        "IN_AADHAAR",
      ]);
      expect(merged.findings[1]?.end).toBe(text.length);
      expect(text.slice(merged.findings[0]!.start, merged.findings[0]!.end)).toBe("123.456.789-09");
    });
  });

  describe("when the text repeats one number many times", () => {
    it("reports each occurrence", () => {
      const text = Array.from({ length: 2_000 }, () => "CPF 123.456.789-09").join(" ");

      const merged = withNationalIdFindings({
        text,
        entities: ["br_cpf"],
        findings: [],
        anonymized: text,
      });

      expect(merged.findings).toHaveLength(2_000);
      expect(merged.anonymized).not.toContain("123.456.789-09");
    });
  });

  describe("when a found number's digits also stand inside a longer number", () => {
    it("masks the CPF and leaves the longer invoice number whole", () => {
      const text = "CPF 52998224725, invoice 529982247251";

      const merged = withNationalIdFindings({
        text,
        entities: BOTH,
        findings: [],
        anonymized: text,
      });

      expect(merged).toEqual({
        findings: [{ entity_type: "BR_CPF", score: 1, start: 4, end: 15 }],
        anonymized: "CPF <BR_CPF>, invoice 529982247251",
      });
    });

    it("masks the Aadhaar number and leaves the card that holds the same digits whole", () => {
      const text = "card 4111 2345 6789 0124 and id 2345 6789 0124";

      const merged = withNationalIdFindings({
        text,
        entities: BOTH,
        findings: [],
        anonymized: text,
      });

      expect(merged).toEqual({
        findings: [{ entity_type: "IN_AADHAAR", score: 1, start: 32, end: 46 }],
        anonymized: "card 4111 2345 6789 0124 and id <IN_AADHAAR>",
      });
    });

    it("masks only whole written numbers when the model's text cannot be rebuilt from offsets", () => {
      const text = "card 4111 2345 6789 0124 and id 2345 6789 0124";

      const merged = withNationalIdFindings({
        text,
        entities: BOTH,
        findings: [],
        anonymized: "Card 4111 2345 6789 0124 and id 2345 6789 0124",
      });

      expect(merged.anonymized).toBe("Card 4111 2345 6789 0124 and id <IN_AADHAAR>");
    });
  });

  describe("when a scan window cuts a longer grouped number", () => {
    it("does not report the 12 digits before the cut as an Aadhaar number", () => {
      const text = `${"x".repeat(199_985)} 2345 6789 0124 5678 tail`;

      const merged = withNationalIdFindings({
        text,
        entities: BOTH,
        findings: [],
        anonymized: undefined,
      });

      expect(merged.findings).toEqual([]);
    });

    it("does not report the 12 digits after the cut as an Aadhaar number", () => {
      const text = `${"x".repeat(199_794)} 1111 2345 6789 0124 end ${"y".repeat(1_000)}`;

      const merged = withNationalIdFindings({
        text,
        entities: BOTH,
        findings: [],
        anonymized: undefined,
      });

      expect(merged.findings).toEqual([]);
    });
  });

  describe("when a long check holds tens of thousands of numbers and model findings", () => {
    it("answers in time that grows with the text, not with numbers times findings", () => {
      const piece = "a@b.co 123.456.789-09 ";
      const count = 45_000;
      const text = piece.repeat(count);
      const findings = Array.from({ length: count }, (_, i) => ({
        entity_type: "EMAIL_ADDRESS",
        score: 1,
        start: i * piece.length,
        end: i * piece.length + 6,
      }));
      const anonymized = "<EMAIL_ADDRESS> 123.456.789-09 ".repeat(count);

      const startedAt = performance.now();
      const merged = withNationalIdFindings({ text, entities: BOTH, findings, anonymized });
      const elapsedMs = performance.now() - startedAt;

      expect(merged.findings).toHaveLength(2 * count);
      expect(merged.anonymized).toBe("<EMAIL_ADDRESS> <BR_CPF> ".repeat(count));
      expect(elapsedMs).toBeLessThan(10_000);
    });
  });
});

describe("withNationalIdFindings, given an ID written with JSON escapes", () => {
  it("never answers with a text that still holds it", () => {
    const text = String.raw`{"content":"id 065217\/9341, Ana"}`;
    const { findings, anonymized } = withNationalIdFindings({
      text,
      entities: ["CZ_SK_BIRTH_NUMBER"],
      findings: [],
      anonymized: `${text} `,
    });

    expect(findings.map(({ entity_type }) => entity_type)).toEqual(["CZ_SK_BIRTH_NUMBER"]);
    expect(anonymized ?? "").not.toContain("9341");
  });
});

describe("maskNationalIdsInText", () => {
  /** @scenario "A national ID after an escaped line break is masked when the policy is unreadable" */
  it("masks an ID after an escaped line break and keeps the JSON valid", () => {
    const sent = JSON.stringify({ content: "BSN\n4197.00.407\nok", cnp: 6250913128785 });

    expect(JSON.parse(maskNationalIdsInText(sent))).toEqual({
      content: "BSN\n[NL_BSN]\nok",
      cnp: "[RO_CNP]",
    });
  });

  /** @scenario "A national ID that only the text as sent shows is found" */
  it("masks an ID that a decoded slash joins to another number", () => {
    const sent = String.raw`{"c":"id\/2827\/69631780Q"}`;

    expect(maskNationalIdsInText(sent)).toBe(String.raw`{"c":"id\/2827\/[ES_NIF]"}`);
  });

  /** @scenario "A national ID that only the text as sent shows is found" */
  it("reports an ID that a decoded slash joins to another number", () => {
    const text = String.raw`{"c":"id\/2827\/69631780Q"}`;
    const start = text.indexOf("69631780Q");

    const merged = withNationalIdFindings({
      text,
      entities: ["es_nif"],
      findings: [],
      anonymized: text,
    });

    expect(merged).toEqual({
      findings: [{ entity_type: "ES_NIF", score: 1, start, end: start + 9 }],
      anonymized: String.raw`{"c":"id\/2827\/<ES_NIF>"}`,
    });
  });

  /** @scenario "A value the model masks without reporting it is not shown again" */
  it("withholds the masked text when an escaped ID stands beside such a value", () => {
    const merged = withNationalIdFindings({
      text: String.raw`{"content":"id 065217\/9341, Ana"}`,
      entities: ["cz_sk_birth_number"],
      findings: [],
      anonymized: '{"content":"id 065217/9341, <PERSON>"}',
    });

    expect(merged.findings.map((finding) => finding.entity_type)).toEqual(["CZ_SK_BIRTH_NUMBER"]);
    expect(merged.anonymized).toBeUndefined();
  });

  /** @scenario "A value after a list number is redacted" */
  it("masks an Aadhaar number after a list number", () => {
    expect(maskNationalIdsInText("Members:\n1 2341 2341 2346\n2 2345 6789 0124")).toBe(
      "Members:\n1 [IN_AADHAAR]\n2 [IN_AADHAAR]",
    );
  });

  it("masks a CPF that stands past the native engine's scan limit", () => {
    const text = `${"a".repeat(250_001)} CPF 123.456.789-09`;

    expect(maskNationalIdsInText(text)).toBe(`${"a".repeat(250_001)} CPF [BR_CPF]`);
  });

  it("leaves a number beside the word Aadhaar whose check digit fails", () => {
    expect(maskNationalIdsInText("Aadhaar 2345 6789 0125")).toBe("Aadhaar 2345 6789 0125");
  });

  it("masks a grouped Aadhaar number and a CPF with typed markers", () => {
    expect(maskNationalIdsInText("id 2345 6789 0124, CPF 529.982.247-25")).toBe(
      "id [IN_AADHAAR], CPF [BR_CPF]",
    );
  });
});

describe("national ID and tax numbers from other countries", () => {
  describe("when the check asks for the Spanish DNI and the model missed it", () => {
    /** @scenario "The evaluator reports a national ID number the model missed" */
    it("adds the number and masks it in the model's rewritten answer", () => {
      const text = "Mi DNI es 69631780Q, gracias";

      const merged = withNationalIdFindings({
        text,
        entities: ["es_nif"],
        findings: [],
        anonymized: "Mi DNI es 69631780Q, ¡gracias!",
      });

      expect(merged).toEqual({
        findings: [{ entity_type: "ES_NIF", score: 1, start: 10, end: 19 }],
        anonymized: "Mi DNI es <ES_NIF>, ¡gracias!",
      });
    });
  });

  describe("when the model's rewrite writes a found number in lower case", () => {
    /** @scenario "Found numbers stay masked however the model rewrote the text" */
    it("still masks it", () => {
      const merged = withNationalIdFindings({
        text: "Mi DNI es 69631780Q",
        entities: ["es_nif"],
        findings: [],
        anonymized: "mi dni es 69631780q",
      });

      expect(merged.anonymized).toBe("mi dni es <ES_NIF>");
    });
  });

  describe("when the model's rewrite regroups a fiscal code whose digit groups are short", () => {
    /** @scenario "Found numbers stay masked however the model rewrote the text" */
    it("rebuilds the answer from the original text instead of returning the code", () => {
      const merged = withNationalIdFindings({
        text: "Codice UUEJJQ53S68R411P",
        entities: ["it_fiscal_code"],
        findings: [],
        anonymized: "Il codice è uuejjq 53s68 r411p",
      });

      expect(merged.anonymized).toBe("Codice <IT_FISCAL_CODE>");
    });
  });

  describe("when the check did not ask for that document", () => {
    it("adds no finding", () => {
      const text = "PESEL 79032641910";

      const merged = withNationalIdFindings({
        text,
        entities: ["es_nif"],
        findings: [],
        anonymized: text,
      });

      expect(merged.findings).toEqual([]);
    });
  });

  /** @scenario "Other countries' national IDs are masked when the project's policy cannot be read" */
  it("masks every proven number when telemetry cannot read its policy", () => {
    expect(maskNationalIdsInText("NINO SX 08 50 75 D, SIN 736-320-045, BSN 4197.00.407")).toBe(
      "NINO [UK_NINO], SIN [CA_SIN], BSN [NL_BSN]",
    );
  });

  it("leaves a number whose check character is wrong", () => {
    expect(maskNationalIdsInText("DNI 69631780A")).toBe("DNI 69631780A");
  });
});
