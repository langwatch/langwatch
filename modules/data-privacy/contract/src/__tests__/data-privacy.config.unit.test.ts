import { parseProcessConfig } from "@langwatch/config";
import { describe, expect, it } from "vitest";

import { dataPrivacyConfig } from "../data-privacy.config.ts";

const read = (source: Record<string, string | undefined>) =>
  parseProcessConfig({
    owners: [{ name: "data-privacy", config: dataPrivacyConfig }],
    environment: source,
  })["data-privacy"];

describe("data privacy server configuration", () => {
  describe("given the enforcement switch is written the way the deployment reads it", () => {
    /** @scenario "One variable has one owner across every process" */
    it("carries it as written, so every process reaches one answer", () => {
      expect(read({ LANGWATCH_DATA_PRIVACY_ENFORCEMENT: "off" }).enforcement).toBe("off");
      expect(read({}).enforcement).toBeUndefined();
    });
  });

  describe("given no privacy variable is set", () => {
    /** @scenario "The privacy variables are read the way the application reads them" */
    it("leaves redaction on and names no PII model", () => {
      const config = read({});

      expect(config.enforcement).toBeUndefined();
      expect(config.piiRedactionModelEndpoint).toBeUndefined();
    });
  });

  describe("given the PII redaction model settings", () => {
    /** @scenario "One setting names the model by Lambda ARN or by address" */
    it("carries the one setting as written, an ARN or an address, and leaves it unset by default", () => {
      const arn = "arn:aws:lambda:eu-central-1:123456789012:function:pii-model:live";

      expect(read({ PII_REDACTION_MODEL_ENDPOINT: arn }).piiRedactionModelEndpoint).toBe(arn);
      expect(
        read({ PII_REDACTION_MODEL_ENDPOINT: "http://pii-redaction-model:8080" })
          .piiRedactionModelEndpoint,
      ).toBe("http://pii-redaction-model:8080");
      expect(read({}).piiRedactionModelEndpoint).toBeUndefined();
    });
  });

  describe("given native enforcement is turned off", () => {
    /** @scenario "A feature reads its configuration through its own schema" */
    it("carries the deployment's own word for it", () => {
      expect(read({ LANGWATCH_DATA_PRIVACY_ENFORCEMENT: "off" }).enforcement).toBe("off");
    });
  });
});
