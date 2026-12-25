/**
 * The tools a session offers by who it runs as: a person signed in with OAuth is capped at one
 * project, so no tool that acts on the whole organization is offered to them.
 * @see modules/hosted-mcp/specs/hosted-mcp.feature
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";

import { createMcpServer, type McpCaller, TOOLS_REFUSED_TO } from "../create-mcp-server.ts";

async function offeredTo(caller: McpCaller): Promise<string[]> {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await createMcpServer({ caller }).connect(serverTransport);
  const client = new Client({ name: "tool-list-test", version: "0.0.0" });
  await client.connect(clientTransport);
  const { tools } = await client.listTools();
  await client.close();
  return tools.map(({ name }) => name);
}

describe("the tools a session offers", () => {
  describe("given a person who signed in", () => {
    /** @scenario "A person's MCP session is not offered tools that act on the whole organization" */
    it("offers no organization-wide tool, and still the models list and the project's tools", async () => {
      const offered = await offeredTo("person");

      for (const name of [
        "platform_get_credits",
        "platform_list_projects",
        "platform_get_project",
        "platform_create_project",
        "platform_update_project",
        "platform_archive_project",
        "platform_list_api_keys",
        "platform_create_api_key",
        "platform_revoke_api_key",
      ]) {
        expect(offered).not.toContain(name);
      }
      expect(offered).toContain("platform_list_models");
      expect(offered).toContain("search_traces");
      expect(offered).toContain("platform_list_prompts");
    });
  });

  describe("given a project's own key on the hosted server", () => {
    /** @scenario "A hosted session opened with a project key is not offered tools that need another credential" */
    it("offers no organization key tool, no models list and no personal insight, and still the credits", async () => {
      const offered = await offeredTo("projectKey");

      for (const name of [
        "platform_list_projects",
        "platform_create_api_key",
        "platform_list_models",
        "platform_list_insights",
        "platform_get_insight",
      ]) {
        expect(offered).not.toContain(name);
      }
      expect(offered).toContain("platform_get_credits");
      expect(offered).toContain("platform_get_insight_reactions");
      expect(offered).toContain("platform_list_secrets");
    });
  });

  describe("given an API key on a local server", () => {
    it("offers every tool, the organization's included", async () => {
      const offered = await offeredTo("apiKey");

      for (const caller of ["person", "projectKey"] as const) {
        for (const name of TOOLS_REFUSED_TO[caller]) expect(offered).toContain(name);
        expect(offered.length - (await offeredTo(caller)).length).toBe(
          TOOLS_REFUSED_TO[caller].size,
        );
      }
    });
  });
});
