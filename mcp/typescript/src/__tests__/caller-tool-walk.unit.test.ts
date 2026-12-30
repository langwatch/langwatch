/**
 * Walks every tool each kind of session is offered and calls it, so no session lists a tool that
 * always fails for it: no tool reaches a route the published access policy refuses its caller,
 * and every tool left out reaches one. @see modules/hosted-mcp/specs/hosted-mcp.feature
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { initConfig, runWithConfig } from "../config.ts";
import { createMcpServer, type McpCaller, TOOLS_REFUSED_TO } from "../create-mcp-server.ts";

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

type Operation = {
  "x-access-policy"?: { credential?: string[] };
  responses?: Record<string, { description?: string }>;
};

/** Routes the API refuses a caller by its kind, from the published access policies. */
function refusedRoutes(): Record<McpCaller, RegExp[]> {
  const spec = JSON.parse(
    readFileSync(
      resolve(__dirname, "../../../../docs/api-reference/openapiLangWatch.json"),
      "utf8",
    ),
  ) as { paths: Record<string, Record<string, Operation>> };
  const routes = Object.entries(spec.paths).flatMap(([path, operations]) =>
    Object.entries(operations).map(([method, operation]) => ({
      route: new RegExp(`^${method.toUpperCase()} ${path.replace(/\{[^}]+\}/g, "[^/]+")}$`),
      credential: operation["x-access-policy"]?.credential ?? [],
      refusals: Object.values(operation.responses ?? {}).map((r) => r.description ?? ""),
    })),
  );
  const organizationKeyOnly = routes
    .filter((r) => r.credential.length === 1 && r.credential[0] === "organization_api_key")
    .map((r) => r.route);
  const needsPerson = routes
    .filter((r) => r.refusals.some((text) => /belongs to no person/.test(text)))
    .map((r) => r.route);
  const credits = routes.filter((r) => r.route.test("GET /api/v1/credits")).map((r) => r.route);
  expect({ organizationKeyOnly, needsPerson, credits }).toMatchObject({
    organizationKeyOnly: expect.arrayContaining([expect.any(RegExp)]),
    needsPerson: expect.arrayContaining([expect.any(RegExp)]),
    credits: [expect.any(RegExp)],
  });
  return {
    apiKey: [],
    // The gateway's own /v1/models, outside this document, takes only an API key.
    projectKey: [...organizationKeyOnly, ...needsPerson, /^GET \/v1\/models$/],
    // A person is capped at the project, so never offered the organization's credits (ADR-280).
    person: [...organizationKeyOnly, ...credits],
  };
}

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

type Walked = { requests: string[]; text: string; isError?: boolean; failure?: string };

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
      return {
        requests: [...requests],
        text,
        isError: result.isError === true,
        ...(refused ? { failure: "input refused" } : {}),
      };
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
  const refused = refusedRoutes();
  const credentials: Record<McpCaller, string> = {
    apiKey: API_KEY,
    projectKey: API_KEY,
    person: PERSON_TOKEN,
  };
  const reachedRefused = (caller: McpCaller, tool: Walked) =>
    tool.requests.filter((request) => refused[caller].some((route) => route.test(request)));

  beforeEach(() => {
    vi.stubGlobal("fetch", mockFetch);
    mockFetch.mockClear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  for (const caller of ["person", "projectKey", "apiKey"] as const) {
    describe(`given a session that runs as ${caller}`, () => {
      /** @scenario "No MCP session is offered a tool that always fails for it" */
      it("runs every listed tool without reaching a route refused to its caller", async () => {
        initConfig({ apiKey: credentials[caller], endpoint: ENDPOINT, projectId: PROJECT_ID });
        const walked = await walk(caller);
        expect(walked.size).toBeGreaterThan(90);
        expectEveryToolRan(walked);
        for (const [name, tool] of walked) {
          expect({ name, reached: reachedRefused(caller, tool) }).toEqual({ name, reached: [] });
          expect({
            name,
            needsPerson: /AUTH_REQUIRED|OAuth-authenticated|signed-in person/.test(tool.text),
          }).toEqual({ name, needsPerson: false });
        }
      }, 120_000);

      /** @scenario "No MCP session is offered a tool that always fails for it" */
      it("leaves out only tools that reach a route refused to its caller", async () => {
        initConfig({ apiKey: API_KEY, endpoint: ENDPOINT, projectId: PROJECT_ID });
        const leftOut = await walk("apiKey", TOOLS_REFUSED_TO[caller]);
        expect(leftOut.size).toBe(TOOLS_REFUSED_TO[caller].size);
        for (const [name, tool] of leftOut) {
          expect({ name, refused: reachedRefused(caller, tool).length > 0 }).toEqual({
            name,
            refused: true,
          });
        }
      }, 60_000);
    });
  }
});

/** Both read the public docs site with no key, so the key has nothing to be refused there. */
const TOOLS_CALLING_NO_API = ["fetch_langwatch_docs", "fetch_scenario_docs"];

describe("given a hosted session opened with an API key the API refuses", () => {
  const REFUSAL = "This API key lacks the permission this call needs.";
  const sent: { path: string; key: string | null; project: string | null }[] = [];

  beforeEach(() => {
    sent.length = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: URL | Request | string, init?: RequestInit) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        // Only the API's calls count: the docs tools read public pages with no key.
        if (url.origin !== ENDPOINT) return new Response("", { status: 404 });
        requests.push(`${init?.method ?? "GET"} ${url.pathname}`);
        const headers = new Headers(init?.headers);
        const bearer = headers.get("authorization")?.replace(/^Bearer /, "") ?? null;
        sent.push({
          path: url.pathname,
          key: headers.get("x-auth-token") ?? bearer,
          project: headers.get("x-project-id"),
        });
        return new Response(
          JSON.stringify({
            type: "permission_denied",
            code: "api_key_permission_denied",
            message: REFUSAL,
          }),
          { status: 403, headers: { "content-type": "application/json" } },
        );
      }),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  /**
   * @scenario "Every tool of an API key session relays the API's refusal of a permission the key lacks"
   * @scenario "An API key session is offered every tool and each runs as the key in its project"
   */
  it("sends each tool's calls as the key in the session's project and relays the refusal", async () => {
    initConfig({ apiKey: API_KEY, endpoint: ENDPOINT, projectId: PROJECT_ID });
    const hosted = { apiKey: API_KEY, endpoint: ENDPOINT, projectId: PROJECT_ID, hosted: true };
    const walked = await runWithConfig(hosted, () => walk("apiKey"));
    expect(walked.size).toBeGreaterThan(90);
    const callingNoApi = [...walked].filter(([, tool]) => tool.requests.length === 0);
    // Each tool that reaches no LangWatch API, so no permission of the key is asked by it.
    expect(callingNoApi.map(([name]) => name).toSorted()).toEqual(TOOLS_CALLING_NO_API);
    for (const [name, tool] of walked) {
      if (tool.requests.length === 0) continue;
      expect({ name, failure: tool.failure }).toEqual({ name, failure: undefined });
      // The API's words, the tool's own refusal naming the permission (as platform_get_credits),
      // or an error result: never an answer that reads as if the call ran.
      const refused =
        tool.text.includes(REFUSAL) || /permission/i.test(tool.text) || tool.isError === true;
      expect({ name, refused }).toEqual({ name, refused: true });
    }
    expect(sent.length).toBeGreaterThan(90);
    // Every call is the session's key; every project-scoped call names the session's project.
    expect(new Set(sent.map((request) => request.key))).toEqual(new Set([API_KEY]));
    const unscoped = sent.filter((request) => request.project !== PROJECT_ID);
    expect(new Set(unscoped.map((request) => `${request.path} ${request.project}`))).toEqual(
      new Set(["/api/v1/bug-reports null"]),
    );
  }, 120_000);
});
