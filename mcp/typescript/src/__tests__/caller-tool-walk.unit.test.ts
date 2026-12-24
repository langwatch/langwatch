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
const ENDPOINT = "https://app.langwatch.ai";
const PROJECT_ID = "project_walk";

/** Inputs the smallest schema value does not satisfy: each tool's own check asks for more. */
const VALID_INPUTS: Record<string, Record<string, unknown>> = {
  add_dashboard_widget: { queries: { total: "SELECT count() FROM traces" } },
  update_dashboard_widget: { name: "Walked" },
  rename_dashboard: { name: "Walked" },
  platform_create_project: { newTeamName: "Walked" },
  report_issue: { user_approved: true, summary: "Walked by the tool walk test" },
};

type JsonSchema = {
  type?: string | string[];
  const?: unknown;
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
  if (schema.const !== undefined) return schema.const;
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

type Walked = { requests: string[]; text: string; failure?: string };

/** Calls one tool; a thrown call, a timeout or a refused input is a failure, never an answer. */
async function callOnce(
  client: Client,
  tool: { name: string; inputSchema: unknown },
): Promise<Walked> {
  requests.length = 0;
  const args = {
    ...(sample(tool.inputSchema as JsonSchema) as Record<string, unknown>),
    ...VALID_INPUTS[tool.name],
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<Walked>((resolve) => {
    timer = setTimeout(
      () => resolve({ requests: [], text: "", failure: "timed out" }),
      CALL_TIMEOUT_MS,
    );
  });
  const called = client.callTool({ name: tool.name, arguments: args as never }).then(
    (result): Walked => {
      const text = JSON.stringify(result.content);
      const refused = /Input validation error/.test(text);
      return { requests: [...requests], text, ...(refused ? { failure: "input refused" } : {}) };
    },
    (error: unknown): Walked => ({
      requests: [...requests],
      text: "",
      failure: `threw: ${String(error)}`,
    }),
  );
  const walked = await Promise.race([called, timedOut]);
  clearTimeout(timer);
  return walked;
}

/** Calls every tool the session lists (or only the named ones) and keeps what each did. */
async function walk(caller: McpCaller, only?: ReadonlySet<string>) {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await createMcpServer({ caller }).connect(serverTransport);
  const client = new Client({ name: "tool-walk-test", version: "0.0.0" });
  await client.connect(clientTransport);
  const { tools } = await client.listTools();
  const walked = new Map<string, Walked>();
  for (const tool of tools) {
    if (!only || only.has(tool.name)) walked.set(tool.name, await callOnce(client, tool));
  }
  await client.close();
  return walked;
}

/** Every walked tool ran to an answer, and reached the API unless it is named as asking nothing. */
function expectEveryToolRan(walked: Map<string, Walked>) {
  for (const [name, tool] of walked) {
    expect({ name, failure: tool.failure }).toEqual({ name, failure: undefined });
    expect({ name, reachedApi: tool.requests.length > 0 }).toEqual({ name, reachedApi: true });
  }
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
    initConfig({ apiKey: API_KEY, endpoint: ENDPOINT, projectId: PROJECT_ID });
    const organizationTier = new Set(
      [...(await walk("apiKey", ORGANIZATION_TOOLS)).values()].flatMap((tool) => tool.requests),
    );
    expect(organizationTier.size).toBeGreaterThan(0);

    initConfig({ apiKey: PERSON_TOKEN, endpoint: ENDPOINT, projectId: PROJECT_ID });
    const person = await walk("person");
    expect(person.size).toBeGreaterThan(90);
    expectEveryToolRan(person);
    for (const [name, tool] of person) {
      expect({ name, reached: tool.requests.filter((r) => organizationTier.has(r)) }).toEqual({
        name,
        reached: [],
      });
    }
  }, 120_000);

  /** @scenario "No MCP session is offered a tool that always fails for it" */
  it("never answers a key's call with a need for a signed-in person", async () => {
    initConfig({ apiKey: API_KEY, endpoint: ENDPOINT, projectId: PROJECT_ID });
    const key = await walk("apiKey");
    expect(key.size).toBeGreaterThan(90);
    expectEveryToolRan(key);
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
