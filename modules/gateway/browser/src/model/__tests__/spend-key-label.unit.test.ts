/**
 * @see ../spend-key-label.ts
 * @see modules/instant-eval/specs/instant-eval-billing.feature
 * @see modules/data-privacy/specs/pii-redaction-billing.feature
 */

import { describe, expect, it } from "vitest";

import { spendKeyLabel } from "../spend-key-label";

const UNLABELLED = { labels: [], metadata: "" };

describe("given a spend row an online evaluation's judge call wrote", () => {
  const row = { virtualKeyId: "", requestType: "instant_eval", labels: ["online_evaluation"] };

  describe("when the spend page names its key", () => {
    /** @scenario "An online evaluation's spend row reads as that evaluation" */
    it("says the evaluation's name", () => {
      const metadata = JSON.stringify({ online_evaluation_name: "Tone of voice" });

      expect(spendKeyLabel({ row: { ...row, metadata }, virtualKeyName: undefined })).toBe(
        "Tone of voice (online evaluation)",
      );
    });

    it("falls back to the request type when the row names none", () => {
      expect(spendKeyLabel({ row: { ...row, metadata: "" }, virtualKeyName: undefined })).toBe(
        "Instant Evals",
      );
    });

    it("keeps the name of a virtual key that carries the same label", () => {
      expect(
        spendKeyLabel({
          row: { ...row, virtualKeyId: "vk_1", metadata: "" },
          virtualKeyName: "prod key",
        }),
      ).toBe("prod key");
    });
  });
});

describe("given a spend row of request type instant_eval with no virtual key", () => {
  describe("when the spend page names its key", () => {
    /** @scenario "A spend row with no virtual key and the instant eval request type reads as Instant Evals" */
    it("says Instant Evals", () => {
      expect(
        spendKeyLabel({
          row: { ...UNLABELLED, virtualKeyId: "", requestType: "instant_eval" },
          virtualKeyName: undefined,
        }),
      ).toBe("Instant Evals");
    });
  });
});

describe("given a spend row of request type instant_eval_decision_model with no virtual key", () => {
  describe("when the spend page names its key", () => {
    /** @scenario "A spend row with no virtual key and the own decision model request type reads as Own model" */
    it("says Own model", () => {
      expect(
        spendKeyLabel({
          row: { ...UNLABELLED, virtualKeyId: "", requestType: "instant_eval_decision_model" },
          virtualKeyName: undefined,
        }),
      ).toBe("Own model");
    });
  });
});

describe("given a spend row of request type pii_redaction with no virtual key", () => {
  describe("when the spend page names its key", () => {
    /** @scenario "A spend row with no virtual key and the pii redaction request type reads as PII redaction" */
    it("says PII redaction", () => {
      expect(
        spendKeyLabel({
          row: { ...UNLABELLED, virtualKeyId: "", requestType: "pii_redaction" },
          virtualKeyName: undefined,
        }),
      ).toBe("PII redaction");
    });
  });
});

describe("given a gateway request row", () => {
  describe("when the spend page names its key", () => {
    it("says the key's name, or its id when the name is unknown", () => {
      expect(
        spendKeyLabel({
          row: { ...UNLABELLED, virtualKeyId: "vk_1", requestType: "chat" },
          virtualKeyName: "prod key",
        }),
      ).toBe("prod key");
      expect(
        spendKeyLabel({
          row: { ...UNLABELLED, virtualKeyId: "vk_1", requestType: "chat" },
          virtualKeyName: undefined,
        }),
      ).toBe("vk_1");
    });
  });
});
