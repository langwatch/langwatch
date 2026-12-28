/** Spec: modules/data-privacy/specs/pii-model-field-scope.feature */
import {
  PLATFORM_DEFAULT_DATA_PRIVACY,
  type ResolvedDataPrivacy,
} from "@langwatch/data-privacy-contract";
import { describe, expect, it } from "vitest";

import { withPiiRedactionLevel } from "../pii-redaction-level.rules.ts";
import { strictestDataPrivacy } from "../strictest-data-privacy.rules.ts";

function strict(pii: Partial<ResolvedDataPrivacy["pii"]>): ResolvedDataPrivacy {
  return structuredClone({
    ...PLATFORM_DEFAULT_DATA_PRIVACY,
    pii: { ...PLATFORM_DEFAULT_DATA_PRIVACY.pii, level: "strict" as const, ...pii },
  });
}

describe("strictestDataPrivacy model field rule", () => {
  describe("when every member lists fields", () => {
    /** @scenario "A fold over projects keeps a field rule only when every project has one" */
    it("keeps the union of their fields and the categories all of them skip", () => {
      const folded = strictestDataPrivacy([
        strict({ fields: ["user_name"], skipCategories: ["system", "tools"] }),
        strict({ fields: ["counterparty"], skipCategories: ["system"] }),
      ]);

      expect(folded.pii.fields).toEqual(["user_name", "counterparty"]);
      expect(folded.pii.skipCategories).toEqual(["system"]);
    });
  });

  describe("when one member lists no fields", () => {
    /** @scenario "A fold over projects keeps a field rule only when every project has one" */
    it("sends every text to the model", () => {
      const folded = strictestDataPrivacy([
        strict({ fields: ["user_name"], skipCategories: ["system"] }),
        strict({}),
      ]);

      expect(folded.pii.fields).toBeUndefined();
      expect(folded.pii.skipCategories).toBeUndefined();
    });
  });
});

describe("withPiiRedactionLevel model field rule", () => {
  const config = {
    pii: { level: "strict" as const, fields: ["user_name"], skipCategories: ["system" as const] },
  };

  describe("when the public level becomes Essential", () => {
    /** @scenario "Setting the public PII level to Essential drops the field rule" */
    it("drops the fields and skipped categories", () => {
      expect(withPiiRedactionLevel({ config, level: "ESSENTIAL" })).toEqual({
        pii: { level: "essential" },
      });
    });
  });

  describe("when the public level stays Strict", () => {
    it("keeps the field rule", () => {
      expect(withPiiRedactionLevel({ config, level: "STRICT" })).toEqual(config);
    });
  });
});
