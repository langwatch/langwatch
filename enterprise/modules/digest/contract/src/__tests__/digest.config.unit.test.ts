// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import { ConfigParseError, parseProcessConfig } from "@langwatch/config";
import { opsConfig } from "@langwatch/ops-contract";
import { describe, expect, it } from "vitest";

import { digestConfig } from "../digest.config.ts";

describe("digest server configuration", () => {
  describe("given the deployment's ops operator key", () => {
    /** @scenario "The agent endpoint answers only the deployment's ops operator key" */
    it("reads ops's own LANGWATCH_OPS_API_KEY leaf, so the boot admits both claims", () => {
      const parsed = parseProcessConfig({
        owners: [
          { name: "ops", config: opsConfig },
          { name: "digest", config: digestConfig },
        ],
        environment: { LANGWATCH_OPS_API_KEY: "ops-operator-key" },
      });

      expect(parsed.digest.opsApiKey).toBe("ops-operator-key");
      expect(parsed.ops.apiKey).toBe("ops-operator-key");
    });
  });

  describe("given the owner-tests recipient", () => {
    const parse = (environment: Record<string, string>) =>
      parseProcessConfig({
        owners: [
          { name: "ops", config: opsConfig },
          { name: "digest", config: digestConfig },
        ],
        environment,
      });

    it("accepts a valid address, trimmed", () => {
      expect(parse({ DIGEST_OWNER_EMAIL: " owner@example.com " }).digest.ownerEmail).toBe(
        "owner@example.com",
      );
    });

    it("refuses a malformed address at boot, not as a 500 at send time", () => {
      expect(() => parse({ DIGEST_OWNER_EMAIL: "owner@" })).toThrow(ConfigParseError);
    });

    it("leaves it unset when absent or blank", () => {
      expect(parse({}).digest.ownerEmail).toBeUndefined();
      expect(parse({ DIGEST_OWNER_EMAIL: "" }).digest.ownerEmail).toBeUndefined();
    });
  });
});
