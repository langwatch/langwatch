/**
 * Walks every tool each kind of session is offered and calls it, so no session lists a tool that
 * always fails for it: a person's tools never reach an organization-tier route, a key's never
 * answer that a signed-in person is needed. @see modules/hosted-mcp/specs/hosted-mcp.feature
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { initConfig } from "../config.ts";
import { createMcpServer, type McpCaller, ORGANIZATION_TOOLS } from "../create-mcp-server.ts";

const CALL_TIMEOUT_MS = 2_000;
const PERSON_TOKEN = "lw_at_walk";
const API_KEY = "sk-lw-walk";

type JsonSchema = {
  type?: string | string[];
  enum?: unknown[];
  properties?: Record<string, JsonSchema>;
  required?: string[];
  items?: JsonSchema;
  minItems?: number;
  minimum?: number;
  minLength?: number;
  anyOf?: JsonSchema[];
  oneOf?: JsonSchema[];
};

/** The smallest value the schema accepts, so each tool runs past its own input check. */
function sample(schema: JsonSchema): unknown {
  const variant = schema.anyOf?.[0] ?? schema.oneOf?.[0];
  if (variant) return sample(variant);
  if (schema.enum?.length) return schema.enum[0];
  const type = Array.isArray(schema.type) ? schema.type[0] : schema.type;
  if (type === "string") return "x".repeat(Math.max(schema.minLength ?? 1, 1));
  if (type === "number" || type === "integer") return schema.minimum ?? 1;
  if (type === "boolean") return false;
  if (type === "array") {
    return schema.minItems && schema.items
      ? Array.from({ length: schema.minItems }, () => sample(schema.items!))
      : [];
  }
  const shape: Record<string, unknown> = {};
  for (const name of schema.required ?? []) shape[name] = sample(schema.properties?.[name] ?? {});
  return shape;
}

const requests: string[] = [];
const mockFetch = vi.fn(async (input: URL | Request | string, init?: RequestInit) => {
  const href = input instanceof Request ? input.url : String(input);
  const url = new URL(href);
  requests.push(`${init?.method ?? "GET"} ${url.pathname}`);
  return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
});

/** Calls every tool the session lists; answers each tool's requests and its answer text. */
async function walk(caller: McpCaller, only?: ReadonlySet<string>) {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await createMcpServer({ caller }).connect(serverTransport);
  const client = new Client({ name: "tool-walk-test", version: "0.0.0" });
  await client.connect(clientTransport);
  const { tools } = await client.listTools();
  const walked = new Map<string, { requests: string[]; text: string }>();
  for (const tool of tools) {
    if (only && !only.has(tool.name)) continue;
    requests.length = 0;
    const answer = await Promise.race([
      client
        .callTool({ name: tool.name, arguments: sample(tool.inputSchema as JsonSchema) as never })
        .then((result) => JSON.stringify(result.content))
        .catch((error: unknown) => String(error)),
      new Promise<string>((resolve) => setTimeout(() => resolve("timed out"), CALL_TIMEOUT_MS)),
    ]);
    walked.set(tool.name, { requests: [...requests], text: answer });
  }
  await client.close();
  return walked;
}

describe("walking every tool a session is offered", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", mockFetch);
    mockFetch.mockClear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  /** @scenario "No MCP session is offered a tool that always fails for it" */
  it("never reaches an organization-tier route from a person's tool", async () => {
    initConfig({ apiKey: API_KEY, endpoint: "https://app.langwatch.ai" });
    const organizationTier = new Set(
      [...(await walk("apiKey", ORGANIZATION_TOOLS)).values()].flatMap((tool) => tool.requests),
    );
    expect(organizationTier.size).toBeGreaterThan(0);

    initConfig({ apiKey: PERSON_TOKEN, endpoint: "https://app.langwatch.ai" });
    const person = await walk("person");
    expect(person.size).toBeGreaterThan(90);
    for (const [name, tool] of person) {
      expect({ name, reached: tool.requests.filter((r) => organizationTier.has(r)) }).toEqual({
        name,
        reached: [],
      });
    }
  }, 120_000);

  /** @scenario "No MCP session is offered a tool that always fails for it" */
  it("never answers a key's call with a need for a signed-in person", async () => {
    initConfig({ apiKey: API_KEY, endpoint: "https://app.langwatch.ai" });
    const key = await walk("apiKey");
    expect(key.size).toBeGreaterThan(90);
    for (const [name, tool] of key) {
      expect({
        name,
        needsPerson: /AUTH_REQUIRED|OAuth-authenticated|signed-in person/.test(tool.text),
      }).toEqual({
        name,
        needsPerson: false,
      });
    }
  }, 120_000);
});
