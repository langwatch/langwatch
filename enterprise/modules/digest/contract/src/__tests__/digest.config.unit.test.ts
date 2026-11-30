// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import { parseProcessConfig } from "@langwatch/config";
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
});
