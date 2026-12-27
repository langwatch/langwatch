import { parseProcessConfig } from "@langwatch/config";
import { describe, expect, it } from "vitest";

import { dataPrivacyConfig } from "../data-privacy.config.ts";

const read = (source: Record<string, string | undefined>) =>
  parseProcessConfig({
    owners: [{ name: "data-privacy", config: dataPrivacyConfig }],
    environment: source,
  })["data-privacy"];

describe("data privacy server configuration", () => {
  describe("given no privacy variable is set", () => {
    /** @scenario "The enforcement switch is read the way the application reads it" */
    it("leaves redaction on and carries the switch as the deployment wrote it", () => {
      expect(read({}).enforcement).toBeUndefined();
      expect(read({ LANGWATCH_DATA_PRIVACY_ENFORCEMENT: "off" }).enforcement).toBe("off");
    });
  });

  describe("given the PII redaction model settings", () => {
    /** @scenario "A deployment that names no model behaves exactly as today" */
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
