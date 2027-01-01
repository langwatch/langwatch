/**
 * mcp/typescript/tools.json is the server's own tool list, the one the docs check
 * (`go run ./cmd/docscheck`) holds every tool name on a docs page against.
 * @see specs/ci/docs-commands-check.feature
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";

import { createMcpServer } from "../create-mcp-server.ts";

describe("the tool list the docs check reads", () => {
  /** @scenario "The tool list stays the MCP server's own" */
  it("is every tool a local server offers; run this test with -u after adding a tool", async () => {
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await createMcpServer({ caller: "apiKey" }).connect(serverTransport);
    const client = new Client({ name: "tool-list-file", version: "0.0.0" });
    await client.connect(clientTransport);
    const { tools } = await client.listTools();
    await client.close();
    const names = tools.map(({ name }) => name).toSorted();

    expect(names.length).toBeGreaterThan(100);
    await expect(
      `{\n  "tools": [\n${names.map((name) => `    ${JSON.stringify(name)}`).join(",\n")}\n  ]\n}\n`,
    ).toMatchFileSnapshot("../../tools.json");
  });
});
