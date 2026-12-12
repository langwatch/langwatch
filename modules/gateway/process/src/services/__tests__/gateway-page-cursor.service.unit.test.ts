import { GatewayInvalidCursorError } from "@langwatch/gateway-contract";
import { MemberNotConfiguredError } from "@langwatch/process-stores";
import { describe, expect, it } from "vitest";

import type { GatewayCipher } from "../../repositories/gateway.repositories.ts";
import { encodeSealedCursor } from "../../rules/gateway-wire-pagination.rules.ts";
import { GatewayPageCursorService } from "../gateway-page-cursor.service.ts";

/** A cipher whose process was started without an encryption key. */
const unconfiguredCipher: GatewayCipher = {
  encrypt: () => {
    throw new MemberNotConfiguredError("encryption", "set the encryption key");
  },
  decrypt: () => {
    throw new MemberNotConfiguredError("encryption", "set the encryption key");
  },
};

describe("GatewayPageCursorService", () => {
  describe("given a cipher with no key configured", () => {
    it("reports the missing key rather than an invalid cursor", () => {
      const service = GatewayPageCursorService.create({ cipher: unconfiguredCipher });
      const cursor = encodeSealedCursor("iv:body:tag");

      let refusal: unknown;
      try {
        service.open({ list: "virtual-keys", cursor });
      } catch (error) {
        refusal = error;
      }

      expect(refusal).toBeInstanceOf(MemberNotConfiguredError);
      expect(refusal).not.toBeInstanceOf(GatewayInvalidCursorError);
    });
  });
});
