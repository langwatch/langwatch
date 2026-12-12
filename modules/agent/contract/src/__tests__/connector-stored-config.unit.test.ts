/**
 * Connector configs stored before scenario fixtures were dropped: a fixtures dataset reads and
 * saves back.
 * @vitest-environment node
 * @see modules/agent/specs/scenario-connector-agent.feature
 */
import { describe, expect, it } from "vitest";

import { parseAgentConfig } from "../index.ts";

const call = { language: "python", code: "def execute(input):\n    return {'reply': 'hi'}\n" };

describe("a connector config stored before fixtures were dropped", () => {
  describe("given a config stored with a fixtures dataset", () => {
    /** @scenario "A stored connector config with a fixtures dataset still parses and keeps it" */
    it("keeps the fixturesDatasetId", () => {
      const stored = { call, secretNames: [], fixturesDatasetId: "dataset_1" };

      expect(parseAgentConfig("connector", stored)).toEqual(stored);
    });
  });
});
