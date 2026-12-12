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

const HTTP_URL = "https://shop.test/chat";

async function setup() {
  const fixture = createAgentAppFixture();
  await fixture.repositories.agents.create({
    id: "agent_http",
    projectId: "project_1",
    name: "Shop agent",
    type: "http",
    config: { url: HTTP_URL, runParameters: [WORLD] },
  });

  return fixture;
}

describe("given an HTTP agent declaring world", () => {
  describe("when a run reads the reference state of its target", () => {
    /** @scenario "A run reads what its target agent declares" */
    it("carries the declarations beside the agent's name", async () => {
      const { app } = await setup();

      const [state] = await app.getReferenceStates({
        ids: ["agent_http"],
        projectId: "project_1",
      });

      expect(state).toMatchObject({ id: "agent_http", name: "Shop agent" });
      expect(state?.parameters).toEqual([WORLD]);
      expect(state).not.toHaveProperty("config");
    });
  });

  describe("when an edit leaves the run parameters out", () => {
    /** @scenario "An edit that leaves the declared parameters out keeps them" */
    it("keeps them on the saved config", async () => {
      const { app } = await setup();

      const updated = await app.update({
        id: "agent_http",
        projectId: "project_1",
        config: { url: HTTP_URL, outputPath: "reply" },
      });

      expect(updated.config).toMatchObject({ outputPath: "reply", runParameters: [WORLD] });
    });
  });

  describe("when an edit sends an empty list", () => {
    /** @scenario "An edit with an empty list clears the declared parameters" */
    it("clears them", async () => {
      const { app } = await setup();

      await app.update({
        id: "agent_http",
        projectId: "project_1",
        config: { url: HTTP_URL, runParameters: [] },
      });

      const [state] = await app.getReferenceStates({
        ids: ["agent_http"],
        projectId: "project_1",
      });
      expect(state?.parameters).toEqual([]);
    });
  });
});
