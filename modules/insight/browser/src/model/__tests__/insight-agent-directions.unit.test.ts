/**
 * The directions a person pastes into their own agent: the REST calls, the MCP tools and the key.
 * @see modules/insight/specs/insight-feed-card-actions.feature
 */

import { describe, expect, it } from "vitest";

import { insightAgentDirections } from "../insight-agent-directions.ts";

const ENDPOINT = "https://langwatch.example.com";
const PROJECT_ID = "project-7";

describe("given the page's For your agent entry", () => {
  describe("when its directions are written", () => {
    it("names both REST reads on this deployment, the key and project headers and both MCP tools", () => {
      const directions = insightAgentDirections({ endpoint: ENDPOINT, projectId: PROJECT_ID });

      expect(directions).toContain(`GET ${ENDPOINT}/api/insights lists them`);
      expect(directions).toContain(`GET ${ENDPOINT}/api/insights/{insightId} reads one`);
      expect(directions).toContain("X-Auth-Token header");
      expect(directions).toContain('"project-7" in the X-Project-Id header');
      expect(directions).toContain("platform_list_insights");
      expect(directions).toContain("platform_get_insight");
      expect(directions).toContain("Use an API key I created for myself");
    });
  });
});

describe("given one card's Copy directions for your agent", () => {
  describe("when its directions are written", () => {
    it("names that insight's REST read with the key and project headers and its MCP call, and not the list", () => {
      const directions = insightAgentDirections({
        endpoint: ENDPOINT,
        projectId: PROJECT_ID,
        insightId: "insight-7",
      });

      expect(directions).toContain(`GET ${ENDPOINT}/api/insights/insight-7,`);
      expect(directions).toContain('platform_get_insight with insightId "insight-7"');
      expect(directions).toContain("X-Auth-Token header");
      expect(directions).toContain('"project-7" in the X-Project-Id header');
      expect(directions).not.toContain("platform_list_insights");
    });
  });
});

describe("given a team card's Copy directions for your agent", () => {
  describe("when its directions are written", () => {
    it("says the insight is the project team's, and that reading it still needs the person's own key", () => {
      const directions = insightAgentDirections({
        endpoint: ENDPOINT,
        projectId: PROJECT_ID,
        insightId: "insight-7",
        audience: "team",
      });

      expect(directions).toContain("Read my project team's LangWatch insight insight-7.");
      expect(directions).toContain(
        "This insight belongs to the project's team, not to one person.",
      );
      expect(directions).toContain("Reading it still needs an API key I created for myself");
      expect(directions).toContain(`GET ${ENDPOINT}/api/insights/insight-7,`);
      expect(directions).not.toContain("insights belong to one person");
    });
  });
});
