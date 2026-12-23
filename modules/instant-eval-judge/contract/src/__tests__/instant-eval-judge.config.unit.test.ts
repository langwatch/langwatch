import { ConfigParseError, parseProcessConfig } from "@langwatch/config";
import { describe, expect, it } from "vitest";

import { instantEvalJudgeConfig } from "../instant-eval-judge.config.ts";

const read = (environment: Record<string, string | undefined>) =>
  parseProcessConfig({
    owners: [{ name: "instant-eval-judge", config: instantEvalJudgeConfig }],
    environment,
  })["instant-eval-judge"];

describe("instant eval judge server configuration", () => {
  describe("given a deployment names no judge origin", () => {
    it("boots without one", () => {
      expect(read({}).classifierBaseUrl).toBeUndefined();
    });
  });

  describe("given a deployment names an https judge origin", () => {
    it("carries it", () => {
      expect(read({ JEV_BASE_URL: "https://judge.example.com" }).classifierBaseUrl).toBe(
        "https://judge.example.com",
      );
    });
  });

  describe("given a deployment names a plaintext judge origin", () => {
    it("refuses to boot, because the judge key would travel in clear", () => {
      expect(() => read({ JEV_BASE_URL: "http://judge.example.com" })).toThrow(ConfigParseError);
      expect(() => read({ JEV_BASE_URL: "http://judge.example.com" })).toThrow(/JEV_BASE_URL/);
    });
  });

  describe("given a deployment that sets no rate", () => {
    it("takes the shipped deployment and project rates", () => {
      const config = read({});
      expect(config.globalTokensPerSecond).toBe(300_000);
      expect(config.tenantTokensPerSecond).toBe(150_000);
    });
  });

  describe("given a deployment names a gateway origin", () => {
    /** @scenario "The app starts with a plaintext gateway origin and its gateway legs stay shut" */
    it("carries an https origin and leaves it unset otherwise", () => {
      expect(read({}).gatewayBaseUrl).toBeUndefined();
      expect(
        read({ INSTANT_EVAL_GATEWAY_BASE_URL: "https://gateway.example.com" }).gatewayBaseUrl,
      ).toBe("https://gateway.example.com");
    });

    /** @scenario "The app starts with a plaintext gateway origin and its gateway legs stay shut" */
    it("reads a plaintext or malformed origin as given, so it never stops the app starting", () => {
      expect(
        read({ INSTANT_EVAL_GATEWAY_BASE_URL: "http://gateway.example.com" }).gatewayBaseUrl,
      ).toBe("http://gateway.example.com");
      expect(read({ INSTANT_EVAL_GATEWAY_BASE_URL: "not a url" }).gatewayBaseUrl).toBe("not a url");
      expect(read({ INSTANT_EVAL_GATEWAY_BASE_URL: "  " }).gatewayBaseUrl).toBeUndefined();
    });
  });
});
