/**
 * Connector configs stored before scenario fixtures were removed: they still load, and a save
 * writes them without the removed keys (ADR-230).
 * @vitest-environment node
 * @see modules/agent/specs/scenario-connector-agent.feature
 */
import { describe, expect, it } from "vitest";

import { agentConfigSchema, parseAgentConfig } from "../index.ts";

const call = { language: "python", code: "def execute(input):\n    return {'reply': 'hi'}\n" };
const current = { call, secretNames: [] };

describe("a connector config stored before fixtures were removed", () => {
  describe("given a config stored with a fixtures dataset", () => {
    const stored = { ...current, fixturesDatasetId: "dataset_1" };

    /** @scenario "A stored connector config with a fixtures dataset still loads, and a save drops it" */
    it("loads without the fixturesDatasetId", () => {
      expect(parseAgentConfig("connector", stored)).toEqual(current);
    });

    /** @scenario "A stored connector config with a fixtures dataset still loads, and a save drops it" */
    it("saves without the fixturesDatasetId", () => {
      const saved = agentConfigSchema.parse({ type: "connector", config: stored });

      expect(saved.config).toEqual(current);
    });
  });

  describe("given a config stored with fixture types, one of them not a valid schema", () => {
    const stored = {
      ...current,
      fixtureTypes: [
        { name: "users", list: true, schema: { type: "object", properties: {} } },
        { name: "broken", list: "yes", schema: { type: "nonsense" } },
      ],
    };

    /** @scenario "A stored connector config with fixture types still loads, and a save drops them" */
    it("loads without the fixtureTypes", () => {
      expect(parseAgentConfig("connector", stored)).toEqual(current);
    });

    /** @scenario "A stored connector config with fixture types still loads, and a save drops them" */
    it("saves without the fixtureTypes", () => {
      const saved = agentConfigSchema.parse({ type: "connector", config: stored });

      expect(saved.config).toEqual(current);
    });
  });
});
