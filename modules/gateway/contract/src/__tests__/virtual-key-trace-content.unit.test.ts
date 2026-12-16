/**
 * @vitest-environment node
 * A key's trace content setting. Spec: specs/ai-gateway/trace-content.feature
 */
import {
  parseVirtualKeyConfig,
  virtualKeyConfigPatchSchema,
  virtualKeyConfigSchema,
} from "@langwatch/gateway-contract";
import { describe, expect, it } from "vitest";

describe("a virtual key's trace content", () => {
  describe("when the config is parsed", () => {
    /** @scenario "A key's config takes the trace content setting" */
    it("reads structural as set", () => {
      expect(parseVirtualKeyConfig({ traceContent: "structural" }).traceContent).toBe("structural");
    });

    it("reads content when the field is absent", () => {
      expect(parseVirtualKeyConfig({}).traceContent).toBe("content");
    });

    it("refuses a value it does not know", () => {
      expect(virtualKeyConfigSchema.validate({ traceContent: "redacted" })).toBe(false);
    });
  });

  describe("when a patch sets it", () => {
    it("names only that section", () => {
      expect(virtualKeyConfigPatchSchema.parse({ traceContent: "structural" })).toEqual({
        traceContent: "structural",
      });
    });
  });
});
