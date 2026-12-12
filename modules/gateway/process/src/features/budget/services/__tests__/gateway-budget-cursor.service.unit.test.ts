import { GatewayInvalidCursorError } from "@langwatch/gateway-contract";
import { MemberNotConfiguredError } from "@langwatch/process-stores";
import { describe, expect, it } from "vitest";

import type { GatewayCipher } from "../../../../repositories/gateway.repositories.ts";
import { GatewayBudgetCursorService } from "../gateway-budget-cursor.service.ts";

/** A cipher whose process was started without an encryption key. */
const unconfiguredCipher: GatewayCipher = {
  encrypt: () => {
    throw new MemberNotConfiguredError("encryption", "set the encryption key");
  },
  decrypt: () => {
    throw new MemberNotConfiguredError("encryption", "set the encryption key");
  },
};

describe("GatewayBudgetCursorService", () => {
  describe("given a cipher with no key configured", () => {
    it("reports the missing key rather than an invalid cursor", () => {
      const service = GatewayBudgetCursorService.create({ cipher: unconfiguredCipher });

      let refusal: unknown;
      try {
        service.open({ sealed: "iv:body:tag" });
      } catch (error) {
        refusal = error;
      }

      expect(refusal).toBeInstanceOf(MemberNotConfiguredError);
      expect(refusal).not.toBeInstanceOf(GatewayInvalidCursorError);
    });
  });
});
