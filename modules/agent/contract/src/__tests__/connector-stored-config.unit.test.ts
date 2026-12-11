/**
 * Connector configs stored before scenario fixtures were dropped: their keys read and save back.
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

  describe("given a config stored with fixture types, one of them not a valid schema", () => {
    /** @scenario "A stored connector config with fixture types still parses and keeps them unread" */
    it("keeps the fixtureTypes exactly as stored", () => {
      const stored = {
        call,
        secretNames: [],
        fixtureTypes: [
          { name: "users", list: true, schema: { type: "object", properties: {} } },
          { name: "broken", list: "yes", schema: { type: "nonsense" } },
        ],
      };

      expect(parseAgentConfig("connector", stored)).toEqual(stored);
    });
  });
});
