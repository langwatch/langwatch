/**
 * @vitest-environment node
 * A budget page cursor opens only as this list sealed it: unaltered, under this key,
 * with a key set.
 * @see specs/ai-gateway/public-rest-api.feature
 */
import { randomBytes } from "node:crypto";

import { GatewayInvalidCursorError } from "@langwatch/gateway-contract";
import { aesEncryption, MemberNotConfiguredError } from "@langwatch/process-stores";
import { Temporal } from "@langwatch/time";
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

const CURSOR = {
  createdAt: Temporal.Instant.fromEpochMilliseconds(1_700_000_000_000),
  id: "bdg_1",
};

describe("GatewayBudgetCursorService", () => {
  describe("given a cipher with no key configured", () => {
    it("reports the missing key rather than an invalid cursor", () => {
      const service = GatewayBudgetCursorService.create({ cipher: unconfiguredCipher });

      expect(() => service.open({ sealed: "iv:body:tag" })).toThrow(MemberNotConfiguredError);
    });
  });

  describe("given the real encryption member", () => {
    const service = GatewayBudgetCursorService.create({ cipher: aesEncryption(randomBytes(32)) });
    const sealed = service.seal({ cursor: CURSOR });

    /** @scenario A cursor this surface did not issue is refused */
    it("refuses a cursor whose tag carries characters the decoder would drop", () => {
      const [iv, body, tag] = sealed.split(":");

      expect(() => service.open({ sealed: `${iv}:${body}:${tag}zz` })).toThrow(
        GatewayInvalidCursorError,
      );
    });

    it("opens the unaltered cursor to where it was sealed", () => {
      const opened = service.open({ sealed });

      expect(opened.createdAt.epochMilliseconds).toBe(CURSOR.createdAt.epochMilliseconds);
      expect(opened.id).toBe(CURSOR.id);
    });

    /** @scenario A cursor this surface did not issue is refused */
    it("refuses a cursor sealed under another key", () => {
      const other = GatewayBudgetCursorService.create({ cipher: aesEncryption(randomBytes(32)) });

      expect(() => service.open({ sealed: other.seal({ cursor: CURSOR }) })).toThrow(
        GatewayInvalidCursorError,
      );
    });
  });
});
