/**
 * Run parameters an authored agent declares in its config, as the agent module serves them.
 * @see specs/scenarios/scenario-run-parameters.feature
 */
import { describe, expect, it } from "vitest";

import { createAgentAppFixture } from "../../app/__tests__/agent.fixture.ts";

const WORLD = {
  name: "world",
  defaultValue: "no-recent-traces",
  options: ["no-recent-traces", "busy-project"],
};

const CALL_BLOCK = {
  language: "python",
  code: "def execute(input):\n    return {'reply': 'hi'}\n",
} as const;

async function setup() {
  const fixture = createAgentAppFixture();
  await fixture.repositories.agents.create({
    id: "agent_connector",
    projectId: "project_1",
    name: "Shop connector",
    type: "connector",
    config: { call: CALL_BLOCK, secretNames: [], runParameters: [WORLD] },
  });

  return fixture;
}

describe("given a Scenario Connector declaring world", () => {
  describe("when a run reads the reference state of its target", () => {
    /** @scenario "A run reads what its target agent declares" */
    it("carries the declarations beside the agent's name", async () => {
      const { app } = await setup();

      const [state] = await app.getReferenceStates({
        ids: ["agent_connector"],
        projectId: "project_1",
      });

      expect(state).toMatchObject({ id: "agent_connector", name: "Shop connector" });
      expect(state?.parameters).toEqual([WORLD]);
      expect(state).not.toHaveProperty("config");
    });
  });

  describe("when an edit leaves the run parameters out", () => {
    /** @scenario "An edit that leaves the declared parameters out keeps them" */
    it("keeps them on the saved config", async () => {
      const { app } = await setup();

      const updated = await app.update({
        id: "agent_connector",
        projectId: "project_1",
        config: { call: CALL_BLOCK, secretNames: ["SHOP_KEY"] },
      });

      expect(updated.config).toMatchObject({ secretNames: ["SHOP_KEY"], runParameters: [WORLD] });
    });
  });

  describe("when an edit sends an empty list", () => {
    /** @scenario "An edit with an empty list clears the declared parameters" */
    it("clears them", async () => {
      const { app } = await setup();

      await app.update({
        id: "agent_connector",
        projectId: "project_1",
        config: { call: CALL_BLOCK, secretNames: [], runParameters: [] },
      });

      const [state] = await app.getReferenceStates({
        ids: ["agent_connector"],
        projectId: "project_1",
      });
      expect(state?.parameters).toEqual([]);
    });
  });
});
