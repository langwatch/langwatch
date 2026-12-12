/**
 * @vitest-environment node
 * A sealed wire cursor opens only in the exact base64url this surface wrote: no stray characters.
 * @see specs/ai-gateway/public-rest-api.feature
 */
import { GatewayInvalidCursorError } from "@langwatch/gateway-contract";
import { describe, expect, it } from "vitest";

import { decodeSealedCursor, encodeSealedCursor } from "../gateway-wire-pagination.rules.ts";

const SEALED = "iv:body:tag";

describe("decodeSealedCursor", () => {
  describe("given a cursor exactly as this surface encoded it", () => {
    it("opens to the sealed value", () => {
      expect(decodeSealedCursor(encodeSealedCursor(SEALED))).toBe(SEALED);
    });
  });

  describe("given that cursor with a stray character added", () => {
    /** @scenario A cursor this surface did not issue is refused */
    it("refuses a stray character in the middle as an invalid cursor", () => {
      const cursor = encodeSealedCursor(SEALED);
      const middle = Math.floor(cursor.length / 2);
      const altered = cursor.slice(0, middle) + "*" + cursor.slice(middle);

      expect(() => decodeSealedCursor(altered)).toThrow(GatewayInvalidCursorError);
    });

    /** @scenario A cursor this surface did not issue is refused */
    it("refuses stray characters at the end as an invalid cursor", () => {
      const altered = encodeSealedCursor(SEALED) + "!!";

      expect(() => decodeSealedCursor(altered)).toThrow(GatewayInvalidCursorError);
    });
  });
});
