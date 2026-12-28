import { parseProcessConfig } from "@langwatch/config";
import { describe, expect, it } from "vitest";

import { platformHealthConfig } from "../platform-health.config.ts";

const probeModelOf = (environment: Record<string, string | undefined>) =>
  parseProcessConfig({
    owners: [{ name: "platform-health", config: platformHealthConfig }],
    environment,
  })["platform-health"].probeModel;

describe("platform health's probe model setting", () => {
  describe("given a deployment that names no health probe model", () => {
    /** @scenario "With no health probe model configured the canaries run on openai/gpt-6-luna" */
    it("reads openai/gpt-6-luna whether the variable is unset or blank", () => {
      expect(probeModelOf({})).toBe("openai/gpt-6-luna");
      expect(probeModelOf({ PLATFORM_HEALTH_PROBE_MODEL: "  " })).toBe("openai/gpt-6-luna");
    });
  });

  describe("given a deployment that names a health probe model", () => {
    /** @scenario "A configured health probe model is the one the canaries run on" */
    it("reads the named model", () => {
      expect(probeModelOf({ PLATFORM_HEALTH_PROBE_MODEL: "anthropic/claude-haiku-4-5" })).toBe(
        "anthropic/claude-haiku-4-5",
      );
    });
  });

  describe("given a deployment that names a health probe model of exactly 200 characters", () => {
    /** @scenario "A health probe model that is not provider/model is refused when the settings load" */
    it("reads it back unchanged, since 200 characters is the limit", () => {
      const model = "openai/" + "a".repeat(193);
      expect(model).toHaveLength(200);
      expect(probeModelOf({ PLATFORM_HEALTH_PROBE_MODEL: model })).toBe(model);
    });
  });

  describe("given a deployment that names a health probe model without a provider or a model", () => {
    /** @scenario "A health probe model that is not provider/model is refused when the settings load" */
    it.each([
      "gpt-6-luna",
      "openai/",
      "/gpt-6-luna",
      "open ai/gpt-6-luna",
      "openai//gpt-6-luna",
      "openai/gpt@6",
      "openai/" + "a".repeat(194),
    ])("refuses %j at config load, naming PLATFORM_HEALTH_PROBE_MODEL", (value) => {
      expect(() => probeModelOf({ PLATFORM_HEALTH_PROBE_MODEL: value })).toThrow(
        expect.objectContaining({
          code: "config_refused",
          refusals: [expect.stringContaining("PLATFORM_HEALTH_PROBE_MODEL")],
        }),
      );
    });
  });
});
