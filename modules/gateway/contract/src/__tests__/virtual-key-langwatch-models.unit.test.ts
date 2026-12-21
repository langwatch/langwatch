/**
 * @vitest-environment node
 * A key's LangWatch models switch, off unless named (ADR-269).
 * Spec: specs/ai-gateway/virtual-key-langwatch-models.feature
 */
import { parseVirtualKeyConfig, virtualKeyConfigPatchSchema } from "@langwatch/gateway-contract";
import { describe, expect, it } from "vitest";

describe("a virtual key's LangWatch models switch", () => {
  describe("when a key is created without naming it", () => {
    /** @scenario "A new virtual key has LangWatch models switched off" */
    it("reads off", () => {
      expect(parseVirtualKeyConfig({}).langwatchModels).toBe(false);
    });
  });

  describe("when the config names it on", () => {
    it("reads on", () => {
      expect(parseVirtualKeyConfig({ langwatchModels: true }).langwatchModels).toBe(true);
    });
  });

  describe("when a patch sets it", () => {
    it("names only that section", () => {
      expect(virtualKeyConfigPatchSchema.parse({ langwatchModels: true })).toEqual({
        langwatchModels: true,
      });
    });
  });
});
