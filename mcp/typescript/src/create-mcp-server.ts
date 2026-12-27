import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import packageJson from "../package.json" with { type: "json" };
import { requireApiKey } from "./config.ts";
import {
  DOCS_ENDPOINT_FETCH_LIMITS,
  type DocumentationKind,
  fetchDocumentation,
  SharedDocumentationFetcher,
} from "./documentation-fetch.ts";
import { createDatasetSchema, datasetColumnDefinitionSchema } from "./schemas/create-dataset.ts";
import {
  evaluatorTestFields,
  MONITOR_DAILY_CAP_DESCRIPTION,
  MONITOR_EVALUATOR_LABEL_DESCRIPTION,
  MONITOR_PAID_RUN_DESCRIPTION,
  MONITOR_PRECONDITIONS_DESCRIPTION,
  MONITOR_QUERY_DESCRIPTION,
  MONITOR_UPDATE_END_RULE_DESCRIPTION,
  MONITOR_UPDATE_SCHEDULE_DESCRIPTION,
  monitorEndRuleInputSchema,
  monitorLevelSchema,
  monitorPreviewFields,
  monitorPreconditionsInputSchema,
  monitorScheduleInputSchema,
  monitorTestFields,
} from "./schemas/monitors.ts";
import { runExperimentSchema } from "./schemas/run-experiment.ts";
import {
  runParametersSchema,
  runPlanScopeSchema,
  runPlanTargetSchema,
} from "./schemas/run-plan.ts";
import {
  evaluatorAttachmentsSchema,
  scenarioFieldValuesSchema,
  suiteFieldsSchema,
} from "./schemas/suite-fields.ts";
import {
  actionParamsSchema,
  alertTypeSchema,
  graphAlertSchema,
  notificationCadenceSchema,
  reportSchema,
  SLACK_DELIVERY_NOTE,
  templatesSchema,
  TRIGGER_FILTER_QUERY_DESCRIPTION,
  TRIGGER_MONITOR_ID_DESCRIPTION,
  TRIGGER_QUERY_DESCRIPTION,
  TRIGGER_FILTERS_DESCRIPTION,
  triggerActionSchema,
  validateActionParamsForAction,
  valueAlertSchema,
} from "./schemas/triggers.ts";
import {
  runQueryProjectsInput,
  widgetProjectsInput,
  widgetSourcesInput,
} from "./schemas/widget-sources.ts";
import { handleExperimentResults } from "./tools/get-experiment-results.ts";
import { handleExperimentListRuns } from "./tools/list-experiment-runs.ts";
import { handleExperimentList } from "./tools/list-experiments.ts";
import { handleRunExperiment, handleExperimentStatus } from "./tools/run-experiment.ts";
import { handleTestAgent } from "./tools/test-agent.ts";
import { handleUpdateTestSuite } from "./tools/update-test-suite.ts";

const PROMPT_INPUT_TYPES = [
  "str",
  "float",
  "bool",
  "image",
  "file",
  "list",
  "list[str]",
  "list[float]",
  "list[int]",
  "list[bool]",
  "dict",
  "chat_messages",
] as const;
const PROMPT_OUTPUT_TYPES = ["str", "float", "bool", "json_schema"] as const;

const modelSchema = z
  .string()
  .describe(
    'Model in "provider/model-name" format, e.g., "openai/gpt-6-luna", "anthropic/claude-sonnet-5-5"',
  );

/**
 * Who a server's tools run as: any API key on a local server, a project's own key on the hosted
 * server, or a person signed in there with OAuth, whose access token is capped at one project
 * (dev/docs/ARCHITECTURE.md, the hosted MCP sign-in ruling).
 */
export type McpCaller = "apiKey" | "projectKey" | "person";

/** Tools whose routes take only an organization API key. */
const ORGANIZATION_KEY_TOOLS = [
  "platform_list_projects",
  "platform_get_project",
  "platform_create_project",
  "platform_update_project",
  "platform_archive_project",
  "platform_list_api_keys",
  "platform_create_api_key",
  "platform_revoke_api_key",
] as const;

/**
 * The tools each caller is never offered, because every call of them fails for it: a project key
 * cannot call the gateway and stands for no person; a person is never offered the credits.
 */
export const TOOLS_REFUSED_TO: Readonly<Record<McpCaller, ReadonlySet<string>>> = {
  apiKey: new Set(),
  projectKey: new Set([
    ...ORGANIZATION_KEY_TOOLS,
    "platform_list_models",
    "platform_list_insights",
    "platform_get_insight",
  ]),
  person: new Set([...ORGANIZATION_KEY_TOOLS, "platform_get_credits"]),
};

/**
 * Creates a new McpServer instance with the LangWatch tools its caller can use.
 *
 * This is used both for stdio mode (single server) and HTTP mode (per-session servers).
 */
export function createMcpServer({ caller = "apiKey" }: { caller?: McpCaller } = {}): McpServer {
  const server = newLangWatchServer();

  const refused = TOOLS_REFUSED_TO[caller];
  registerTools(refused.size === 0 ? server : withoutTools(server, refused));

  return server;
}

/** The server as the registrars see it, with the named tools never registered. */
function withoutTools(server: McpServer, names: ReadonlySet<string>): McpServer {
  return new Proxy(server, {
    get(target, property) {
      if (property === "tool") {
        return (name: string, ...rest: unknown[]) =>
          names.has(name)
            ? undefined
            : (target.tool as (...args: unknown[]) => unknown).call(target, name, ...rest);
      }
      const value: unknown = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

let docsEndpointFetcher: SharedDocumentationFetcher | undefined;

/**
 * A server with only the documentation tools, for callers that present no credential: the
 * hosted docs endpoint. Nothing it registers reads the config, an API key or a project.
 */
export function createDocsMcpServer(): McpServer {
  const server = newLangWatchServer();

  // One fetcher for every docs server in the process, so its bound and cache hold across callers.
  const fetcher = (docsEndpointFetcher ??= new SharedDocumentationFetcher({
    limits: DOCS_ENDPOINT_FETCH_LIMITS,
  }));
  registerDocsTools(server, (input) => fetcher.fetch(input));

  return server;
}

/** Reads one documentation page; `signal` aborts when the client's request goes away. */
type DocumentationReader = (input: {
  kind: DocumentationKind;
  url: string | undefined;
  signal: AbortSignal;
}) => Promise<string>;

const fetchDocumentationDirectly: DocumentationReader = ({ kind, url, signal }) =>
  fetchDocumentation(kind, url, fetch, signal);

function newLangWatchServer(): McpServer {
  return new McpServer({
    name: "LangWatch",
    version: packageJson.version,
  });
}

/**
 * Wraps a tool handler with error logging. In HTTP mode (production),
 * tool errors are caught by the MCP SDK and returned to the client as
 * error responses — but without server-side logs we can't diagnose them.
 */
function withToolLogging<T extends unknown[], R>(
  toolName: string,
  fn: (...args: T) => Promise<R>,
): (...args: T) => Promise<R> {
  return async (...args: T) => {
    try {
      return await fn(...args);
    } catch (error) {
      console.error(
        `[MCP tool] ${toolName} failed:`,
        error instanceof Error ? error.message : error,
        error instanceof Error ? error.stack : "",
      );
      throw error;
    }
  };
}

function registerTools(server: McpServer): void {
  registerDocsTools(server, fetchDocumentationDirectly);
  registerReportIssueTool(server);
  registerObservabilityTools(server);
  registerPromptTools(server);
  registerScenarioTools(server);
  registerRunPlanTools(server);
  registerTestSuiteTools(server);
  registerSimulationRunTools(server);
  registerEvaluatorTools(server);
  registerModelProviderTools(server);
  registerAgentTools(server);
  registerAnalyticsReportTools(server);
  registerDashboardTools(server);
  registerWorkflowTools(server);
  registerAnnotationTools(server);
  registerInsightTools(server);
  registerTriggerTools(server);
  registerMonitorTools(server);
  registerSecretTools(server);
  registerExperimentTools(server);
  registerDatasetTools(server);
  registerProjectTools(server);
  registerApiKeyTools(server);
}

function registerDocsTools(server: McpServer, readDocumentation: DocumentationReader): void {
  server.tool(
    "fetch_langwatch_docs",
    "Fetches the LangWatch docs for understanding how to implement LangWatch in your codebase. Always use this tool when the user asks for help with LangWatch. Start with empty url to fetch the index and then follow the links to the relevant pages, always ending with `.md` extension",
    {
      url: z
        .string()
        .optional()
        .describe(
          "The full url of the specific doc page. If not provided, the docs index will be fetched.",
        ),
    },
    withToolLogging("fetch_langwatch_docs", async ({ url }, extra) => {
      const text = await readDocumentation({ kind: "langwatch", url, signal: extra.signal });
      return { content: [{ type: "text", text }] };
    }),
  );

  server.tool(
    "fetch_scenario_docs",
    "Fetches the Scenario docs for understanding how to implement Scenario agent tests in your codebase. Always use this tool when the user asks for help with testing their agents. Start with empty url to fetch the index and then follow the links to the relevant pages, always ending with `.md` extension",
    {
      url: z
        .string()
        .optional()
        .describe(
          "The full url of the specific doc page. If not provided, the docs index will be fetched.",
        ),
    },
    withToolLogging("fetch_scenario_docs", async ({ url }, extra) => {
      const text = await readDocumentation({ kind: "scenario", url, signal: extra.signal });
      return { content: [{ type: "text", text }] };
    }),
  );
}

/**
 * Works without an API key, but not without the config: the report goes to the configured
 * endpoint. That is why the docs-only server leaves it out.
 */
function registerReportIssueTool(server: McpServer): void {
  server.tool(
    "report_issue",
    "Report an issue to the LangWatch team: anything that did not work, confused you, or took trial and error while using LangWatch (docs, MCP tools, CLI, SDKs, the platform). Use it whenever you struggled, it is how rough edges get fixed for every agent. Ask the user for permission first, then call with user_approved=true. Works without an API key. Put VERBATIM error messages in the summary; optionally attach raw session content. Secrets, API keys, emails and phone numbers are redacted locally before anything is sent.",
    {
      user_approved: z
        .boolean()
        .describe(
          "Must be true, and only after the user explicitly agreed to send this report to LangWatch",
        ),
      title: z.string().max(300).describe("One-line description of the issue"),
      summary: z
        .string()
        .optional()
        .describe(
          "What you were trying to do, what went wrong (verbatim errors), and what you had to figure out the hard way",
        ),
      session_content: z
        .string()
        .optional()
        .describe(
          "Optional raw session transcript or log excerpt (JSONL or plain text); redacted locally before sending",
        ),
      contact_email: z.string().optional().describe("Optional contact email for follow-up"),
      agent: z
        .string()
        .optional()
        .describe("Which coding agent this is, e.g. claude-code, codex, cursor"),
    },
    withToolLogging("report_issue", async (params) => {
      const { handleReportIssue } = await import("./tools/report-issue.ts");
      return {
        content: [{ type: "text", text: await handleReportIssue(params) }],
      };
    }),
  );
}

// --- Observability Tools (require API key) ---
function registerObservabilityTools(server: McpServer): void {
  server.tool(
    "discover_schema",
    "Discover what LangWatch can be queried with: the trace filter fields and syntax, the analytics SQL views and columns, the analytics metrics, aggregation types, group-by options, scenario schema and evaluator types. Call this before using search_traces, run_query, get_analytics, scenario tools or evaluator tools, so you never guess a field, a column or a value.",
    {
      category: z
        .enum([
          "filters",
          "lwql",
          "metrics",
          "aggregations",
          "groups",
          "scenarios",
          "evaluators",
          "all",
        ])
        .describe(
          "Which schema category to discover. 'filters' is the trace filter language, 'lwql' the analytics SQL views; both are read from the platform and need the API key",
        ),
      evaluatorType: z
        .string()
        .optional()
        .describe(
          "When category is 'evaluators', provide a specific evaluator type (e.g. 'langevals/llm_boolean') to get its full schema details",
        ),
    },
    withToolLogging("discover_schema", async ({ category, evaluatorType }) => {
      if (category === "scenarios") {
        const { formatScenarioSchema } = await import("./tools/discover-scenario-schema.ts");
        return {
          content: [{ type: "text", text: formatScenarioSchema() }],
        };
      }
      if (category === "evaluators") {
        const { formatEvaluatorSchema } = await import("./tools/discover-evaluator-schema.ts");
        return {
          content: [{ type: "text", text: formatEvaluatorSchema(evaluatorType) }],
        };
      }
      const { formatSchema, needsQueryReference } = await import("./tools/discover-schema.ts");
      // The filter and analytics-SQL halves are the PLATFORM's registries, not
      // copies of them, so those categories need the credential. The static
      // ones still answer without it.
      if (needsQueryReference(category)) requireApiKey();
      let text = await formatSchema(category);
      if (category === "all") {
        const { formatScenarioSchema } = await import("./tools/discover-scenario-schema.ts");
        text += "\n\n" + formatScenarioSchema();
        const { formatEvaluatorSchema } = await import("./tools/discover-evaluator-schema.ts");
        text += "\n\n" + formatEvaluatorSchema();
      }
      return { content: [{ type: "text", text }] };
    }),
  );

  server.tool(
    "run_query",
    "Run one read-only analytics SQL statement (LangWatchQL) over this project's traces, spans, evaluations and metrics, and get the rows back as a table. This is the tool for a count, a rate, a sum, a percentile or any of them grouped or over time — questions search_traces would need many calls to answer. The statement runs exactly as written. Call discover_schema with category 'lwql' first for the views, columns and worked statements.",
    {
      sql: z
        .string()
        .describe(
          "The SELECT to run. Filter on the dataset's time column so the read is bounded, and never select a whole attribute map",
        ),
      parameters: z
        .record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()]))
        .optional()
        .describe(
          'Values for the parameters the statement declares, e.g. {"days": 7} for {days:UInt32}',
        ),
      projects: runQueryProjectsInput
        .optional()
        .describe(
          'The project ids to read, or the string "all" for every project the key can read (params.dashboard_context_projects lists them). A key that reaches several projects must name them or send "all"; a key that reads one project defaults to it',
        ),
      sources: z
        .array(z.string())
        .optional()
        .describe(
          "The trace sources {dashboard_context_sources:Array(String)} is bound to (default application). Only a statement that reads that parameter is kept to them; a SOURCES_IGNORED diagnostic says it did not",
        ),
    },
    withToolLogging("run_query", async (params) => {
      requireApiKey();
      const { handleRunQuery } = await import("./tools/run-query.ts");
      return {
        content: [{ type: "text", text: await handleRunQuery(params) }],
      };
    }),
  );

  server.tool(
    "search_traces",
    "Search LangWatch traces by content, with filters and a date range. Returns AI-readable trace digests by default. Use format: 'json' for full raw data. To fetch a trace you already have the ID for, use get_trace instead — free text does not match trace IDs.",
    {
      query: z
        .string()
        .optional()
        .describe(
          "Text search query. Matches captured input/output, the trace name and span names ONLY. It does not match trace IDs — to fetch a known trace ID use get_trace, or pass traceIds here for several at once.",
        ),
      traceIds: z
        .array(z.string().min(1))
        .min(1)
        .max(1000)
        .optional()
        .describe(
          "Exact trace IDs to fetch (1–1000). Use instead of query when you already know the IDs. When set and no startDate is given, the window defaults to the last 90 days rather than 24 hours.",
        ),
      filters: z
        .record(z.string(), z.array(z.string()))
        .optional()
        .describe(
          'Filter traces by the older per-field map. Format: {"field": ["value"]}. Use discover_schema for field names.',
        ),
      filter: z
        .string()
        .optional()
        .describe(
          'Filter traces with the Trace Explorer\'s own query language: "status:error AND model:gpt-*", "trace.attribute.langwatch.user_id:alice", "evaluatorVerdict:fail", a quoted phrase for free text. Reaches attribute keys, span events and evaluator verdicts that the `filters` map cannot. Combined with `filters` and `query` when you send more than one. Call discover_schema with category \'filters\' for every field and the syntax.',
        ),
      startDate: z
        .string()
        .min(1)
        .optional()
        .describe(
          'Start of the window: ISO date, or relative like "24h", "7d", "4w", "3m" — units are h (hours), d (days), w (weeks), m (30-day months). Defaults to 24h ago for a text search, or 90d when traceIds is set. Widen this when a search comes back empty.',
        ),
      endDate: z
        .string()
        .min(1)
        .optional()
        .describe("End of the window: ISO date or relative. Default: now"),
      pageSize: z.number().optional().describe("Results per page (default: 25, max: 1000)"),
      scrollId: z.string().optional().describe("Pagination token from previous search"),
      format: z
        .enum(["digest", "json"])
        .optional()
        .describe("Output format: 'digest' (default, AI-readable) or 'json' (full raw data)"),
    },
    withToolLogging("search_traces", async (params) => {
      requireApiKey();
      const { handleSearchTraces } = await import("./tools/search-traces.ts");
      return {
        content: [{ type: "text", text: await handleSearchTraces(params) }],
      };
    }),
  );

  server.tool(
    "get_trace",
    "Get full details of a single trace by ID. This is the right tool whenever you have a trace ID — search_traces does not match IDs. A full ID resolves at any age; a unique 8–31 character hex prefix resolves within the last 90 days. Returns AI-readable trace digest by default. Use format: 'json' for full raw data including all spans.",
    {
      traceId: z
        .string()
        .describe(
          "The trace ID to retrieve. A full ID resolves at any age; a unique 8–31 character hex prefix also resolves, git-style, within the last 90 days.",
        ),
      format: z
        .enum(["digest", "json"])
        .optional()
        .describe("Output format: 'digest' (default, AI-readable) or 'json' (full raw data)"),
    },
    withToolLogging("get_trace", async (params) => {
      requireApiKey();
      const { handleGetTrace } = await import("./tools/get-trace.ts");
      return {
        content: [{ type: "text", text: await handleGetTrace(params) }],
      };
    }),
  );

  server.tool(
    "get_analytics",
    'Query analytics timeseries from LangWatch. Metrics use "category.name" format (e.g., "performance.completion_time"). Use discover_schema to see available metrics.',
    {
      metric: z
        .string()
        .describe(
          'Metric in "category.name" format, e.g., "metadata.trace_id", "performance.total_cost"',
        ),
      aggregation: z
        .string()
        .optional()
        .describe(
          "Aggregation type: avg, sum, min, max, median, p90, p95, p99, cardinality, terms. Default: avg",
        ),
      startDate: z
        .string()
        .optional()
        .describe('Start date: ISO or relative ("7d", "30d"). Default: 7 days ago'),
      endDate: z.string().optional().describe("End date. Default: now"),
      timeZone: z.string().optional().describe("Timezone. Default: UTC"),
      groupBy: z
        .string()
        .optional()
        .describe("Group results by field. Use discover_schema for options."),
      filters: z.record(z.string(), z.array(z.string())).optional().describe("Filters to apply"),
    },
    withToolLogging("get_analytics", async (params) => {
      requireApiKey();
      const { handleGetAnalytics } = await import("./tools/get-analytics.ts");
      return {
        content: [{ type: "text", text: await handleGetAnalytics(params) }],
      };
    }),
  );
}

// --- Platform Prompt Tools (require API key) ---
// These tools manage prompts on the LangWatch platform via API.
// For code-based prompt management, see `fetch_langwatch_docs` for the CLI/SDK approach.
function registerPromptTools(server: McpServer): void {
  server.tool(
    "platform_create_prompt",
    `Create a new prompt on the LangWatch platform.

NOTE: Prompts can be managed two ways. Determine which approach the user needs:

1. Code-based (CLI/SDK): If the user wants to manage prompts in their codebase, use \`fetch_langwatch_docs\` to learn about the prompt management CLI/SDK. This lets them version-control prompts and pull them into code.

2. Platform-based (LangWatch UI): If the user wants to manage prompts directly on the LangWatch platform, use the \`platform_\` MCP tools (\`platform_create_prompt\`, \`platform_update_prompt\`, etc.).
`,
    {
      name: z.string().describe("Prompt display name"),
      handle: z
        .string()
        .optional()
        .describe("URL-friendly handle (auto-generated from name if omitted)"),
      messages: z
        .array(
          z.object({
            role: z.enum(["system", "user", "assistant"]).describe("Message role"),
            content: z.string().describe("Message content"),
          }),
        )
        .describe("Prompt messages"),
      model: modelSchema,
      tags: z
        .array(z.string())
        .optional()
        .describe(
          'Tags to assign to the initial version (e.g., ["production", "staging"]). ' +
            'Built-in tags: "latest" (auto-assigned), "production", "staging". Custom tags must be created first.',
        ),
    },
    withToolLogging("platform_create_prompt", async (params) => {
      requireApiKey();
      const { handleCreatePrompt } = await import("./tools/create-prompt.ts");
      return {
        content: [{ type: "text", text: await handleCreatePrompt(params) }],
      };
    }),
  );

  server.tool(
    "platform_list_prompts",
    "List all prompts configured on the LangWatch platform.",
    {},
    withToolLogging("platform_list_prompts", async () => {
      requireApiKey();
      const { handleListPrompts } = await import("./tools/list-prompts.ts");
      return {
        content: [{ type: "text", text: await handleListPrompts() }],
      };
    }),
  );

  server.tool(
    "platform_get_prompt",
    "Get a specific prompt from the LangWatch platform by ID or handle, including messages, model config, and version history. Use format: 'json' for the full raw API payload, or 'digest' (default) for a formatted summary.",
    {
      idOrHandle: z.string().describe("Prompt ID or handle"),
      version: z.number().optional().describe("Specific version number (default: latest)"),
      tag: z
        .string()
        .optional()
        .describe(
          'Fetch the version pointed to by this tag (e.g., "production", "staging"). ' +
            'Alternatively, use shorthand in idOrHandle: "pizza-prompt:production"',
        ),
      format: z
        .enum(["digest", "json"])
        .optional()
        .describe("Output format: 'digest' (default, AI-readable) or 'json' (full raw data)"),
    },
    withToolLogging("platform_get_prompt", async (params) => {
      if (params.version != null && params.tag) {
        return {
          content: [{ type: "text", text: "Error: Provide either 'version' or 'tag', not both." }],
          isError: true,
        };
      }
      requireApiKey();
      const { handleGetPrompt } = await import("./tools/get-prompt.ts");
      return {
        content: [{ type: "text", text: await handleGetPrompt(params) }],
      };
    }),
  );

  server.tool(
    "platform_update_prompt",
    "Update an existing prompt on the LangWatch platform. Every update creates a new version. " +
      "Only the fields you pass change; everything else (inputs, outputs, parameters, model, " +
      "temperature, max tokens, messages) is carried over from the current version.",
    {
      idOrHandle: z.string().describe("Prompt ID or handle to update"),
      messages: z
        .array(
          z.object({
            role: z.enum(["system", "user", "assistant"]),
            content: z.string(),
          }),
        )
        .optional()
        .describe("Updated messages"),
      model: modelSchema.optional(),
      temperature: z.number().optional().describe("Sampling temperature"),
      maxTokens: z.number().int().positive().optional().describe("Maximum output tokens"),
      inputs: z
        .array(
          z.object({
            identifier: z.string().min(1),
            type: z.enum(PROMPT_INPUT_TYPES),
          }),
        )
        .optional()
        .describe(
          "Prompt variables, replacing the current list, e.g. [{ identifier: 'question', type: 'str' }]",
        ),
      outputs: z
        .array(
          z.object({
            identifier: z.string().min(1),
            type: z.enum(PROMPT_OUTPUT_TYPES),
            json_schema: z
              .object({ type: z.string().min(1, "Type cannot be empty") })
              .passthrough()
              .optional(),
          }),
        )
        .optional()
        .describe(
          "Prompt outputs, replacing the current list. Use type 'json_schema' with a json_schema for structured output",
        ),
      parameters: z
        .record(z.string(), z.unknown())
        .optional()
        .describe("Runtime parameters (free-form JSON object), replacing the current ones"),
      commitMessage: z.string().describe("Commit message describing the change"),
      tags: z
        .array(z.string())
        .optional()
        .describe("Tags to assign to the new version created by this update."),
    },
    withToolLogging("platform_update_prompt", async (params) => {
      requireApiKey();
      const { handleUpdatePrompt } = await import("./tools/update-prompt.ts");
      return {
        content: [{ type: "text", text: await handleUpdatePrompt(params) }],
      };
    }),
  );

  server.tool(
    "platform_assign_prompt_tag",
    'Assign a tag (e.g. "production") to a specific version of a prompt. ' +
      'Use this to "deploy" a version by promoting it to the production tag.',
    {
      idOrHandle: z.string().describe("Prompt ID or handle"),
      tag: z.string().describe('Tag name (e.g., "production", "staging")'),
      versionId: z.string().describe("The version ID to assign the tag to"),
    },
    withToolLogging("platform_assign_prompt_tag", async (params) => {
      requireApiKey();
      const { handleAssignPromptTag } = await import("./tools/assign-prompt-tag.ts");
      return {
        content: [{ type: "text", text: await handleAssignPromptTag(params) }],
      };
    }),
  );

  server.tool(
    "platform_list_prompt_tags",
    "List all prompt tag definitions for the organization. " +
      "Shows built-in tags (latest, production, staging) and any custom tags.",
    {},
    withToolLogging("platform_list_prompt_tags", async () => {
      requireApiKey();
      const { handleListPromptTags } = await import("./tools/list-prompt-tags.ts");
      return {
        content: [{ type: "text", text: await handleListPromptTags() }],
      };
    }),
  );

  server.tool(
    "platform_create_prompt_tag",
    "Create a custom prompt tag definition for the organization. " +
      'Tag names must be non-numeric and not "latest".',
    {
      name: z.string().describe("Tag name to create"),
    },
    withToolLogging("platform_create_prompt_tag", async (params) => {
      requireApiKey();
      const { handleCreatePromptTag } = await import("./tools/create-prompt-tag.ts");
      return {
        content: [{ type: "text", text: await handleCreatePromptTag(params) }],
      };
    }),
  );

  server.tool(
    "platform_rename_prompt_tag",
    'Rename an existing prompt tag. The "latest" tag cannot be renamed.',
    {
      tag: z.string().describe("Current tag name to rename"),
      name: z.string().describe("New tag name"),
    },
    withToolLogging("platform_rename_prompt_tag", async (params) => {
      requireApiKey();
      const { handleRenamePromptTag } = await import("./tools/rename-prompt-tag.ts");
      return {
        content: [{ type: "text", text: await handleRenamePromptTag(params) }],
      };
    }),
  );

  server.tool(
    "platform_delete_prompt_tag",
    'Delete a prompt tag and all its assignments. The "latest" tag cannot be deleted.',
    {
      tag: z.string().describe("Tag name to delete"),
    },
    withToolLogging("platform_delete_prompt_tag", async (params) => {
      requireApiKey();
      const { handleDeletePromptTag } = await import("./tools/delete-prompt-tag.ts");
      return {
        content: [{ type: "text", text: await handleDeletePromptTag(params) }],
      };
    }),
  );
}

// --- Platform Scenario Tools (require API key) ---
// These tools manage scenarios on the LangWatch platform via API.
// For code-based scenario testing, see `fetch_scenario_docs` for the SDK approach.
function registerScenarioTools(server: McpServer): void {
  server.tool(
    "platform_create_scenario",
    `Create a new scenario on the LangWatch platform. Call discover_schema({ category: 'scenarios' }) first to learn how to write effective situations and criteria.

NOTE: Scenarios can be created two ways. Determine which approach the user needs:

1. Code-based (local testing): If the user has a codebase with an AI agent they want to test, use \`fetch_scenario_docs\` to learn about the Scenario Python/TypeScript SDK. This lets them run tests locally and iterate in code.

2. Platform-based (LangWatch UI): If the user wants to manage scenarios directly on the LangWatch platform, use the \`platform_\` MCP tools (\`platform_create_scenario\`, \`platform_update_scenario\`, etc.).
`,
    {
      name: z.string().describe("Scenario name"),
      situation: z
        .string()
        .describe("The context or setup describing what the user/agent is doing"),
      criteria: z
        .array(z.string())
        .optional()
        .describe("Pass/fail conditions the agent's response must satisfy"),
      labels: z
        .array(z.string())
        .optional()
        .describe("Tags for organizing and filtering scenarios"),
      testSuiteId: z
        .string()
        .nullish()
        .describe(
          "The test suite to file this scenario in. Pass a test suite ID, or null to unfile it.",
        ),
      fields: scenarioFieldValuesSchema.optional(),
    },
    withToolLogging("platform_create_scenario", async (params) => {
      requireApiKey();
      const { handleCreateScenario } = await import("./tools/create-scenario.ts");
      return {
        content: [{ type: "text", text: await handleCreateScenario(params) }],
      };
    }),
  );

  server.tool(
    "platform_list_scenarios",
    "List all scenarios on the LangWatch platform. Returns AI-readable digest by default.",
    {
      testSuiteId: z.string().optional().describe("Only the scenarios filed in this test suite"),
      format: z
        .enum(["digest", "json"])
        .optional()
        .describe("Output format: 'digest' (default, AI-readable) or 'json' (full raw data)"),
    },
    withToolLogging("platform_list_scenarios", async (params) => {
      requireApiKey();
      const { handleListScenarios } = await import("./tools/list-scenarios.ts");
      return {
        content: [{ type: "text", text: await handleListScenarios(params) }],
      };
    }),
  );

  server.tool(
    "platform_get_scenario",
    "Get full details of a scenario on the LangWatch platform by ID, including situation, criteria, and labels.",
    {
      scenarioId: z.string().describe("The scenario ID to retrieve"),
      format: z
        .enum(["digest", "json"])
        .optional()
        .describe("Output format: 'digest' (default, AI-readable) or 'json' (full raw data)"),
    },
    withToolLogging("platform_get_scenario", async (params) => {
      requireApiKey();
      const { handleGetScenario } = await import("./tools/get-scenario.ts");
      return {
        content: [{ type: "text", text: await handleGetScenario(params) }],
      };
    }),
  );

  server.tool(
    "platform_update_scenario",
    "Update an existing scenario on the LangWatch platform.",
    {
      scenarioId: z.string().describe("The scenario ID to update"),
      name: z.string().optional().describe("Updated scenario name"),
      situation: z.string().optional().describe("Updated situation"),
      criteria: z.array(z.string()).optional().describe("Updated criteria"),
      labels: z.array(z.string()).optional().describe("Updated labels"),
      testSuiteId: z
        .string()
        .nullish()
        .describe(
          "The test suite to file this scenario in. Pass a test suite ID, or null to unfile it.",
        ),
      fields: scenarioFieldValuesSchema.optional(),
    },
    withToolLogging("platform_update_scenario", async (params) => {
      requireApiKey();
      const { handleUpdateScenario } = await import("./tools/update-scenario.ts");
      return {
        content: [{ type: "text", text: await handleUpdateScenario(params) }],
      };
    }),
  );

  server.tool(
    "platform_archive_scenario",
    "Archive (soft-delete) a scenario on the LangWatch platform.",
    {
      scenarioId: z.string().describe("The scenario ID to archive"),
    },
    withToolLogging("platform_archive_scenario", async (params) => {
      requireApiKey();
      const { handleArchiveScenario } = await import("./tools/archive-scenario.ts");
      return {
        content: [{ type: "text", text: await handleArchiveScenario(params) }],
      };
    }),
  );
}

// --- Platform Run Plan Tools (require API key) ---
// A run plan is what you run, and its NAME identifies it: running a name
// that exists replaces that plan's configuration, running a new name
// creates the plan. A test suite groups scenarios; running one is
// sugar that creates or joins the plan "<suite name> <target name>".
function registerRunPlanTools(server: McpServer): void {
  server.tool(
    "platform_run_plan",
    "Run scenarios against targets. The plan name identifies the run plan: an existing name is re-run with the configuration you send here, a new name creates the plan. Configuration is the scope, the targets, the repeat count and the models; parameters, the note and the idempotency key belong to this run alone. Send more than one target to compare them in the same run, and give a target its own parameters to compare one agent on two models.",
    {
      name: z
        .string()
        .optional()
        .describe(
          "The run plan to run. An existing name is replaced with this configuration, a new name creates the plan. Omit to let the server name it after the suite and the target.",
        ),
      scope: runPlanScopeSchema.describe(
        "What the plan covers: every scenario in the project, the scenarios filed in given test suites, the scenarios carrying given labels, or the hand-picked list in scenarioIds.",
      ),
      scenarioIds: z
        .array(z.string())
        .optional()
        .describe("The scenarios to run. Read only when scope.mode is 'scenarios'."),
      targets: z
        .array(runPlanTargetSchema)
        .describe(
          "What to run the scenarios against. Every target runs every scenario, and the results show one column for each, so this is how one run compares two agents or one agent on two models.",
        ),
      repeatCount: z
        .number()
        .int()
        .min(1)
        .max(5)
        .optional()
        .describe("How many times to run each scenario against each target (1 to 5, default 1)"),
      simulatorModel: z
        .string()
        .optional()
        .describe("Model that plays the user. Omit for the project default."),
      judgeModel: z
        .string()
        .optional()
        .describe("Model that judges the criteria. Omit for the project default."),
      evaluators: evaluatorAttachmentsSchema
        .optional()
        .describe(
          "The plan's own evaluators, run beside the ones attached to the test suites its scenarios belong to. A plan evaluator reads the conversation and the trace, never a scenario field. Omit to keep what the plan already holds. See discover_schema({ category: 'scenarios' }) for the mapping paths.",
        ),
      parameters: runParametersSchema
        .optional()
        .describe(
          "Values for the parameters the scenarios declare, by name. They apply to every target; a target that names the same parameter overrides them for itself.",
        ),
      note: z
        .string()
        .max(200)
        .optional()
        .describe("One short line saying why this run was started (max 200 characters)"),
      idempotencyKey: z
        .string()
        .optional()
        .describe(
          "Send the same key to make a retry join the run it already started instead of starting a second one.",
        ),
    },
    withToolLogging("platform_run_plan", async (params) => {
      requireApiKey();
      const { handleRunPlan } = await import("./tools/run-plan.ts");
      return {
        content: [{ type: "text", text: await handleRunPlan(params) }],
      };
    }),
  );

  server.tool(
    "platform_list_run_plans",
    "List the run plans of the project. A run plan holds the configuration a run used, keyed by its name.",
    {
      includeArchived: z.boolean().optional().describe("Include archived plans (default false)"),
      format: z
        .enum(["digest", "json"])
        .optional()
        .describe("Output format: 'digest' (default) or 'json' (raw data)"),
    },
    withToolLogging("platform_list_run_plans", async (params) => {
      requireApiKey();
      const { handleListRunPlans } = await import("./tools/list-run-plans.ts");
      return {
        content: [{ type: "text", text: await handleListRunPlans(params) }],
      };
    }),
  );

  server.tool(
    "platform_get_run_plan",
    "Get the full configuration of a run plan: what it covers, its targets, its repeat count and its models.",
    {
      id: z.string().describe("The run plan ID"),
      format: z
        .enum(["digest", "json"])
        .optional()
        .describe("Output format: 'digest' (default) or 'json'"),
    },
    withToolLogging("platform_get_run_plan", async (params) => {
      requireApiKey();
      const { handleGetRunPlan } = await import("./tools/get-run-plan.ts");
      return {
        content: [{ type: "text", text: await handleGetRunPlan(params) }],
      };
    }),
  );

  server.tool(
    "platform_rerun_run_plan",
    "Run a plan again with the configuration it already holds. Only the parameters and the note belong to the new run.",
    {
      id: z.string().describe("The run plan ID to run again"),
      parameters: runParametersSchema
        .optional()
        .describe("Values for the parameters the scenarios declare, by name."),
      note: z
        .string()
        .max(200)
        .optional()
        .describe("One short line saying why this run was started (max 200 characters)"),
    },
    withToolLogging("platform_rerun_run_plan", async (params) => {
      requireApiKey();
      const { handleRerunRunPlan } = await import("./tools/rerun-run-plan.ts");
      return {
        content: [{ type: "text", text: await handleRerunRunPlan(params) }],
      };
    }),
  );

  server.tool(
    "platform_archive_run_plan",
    "Archive a run plan. Its past runs stay readable and the name is free for a new plan.",
    {
      id: z.string().describe("The run plan ID to archive"),
    },
    withToolLogging("platform_archive_run_plan", async (params) => {
      requireApiKey();
      const { handleArchiveRunPlan } = await import("./tools/archive-run-plan.ts");
      return {
        content: [{ type: "text", text: await handleArchiveRunPlan(params) }],
      };
    }),
  );
}

// --- Platform Test Suite Tools (require API key) ---
// A test suite groups scenarios: a name and the scenarios filed in it.
function registerTestSuiteTools(server: McpServer): void {
  server.tool(
    "platform_list_test_suites",
    "List the test suites of the project. A test suite groups scenarios.",
    {
      format: z
        .enum(["digest", "json"])
        .optional()
        .describe("Output format: 'digest' (default) or 'json' (raw data)"),
    },
    withToolLogging("platform_list_test_suites", async (params) => {
      requireApiKey();
      const { handleListTestSuites } = await import("./tools/list-test-suites.ts");
      return {
        content: [{ type: "text", text: await handleListTestSuites(params) }],
      };
    }),
  );

  server.tool(
    "platform_create_test_suite",
    "Create a test suite. A test suite groups scenarios: file a scenario in it by passing the suite ID as testSuiteId on platform_create_scenario or platform_update_scenario. A suite can declare typed fields every scenario carries a value for, and attach saved evaluators that run after every scenario run with mappings from their inputs to the conversation, the scenario's fields or the trace. Call discover_schema({ category: 'scenarios' }) first for the field rules and the mapping paths.",
    {
      name: z.string().describe("Test suite name"),
      fields: suiteFieldsSchema.optional(),
      evaluators: evaluatorAttachmentsSchema.optional(),
    },
    withToolLogging("platform_create_test_suite", async (params) => {
      requireApiKey();
      const { handleCreateTestSuite } = await import("./tools/create-test-suite.ts");
      return {
        content: [{ type: "text", text: await handleCreateTestSuite(params) }],
      };
    }),
  );

  server.tool(
    "platform_get_test_suite",
    "Get a test suite and the scenarios filed in it.",
    {
      id: z.string().describe("The test suite ID"),
      format: z
        .enum(["digest", "json"])
        .optional()
        .describe("Output format: 'digest' (default) or 'json'"),
    },
    withToolLogging("platform_get_test_suite", async (params) => {
      requireApiKey();
      const { handleGetTestSuite } = await import("./tools/get-test-suite.ts");
      return {
        content: [{ type: "text", text: await handleGetTestSuite(params) }],
      };
    }),
  );

  server.tool(
    "platform_update_test_suite",
    "Edit a test suite: any of its name, its fields and its evaluators. A field list or an evaluator list replaces the one the suite holds; a key left out keeps what the suite has. A field an attached evaluator still reads cannot be removed. Call discover_schema({ category: 'scenarios' }) first for the field rules and the mapping paths.",
    {
      id: z.string().describe("The test suite ID"),
      name: z.string().optional().describe("The new name. The slug is kept."),
      fields: suiteFieldsSchema
        .optional()
        .describe(
          "The full list of fields the suite declares. It replaces the list the suite holds.",
        ),
      evaluators: evaluatorAttachmentsSchema
        .optional()
        .describe(
          "The full list of evaluators attached to the suite. It replaces the list the suite holds.",
        ),
    },
    withToolLogging("platform_update_test_suite", async (params) => {
      requireApiKey();
      return {
        content: [{ type: "text", text: await handleUpdateTestSuite(params) }],
      };
    }),
  );

  server.tool(
    "platform_rename_test_suite",
    "Rename a test suite.",
    {
      id: z.string().describe("The test suite ID"),
      name: z.string().describe("The new name"),
    },
    withToolLogging("platform_rename_test_suite", async (params) => {
      requireApiKey();
      const { handleRenameTestSuite } = await import("./tools/rename-test-suite.ts");
      return {
        content: [{ type: "text", text: await handleRenameTestSuite(params) }],
      };
    }),
  );

  server.tool(
    "platform_archive_test_suite",
    "Archive a test suite. The scenarios filed in it are archived with it.",
    {
      id: z.string().describe("The test suite ID to archive"),
    },
    withToolLogging("platform_archive_test_suite", async (params) => {
      requireApiKey();
      const { handleArchiveTestSuite } = await import("./tools/archive-test-suite.ts");
      return {
        content: [{ type: "text", text: await handleArchiveTestSuite(params) }],
      };
    }),
  );

  server.tool(
    "platform_run_test_suite",
    "Run every scenario of a test suite against targets. This creates or joins the run plan named '<suite name> <target name>' unless you send a name of your own. Send more than one target to compare them in the same run, and give a target its own parameters to compare one agent on two models.",
    {
      id: z.string().describe("The test suite ID to run"),
      targets: z
        .array(runPlanTargetSchema)
        .describe(
          "What to run the scenarios against. Every target runs every scenario, and the results show one column for each.",
        ),
      name: z
        .string()
        .optional()
        .describe(
          "The run plan to run. Omit to let the server name it after the suite and the target.",
        ),
      repeatCount: z
        .number()
        .int()
        .min(1)
        .max(5)
        .optional()
        .describe("How many times to run each scenario against each target (1 to 5, default 1)"),
      simulatorModel: z
        .string()
        .optional()
        .describe("Model that plays the user. Omit for the project default."),
      judgeModel: z
        .string()
        .optional()
        .describe("Model that judges the criteria. Omit for the project default."),
      parameters: runParametersSchema
        .optional()
        .describe(
          "Values for the parameters the scenarios declare, by name. They apply to every target; a target that names the same parameter overrides them for itself.",
        ),
      note: z
        .string()
        .max(200)
        .optional()
        .describe("One short line saying why this run was started (max 200 characters)"),
    },
    withToolLogging("platform_run_test_suite", async (params) => {
      requireApiKey();
      const { handleRunTestSuite } = await import("./tools/run-test-suite.ts");
      return {
        content: [{ type: "text", text: await handleRunTestSuite(params) }],
      };
    }),
  );
}

// --- Platform Simulation Run Tools (require API key) ---
// These tools query simulation run results from the LangWatch platform.
function registerSimulationRunTools(server: McpServer): void {
  server.tool(
    "platform_list_simulation_runs",
    "List simulation run results. Filter by scenario set or batch run ID to see specific results.",
    {
      scenarioSetId: z.string().optional().describe("Filter by scenario set ID"),
      batchRunId: z.string().optional().describe("Filter by batch run ID"),
      limit: z.number().optional().describe("Max results to return (default: 20)"),
      format: z.enum(["digest", "json"]).optional().describe("Output format"),
    },
    withToolLogging("platform_list_simulation_runs", async (params) => {
      requireApiKey();
      const { handleListSimulationRuns } = await import("./tools/list-simulation-runs.ts");
      return {
        content: [{ type: "text", text: await handleListSimulationRuns(params) }],
      };
    }),
  );

  server.tool(
    "platform_get_simulation_run",
    "Get full details of a simulation run including conversation messages, results, costs, the verdict and the result of every evaluator attached to its test suite or run plan.",
    {
      scenarioRunId: z.string().describe("The simulation run ID"),
      format: z.enum(["digest", "json"]).optional().describe("Output format"),
    },
    withToolLogging("platform_get_simulation_run", async (params) => {
      requireApiKey();
      const { handleGetSimulationRun } = await import("./tools/get-simulation-run.ts");
      return {
        content: [{ type: "text", text: await handleGetSimulationRun(params) }],
      };
    }),
  );
}

// --- Platform Evaluator Tools (require API key) ---
// These tools manage evaluators on the LangWatch platform via API.
const evaluatorFailOnSchema = z.array(z.string()).min(1);
const EVALUATOR_FAIL_ON_DESCRIPTION =
  'The answers of an LLM judge that count as a fail: "true" or "false" for langevals/llm_boolean, category names for langevals/llm_category, which passes or fails only when this is set.';

const EVALUATOR_DECISION_ASKS_DESCRIPTION =
  "Up to 4 extra questions, and reasons for a fail, that a judge on a decision model answers in the same call. Refused for any other evaluator.";
const evaluatorOptionSchema = z.object({ name: z.string(), description: z.string() });
const evaluatorDecisionAsksSchema = z.object({
  questions: z
    .array(
      z.object({
        id: z.string().describe("Lowercase letters, digits and underscores, such as tone"),
        kind: z.enum(["boolean", "score", "category"]),
        instructions: z.string().describe("The question, such as: Is the reply polite?"),
        range: z
          .object({ min: z.number().int(), max: z.number().int() })
          .optional()
          .describe("For a score: 2 to 10 whole levels, such as 1 to 5"),
        options: z.array(evaluatorOptionSchema).optional().describe("For a category: its answers"),
      }),
    )
    .max(4)
    .optional(),
  reasons: z
    .object({
      options: z.array(evaluatorOptionSchema).min(1).max(12),
      askWhen: z.literal("fail").optional(),
    })
    .optional()
    .describe("The reasons to pick from when a run fails"),
});

function registerEvaluatorTools(server: McpServer): void {
  server.tool(
    "platform_create_evaluator",
    `Create an evaluator on the LangWatch platform: a built-in one (LLM-as-judge and others), a custom Python code evaluator, or one that wraps a workflow. For a built-in one, call discover_schema({ category: 'evaluators' }) first to see available evaluator types and their settings.`,
    {
      name: z.string().describe("Evaluator name"),
      type: z
        .enum(["evaluator", "code", "workflow"])
        .optional()
        .describe(
          'The kind of evaluator: "evaluator" (default, a built-in type), "code" (a custom Python evaluator) or "workflow" (wraps workflowId).',
        ),
      config: z
        .record(z.string(), z.unknown())
        .describe(
          'For a built-in evaluator: "evaluatorType" (e.g. "langevals/llm_boolean") and optional "settings" overrides, such as { "model": "openai/gpt-6-luna", "prompt": "Did the agent solve the request? {{conversation}}" }. A prompt reads the names the online evaluation\'s query selects as {{name}}. "langwatch/query" judges with no model, by a column of that query: settings { "resultType": "matched" or "score", "column": "is_long", "failOnMatch": true }. For type "code": "code" (a Python class Code with __call__) and "inputs" ([{ identifier, type }]). For type "workflow": {}.',
        ),
      workflowId: z.string().optional().describe('The workflow a "workflow" evaluator wraps.'),
      failOn: evaluatorFailOnSchema.optional().describe(EVALUATOR_FAIL_ON_DESCRIPTION),
      decisionAsks: evaluatorDecisionAsksSchema
        .optional()
        .describe(EVALUATOR_DECISION_ASKS_DESCRIPTION),
    },
    withToolLogging("platform_create_evaluator", async (params) => {
      requireApiKey();
      const { handleCreateEvaluator } = await import("./tools/create-evaluator.ts");
      return {
        content: [{ type: "text", text: await handleCreateEvaluator(params) }],
      };
    }),
  );

  server.tool(
    "platform_list_evaluators",
    "List all evaluators configured on the LangWatch platform.",
    {},
    withToolLogging("platform_list_evaluators", async () => {
      requireApiKey();
      const { handleListEvaluators } = await import("./tools/list-evaluators.ts");
      return {
        content: [{ type: "text", text: await handleListEvaluators() }],
      };
    }),
  );

  server.tool(
    "platform_get_evaluator",
    "Get full details of an evaluator on the LangWatch platform by ID or slug, including config, input fields, and output fields.",
    {
      idOrSlug: z.string().describe("The evaluator ID or slug to retrieve"),
      label: z
        .string()
        .optional()
        .describe("Read the version this label points at, such as production"),
      version: z.number().int().positive().optional().describe("Read this version"),
    },
    withToolLogging("platform_get_evaluator", async (params) => {
      requireApiKey();
      const { handleGetEvaluator } = await import("./tools/get-evaluator.ts");
      return {
        content: [{ type: "text", text: await handleGetEvaluator(params) }],
      };
    }),
  );

  server.tool(
    "platform_test_evaluator",
    `Run an evaluator, saved or not, on rows you send, and compare each answer with the one you expect. Stores no result. ${MONITOR_PAID_RUN_DESCRIPTION}`,
    evaluatorTestFields,
    withToolLogging("platform_test_evaluator", async (params, extra) => {
      requireApiKey();
      const { handleTestEvaluator } = await import("./tools/test-evaluator.ts");
      return {
        content: [{ type: "text", text: await handleTestEvaluator(params, extra.signal) }],
      };
    }),
  );

  server.tool(
    "platform_update_evaluator",
    "Update an existing evaluator on the LangWatch platform. The evaluatorType in config cannot be changed after creation.",
    {
      evaluatorId: z.string().describe("The evaluator ID to update"),
      name: z.string().optional().describe("Updated evaluator name"),
      config: z
        .record(z.string(), z.unknown())
        .optional()
        .describe("Updated config settings. Note: evaluatorType cannot be changed after creation."),
      failOn: evaluatorFailOnSchema
        .nullable()
        .optional()
        .describe(`${EVALUATOR_FAIL_ON_DESCRIPTION} null clears them.`),
      decisionAsks: evaluatorDecisionAsksSchema
        .nullable()
        .optional()
        .describe(`${EVALUATOR_DECISION_ASKS_DESCRIPTION} null clears them.`),
      commitMessage: z
        .string()
        .optional()
        .describe("What changed, kept on the version this update creates"),
    },
    withToolLogging("platform_update_evaluator", async (params) => {
      requireApiKey();
      const { handleUpdateEvaluator } = await import("./tools/update-evaluator.ts");
      return {
        content: [{ type: "text", text: await handleUpdateEvaluator(params) }],
      };
    }),
  );

  server.tool(
    "platform_list_evaluator_versions",
    "List an evaluator's versions, newest first, with what changed and the labels on each.",
    { evaluatorId: z.string().describe("The evaluator ID") },
    withToolLogging("platform_list_evaluator_versions", async (params) => {
      requireApiKey();
      const { handleListEvaluatorVersions } = await import("./tools/evaluator-versions.ts");
      return { content: [{ type: "text", text: await handleListEvaluatorVersions(params) }] };
    }),
  );

  server.tool(
    "platform_restore_evaluator_version",
    "Bring a whole older version of an evaluator back as its newest one: name, settings, failing answers, extra questions and workflow. Says when nothing changed. Labels stay where they are.",
    {
      evaluatorId: z.string().describe("The evaluator ID"),
      version: z.number().int().positive().describe("The version to save again"),
      commitMessage: z.string().optional().describe('Default: "Restored version <version>"'),
    },
    withToolLogging("platform_restore_evaluator_version", async (params) => {
      requireApiKey();
      const { handleRestoreEvaluatorVersion } = await import("./tools/evaluator-versions.ts");
      return handleRestoreEvaluatorVersion(params);
    }),
  );

  server.tool(
    "platform_set_evaluator_label",
    "Point a label, such as production, at one of an evaluator's versions. Online evaluations that follow the label run that version from now on.",
    {
      evaluatorId: z.string().describe("The evaluator ID"),
      label: z.string().describe("The label, such as production or staging"),
      version: z.number().int().positive().describe("The version it points at"),
    },
    withToolLogging("platform_set_evaluator_label", async (params) => {
      requireApiKey();
      const { handleSetEvaluatorLabel } = await import("./tools/evaluator-versions.ts");
      return { content: [{ type: "text", text: await handleSetEvaluatorLabel(params) }] };
    }),
  );

  server.tool(
    "platform_delete_evaluator",
    "Archive (soft-delete) an evaluator by ID or slug.",
    {
      idOrSlug: z.string().describe("The evaluator ID or slug to archive"),
    },
    withToolLogging("platform_delete_evaluator", async (params) => {
      requireApiKey();
      const { handleDeleteEvaluator } = await import("./tools/delete-evaluator.ts");
      return {
        content: [{ type: "text", text: await handleDeleteEvaluator(params) }],
      };
    }),
  );
}

// --- Platform Model Provider Tools (require API key) ---
// These tools manage model provider API keys on the LangWatch platform.
function registerModelProviderTools(server: McpServer): void {
  server.tool(
    "platform_set_model_provider",
    `Set or update a model provider on the LangWatch platform. Use this to configure API keys (e.g. OPENAI_API_KEY) needed to run evaluators. The API key is stored securely and never returned in responses. Omit customKeys to update other settings without changing existing keys.`,
    {
      provider: z
        .string()
        .describe('Provider name, e.g., "openai", "anthropic", "azure", "custom"'),
      enabled: z.boolean().describe("Whether the provider is enabled"),
      customKeys: z
        .record(z.string(), z.unknown())
        .optional()
        .describe(
          'API key configuration, e.g. { "OPENAI_API_KEY": "sk-..." }. Omit to keep existing keys.',
        ),
      defaultModel: z.string().optional().describe("Set as project default model"),
    },
    withToolLogging("platform_set_model_provider", async (params) => {
      requireApiKey();
      const { handleSetModelProvider } = await import("./tools/set-model-provider.ts");
      return {
        content: [{ type: "text", text: await handleSetModelProvider(params) }],
      };
    }),
  );

  server.tool(
    "platform_list_model_providers",
    "List all model providers configured on the LangWatch platform. API keys are masked in the response.",
    {},
    withToolLogging("platform_list_model_providers", async () => {
      requireApiKey();
      const { handleListModelProviders } = await import("./tools/list-model-providers.ts");
      return {
        content: [{ type: "text", text: await handleListModelProviders() }],
      };
    }),
  );

  server.tool(
    "platform_list_models",
    "List the models LangWatch hosts (langwatch/...) for this project: each model's id, what it does, which gateway routes answer it, and its price. Needs models:call in the project; an API key must be bound to one project. Calling a model goes through the LangWatch gateway with an API key, never with a sign-in. Set LANGWATCH_GATEWAY_URL on a self-hosted install.",
    {},
    withToolLogging("platform_list_models", async () => {
      requireApiKey();
      const { handleListLangWatchModels } = await import("./tools/list-langwatch-models.ts");
      return {
        content: [{ type: "text", text: await handleListLangWatchModels() }],
      };
    }),
  );

  server.tool(
    "platform_get_credits",
    "Read the organization's prepaid credits that pay for LangWatch models: the balance, who pays, auto top-up with its amount and threshold, and the monthly auto top-up limit. Needs the organization:view permission at the organization.",
    {},
    withToolLogging("platform_get_credits", async () => {
      requireApiKey();
      const { handleGetCredits } = await import("./tools/get-credits.ts");
      return {
        content: [{ type: "text", text: await handleGetCredits() }],
      };
    }),
  );
}

// --- Platform Agent Tools (require API key) ---
function registerAgentTools(server: McpServer): void {
  server.tool(
    "platform_list_agents",
    "List all agents in the LangWatch project with their names, types and IDs. A connected agent (one that registered itself from code with connectAgent or connect_agent) also shows its environment, whether it is online, how many instances are connected, and its owner.",
    {},
    withToolLogging("platform_list_agents", async () => {
      requireApiKey();
      const { handleListAgents } = await import("./tools/list-agents.ts");
      return {
        content: [{ type: "text", text: await handleListAgents() }],
      };
    }),
  );

  server.tool(
    "platform_get_agent",
    "Get detailed information about a specific agent by its ID, including its configuration. A connected agent also shows its environment, status, the run parameters it declared (with options and defaults) and the instances connected right now.",
    {
      id: z.string().describe("The agent ID"),
    },
    withToolLogging("platform_get_agent", async (params) => {
      requireApiKey();
      const { handleGetAgent } = await import("./tools/get-agent.ts");
      return {
        content: [{ type: "text", text: await handleGetAgent(params) }],
      };
    }),
  );

  server.tool(
    "platform_create_agent",
    "Create a new agent. Supported types: 'signature' (LLM prompt), 'code' (Python), 'workflow' (sub-workflow), 'http' (external API). A 'connected' agent is not created here: it registers itself from code, with connectAgent from langwatch/agent in TypeScript or langwatch.connect_agent in Python, and appears in the list once that process runs.",
    {
      name: z.string().describe("Agent name"),
      type: z.enum(["signature", "code", "workflow", "http"]).describe("Agent type"),
      config: z.string().optional().describe("Agent configuration as JSON string (will be parsed)"),
    },
    withToolLogging("platform_create_agent", async (params) => {
      requireApiKey();
      const { handleCreateAgent } = await import("./tools/create-agent.ts");
      const parsedConfig = params.config
        ? (JSON.parse(params.config) as Record<string, unknown>)
        : undefined;
      return {
        content: [
          { type: "text", text: await handleCreateAgent({ ...params, config: parsedConfig }) },
        ],
      };
    }),
  );

  server.tool(
    "platform_update_agent",
    "Update an existing agent's name, type, or configuration.",
    {
      id: z.string().describe("The agent ID"),
      name: z.string().optional().describe("New agent name"),
      type: z.string().optional().describe("New agent type: signature, code, workflow, or http"),
      config: z
        .string()
        .optional()
        .describe("Updated configuration as JSON string (will be parsed)"),
    },
    withToolLogging("platform_update_agent", async (params) => {
      requireApiKey();
      const { handleUpdateAgent } = await import("./tools/update-agent.ts");
      const parsedConfig = params.config
        ? (JSON.parse(params.config) as Record<string, unknown>)
        : undefined;
      return {
        content: [
          { type: "text", text: await handleUpdateAgent({ ...params, config: parsedConfig }) },
        ],
      };
    }),
  );

  server.tool(
    "platform_delete_agent",
    "Archive (soft-delete) an agent by its ID.",
    {
      id: z.string().describe("The agent ID to archive"),
    },
    withToolLogging("platform_delete_agent", async (params) => {
      requireApiKey();
      const { handleDeleteAgent } = await import("./tools/delete-agent.ts");
      return {
        content: [{ type: "text", text: await handleDeleteAgent(params) }],
      };
    }),
  );

  server.tool(
    "platform_run_agent",
    "Run one turn of an agent. A connected agent runs through the platform relay on a live instance: give `message` (one user turn) or `input` with a `messages` list, plus `parameters` and `threadId` to continue a conversation. HTTP agents call their configured URL directly; workflow-linked agents execute via the workflow engine.",
    {
      id: z.string().describe("The agent ID to run"),
      input: z
        .string()
        .optional()
        .describe(
          "Input data as a JSON object string. For a connected agent it is the relay body: messages (OpenAI style), and optionally threadId, session and params.",
        ),
      message: z
        .string()
        .optional()
        .describe("One user message to send to a connected agent, instead of input"),
      parameters: z
        .record(z.string(), z.union([z.string(), z.number(), z.boolean()]))
        .optional()
        .describe("Run parameter values for a connected agent, by name"),
      threadId: z.string().optional().describe("Continue a conversation on a connected agent"),
    },
    withToolLogging("platform_run_agent", async (params) => {
      requireApiKey();
      const { handleRunAgent } = await import("./tools/run-agent.ts");
      return {
        content: [{ type: "text", text: await handleRunAgent(params) }],
      };
    }),
  );

  server.tool(
    "platform_test_agent",
    'Test an agent with one scripted scenario run: the user sends "ping", the agent answers, and the run succeeds when the answer arrives. No model is used, and no scenario, run plan or test suite is added to the project. Answers at once with the scenario run id to follow with platform_get_simulation_run; the run itself is asynchronous.',
    {
      id: z.string().describe("The agent ID to test"),
    },
    withToolLogging("platform_test_agent", async (params) => {
      requireApiKey();
      return {
        content: [{ type: "text", text: await handleTestAgent(params) }],
      };
    }),
  );
}

// --- Platform Analytics Report Tools (require API key) ---
function registerAnalyticsReportTools(server: McpServer): void {
  server.tool(
    "platform_list_analytics_reports",
    "List the Analytics Reports in the LangWatch project (/api/v1/analytics/reports). Dashboards, which hold widgets, are listed by list_dashboards.",
    {},
    withToolLogging("platform_list_analytics_reports", async () => {
      requireApiKey();
      const { handleListAnalyticsReports } = await import("./tools/list-analytics-reports.ts");
      return {
        content: [{ type: "text", text: await handleListAnalyticsReports() }],
      };
    }),
  );

  server.tool(
    "platform_get_analytics_report",
    "Get an Analytics Report by its ID, including its graphs. A Dashboards dashboard's ID is not found here; read it with get_dashboard.",
    {
      reportId: z.string().describe("The Analytics Report ID"),
    },
    withToolLogging("platform_get_analytics_report", async (params) => {
      requireApiKey();
      const { handleGetAnalyticsReport } = await import("./tools/get-analytics-report.ts");
      return {
        content: [{ type: "text", text: await handleGetAnalyticsReport(params) }],
      };
    }),
  );

  server.tool(
    "platform_create_analytics_report",
    "Create a new Analytics Report.",
    {
      name: z.string().describe("Analytics Report name"),
    },
    withToolLogging("platform_create_analytics_report", async (params) => {
      requireApiKey();
      const { handleCreateAnalyticsReport } = await import("./tools/create-analytics-report.ts");
      return {
        content: [
          {
            type: "text",
            text: await handleCreateAnalyticsReport(params),
          },
        ],
      };
    }),
  );

  server.tool(
    "platform_delete_analytics_report",
    "Delete an Analytics Report and all its graphs.",
    {
      reportId: z.string().describe("The Analytics Report ID to delete"),
    },
    withToolLogging("platform_delete_analytics_report", async (params) => {
      requireApiKey();
      const { handleDeleteAnalyticsReport } = await import("./tools/delete-analytics-report.ts");
      return {
        content: [
          {
            type: "text",
            text: await handleDeleteAnalyticsReport(params),
          },
        ],
      };
    }),
  );

  server.tool(
    "platform_rename_analytics_report",
    "Rename an Analytics Report.",
    {
      reportId: z.string().describe("The Analytics Report ID to rename"),
      name: z.string().describe("The new name for the Analytics Report"),
    },
    withToolLogging("platform_rename_analytics_report", async (params) => {
      requireApiKey();
      const { renameAnalyticsReport } = await import("./langwatch-api-analytics-reports.ts");
      const result = await renameAnalyticsReport({ reportId: params.reportId, name: params.name });
      return {
        content: [
          {
            type: "text",
            text: `Analytics Report "${result.name}" renamed successfully (ID: ${result.id}).`,
          },
        ],
      };
    }),
  );
}

// --- Dashboard Tools (require API key) ---
function registerDashboardTools(server: McpServer): void {
  server.tool(
    "list_dashboards",
    "Lists the project's dashboards in the Dashboards area, with each one's ID and widget count. Use an ID from here as the dashboardId of add_dashboard_widget and update_dashboard_widget; the Analytics Reports platform_list_analytics_reports lists hold no widgets.",
    {},
    withToolLogging("list_dashboards", async () => {
      requireApiKey();
      const { handleListDashboards } = await import("./tools/list-dashboards.js");
      return {
        content: [{ type: "text", text: await handleListDashboards() }],
      };
    }),
  );

  server.tool(
    "add_dashboard_widget",
    "Creates a custom dashboard widget and places it on the given dashboard. A widget's `code` is a TSX file run in a sandbox: it receives a global `LW` with `LW.useChartQuery(name)` (reads one of the widget's own named queries), `LW.navigate` and `LW.theme`. `queries` are named LangWatchQL SQL statements the code can read by name — validate each statement's SQL first with run_query before calling this tool, since a query only runs inside the sandbox at render time and a mistake surfaces there, not here. Up to 8 queries per widget.",
    {
      dashboardId: z
        .string()
        .describe("The dashboard to add the widget to, as list_dashboards lists it"),
      name: z.string().describe("The widget's display name"),
      code: z
        .string()
        .describe(
          "The widget's TSX source. Runs sandboxed with a global LW (LW.useChartQuery(name), LW.navigate, LW.theme) in scope.",
        ),
      queries: z
        .union([
          z.record(z.string(), z.string()).describe('{"<name>": "<LWQL SQL>"}'),
          z
            .array(
              z.object({
                name: z.string().describe('Referenced from code as LW.useChartQuery("name")'),
                sql: z.string().describe("The LangWatchQL statement"),
              }),
            )
            .describe("Named LWQL queries, array form"),
        ])
        .describe(
          "The widget's named LangWatchQL queries: either {name: sql} or an array of {name, sql}. Max 8. Validate each statement with run_query first.",
        ),
      sources: widgetSourcesInput,
      projects: widgetProjectsInput,
    },
    withToolLogging("add_dashboard_widget", async (params) => {
      requireApiKey();
      const { handleAddDashboardWidget } = await import("./tools/add-dashboard-widget.js");
      return {
        content: [{ type: "text", text: await handleAddDashboardWidget(params) }],
      };
    }),
  );

  server.tool(
    "update_dashboard_widget",
    "Changes one custom widget on a dashboard: its name, its TSX `code`, its named LangWatchQL `queries`, its `description` or the `sources` its queries count. Pass only the fields to change; every field left out keeps its stored value. Validate any new query's SQL with run_query first. Returns the updated widget.",
    {
      dashboardId: z.string().describe("The dashboard the widget is on"),
      widgetId: z.string().describe("The widget to change, as add_dashboard_widget returned it"),
      name: z.string().optional().describe("The widget's new display name"),
      code: z
        .string()
        .optional()
        .describe(
          "The widget's new TSX source. Runs sandboxed with a global LW (LW.useChartQuery(name), LW.navigate, LW.theme) in scope.",
        ),
      queries: z
        .union([
          z.record(z.string(), z.string()).describe('{"<name>": "<LWQL SQL>"}'),
          z
            .array(
              z.object({
                name: z.string().describe('Referenced from code as LW.useChartQuery("name")'),
                sql: z.string().describe("The LangWatchQL statement"),
              }),
            )
            .describe("Named LWQL queries, array form"),
        ])
        .optional()
        .describe(
          "The widget's new named LangWatchQL queries, replacing the stored set: either {name: sql} or an array of {name, sql}. Max 8.",
        ),
      description: z
        .string()
        .optional()
        .describe("What the widget's info tip says: a sentence or two"),
      sources: widgetSourcesInput,
      projects: widgetProjectsInput,
    },
    withToolLogging("update_dashboard_widget", async (params) => {
      requireApiKey();
      const { handleUpdateDashboardWidget } = await import("./tools/update-dashboard-widget.js");
      return {
        content: [{ type: "text", text: await handleUpdateDashboardWidget(params) }],
      };
    }),
  );

  registerDashboardCrudTools(server);
}

/** Dashboard CRUD and a dashboard's widgets, over `/api/v1/dashboards`. */
function registerDashboardCrudTools(server: McpServer): void {
  const dashboardId = z.string().describe("The dashboard's ID, as list_dashboards lists it");
  const text = (value: string) => ({ content: [{ type: "text" as const, text: value }] });

  server.tool(
    "get_dashboard",
    "Reads one dashboard in the Dashboards area: its name, scope, description and address. An Analytics Report's ID is not found here; read it with platform_get_analytics_report.",
    { dashboardId },
    withToolLogging("get_dashboard", async (params) => {
      requireApiKey();
      const { handleGetDashboard } = await import("./tools/dashboards.js");
      return text(await handleGetDashboard(params));
    }),
  );

  server.tool(
    "create_dashboard",
    "Creates an empty dashboard in the Dashboards area. Add widgets to it with add_dashboard_widget.",
    { name: z.string().describe("The dashboard's name") },
    withToolLogging("create_dashboard", async (params) => {
      requireApiKey();
      const { handleCreateDashboard } = await import("./tools/dashboards.js");
      return text(await handleCreateDashboard(params));
    }),
  );

  server.tool(
    "rename_dashboard",
    "Changes a dashboard's name and/or description; a field left out keeps its value.",
    {
      dashboardId,
      name: z.string().optional().describe("The dashboard's new name"),
      description: z.string().optional().describe("The dashboard's new description"),
    },
    withToolLogging("rename_dashboard", async (params) => {
      requireApiKey();
      const { handleRenameDashboard } = await import("./tools/dashboards.js");
      return text(await handleRenameDashboard(params));
    }),
  );

  server.tool(
    "delete_dashboard",
    "Deletes a dashboard together with the widgets on it. This cannot be undone.",
    { dashboardId },
    withToolLogging("delete_dashboard", async (params) => {
      requireApiKey();
      const { handleDeleteDashboard } = await import("./tools/dashboards.js");
      return text(await handleDeleteDashboard(params));
    }),
  );

  server.tool(
    "list_dashboard_widgets",
    "Lists the custom widgets on one dashboard, with each widget's ID and query names.",
    { dashboardId },
    withToolLogging("list_dashboard_widgets", async (params) => {
      requireApiKey();
      const { handleListDashboardWidgets } = await import("./tools/dashboards.js");
      return text(await handleListDashboardWidgets(params));
    }),
  );

  server.tool(
    "delete_dashboard_widget",
    "Deletes one custom widget from a dashboard. A widget on another dashboard is not found.",
    {
      dashboardId,
      widgetId: z.string().describe("The widget's ID, as list_dashboard_widgets lists it"),
    },
    withToolLogging("delete_dashboard_widget", async (params) => {
      requireApiKey();
      const { handleDeleteDashboardWidget } = await import("./tools/dashboards.js");
      return text(await handleDeleteDashboardWidget(params));
    }),
  );
}

// --- Platform Workflow Tools (require API key) ---
function registerWorkflowTools(server: McpServer): void {
  server.tool(
    "platform_list_workflows",
    "List all workflows in the LangWatch project.",
    {},
    withToolLogging("platform_list_workflows", async () => {
      requireApiKey();
      const { handleListWorkflows } = await import("./tools/list-workflows.ts");
      return {
        content: [{ type: "text", text: await handleListWorkflows() }],
      };
    }),
  );

  server.tool(
    "platform_get_workflow",
    "Get a workflow by its ID.",
    {
      id: z.string().describe("The workflow ID"),
    },
    withToolLogging("platform_get_workflow", async (params) => {
      requireApiKey();
      const { handleGetWorkflow } = await import("./tools/get-workflow.ts");
      return {
        content: [{ type: "text", text: await handleGetWorkflow(params) }],
      };
    }),
  );

  server.tool(
    "platform_delete_workflow",
    "Archive (soft-delete) a workflow by its ID.",
    {
      id: z.string().describe("The workflow ID to archive"),
    },
    withToolLogging("platform_delete_workflow", async (params) => {
      requireApiKey();
      const { handleDeleteWorkflow } = await import("./tools/delete-workflow.ts");
      return {
        content: [{ type: "text", text: await handleDeleteWorkflow(params) }],
      };
    }),
  );

  server.tool(
    "platform_run_workflow",
    "Execute a workflow with JSON input. Returns the workflow output.",
    {
      id: z.string().describe("The workflow ID to run"),
      input: z.string().optional().describe("Input data as a JSON object string"),
    },
    withToolLogging("platform_run_workflow", async (params) => {
      requireApiKey();
      const { handleRunWorkflow } = await import("./tools/run-workflow.ts");
      return {
        content: [{ type: "text", text: await handleRunWorkflow(params) }],
      };
    }),
  );
}

// --- Platform Annotation Tools (require API key) ---
function registerAnnotationTools(server: McpServer): void {
  server.tool(
    "platform_list_annotations",
    "List all annotations for the project, optionally filtered by trace ID.",
    {
      traceId: z.string().optional().describe("Filter annotations by trace ID"),
    },
    withToolLogging("platform_list_annotations", async (params) => {
      requireApiKey();
      const { handleListAnnotations } = await import("./tools/list-annotations.ts");
      return {
        content: [{ type: "text", text: await handleListAnnotations(params) }],
      };
    }),
  );

  server.tool(
    "platform_create_annotation",
    "Create an annotation (thumbs up/down, comment) for a trace.",
    {
      traceId: z.string().describe("The trace ID to annotate"),
      comment: z.string().optional().describe("Annotation comment"),
      isThumbsUp: z.boolean().optional().describe("True for positive feedback, false for negative"),
      email: z.string().optional().describe("Email of the annotator"),
    },
    withToolLogging("platform_create_annotation", async (params) => {
      requireApiKey();
      const { handleCreateAnnotation } = await import("./tools/create-annotation.ts");
      return {
        content: [{ type: "text", text: await handleCreateAnnotation(params) }],
      };
    }),
  );

  server.tool(
    "platform_delete_annotation",
    "Delete an annotation by its ID.",
    {
      id: z.string().describe("The annotation ID to delete"),
    },
    withToolLogging("platform_delete_annotation", async (params) => {
      requireApiKey();
      const { handleDeleteAnnotation } = await import("./tools/delete-annotation.ts");
      return {
        content: [{ type: "text", text: await handleDeleteAnnotation(params) }],
      };
    }),
  );

  server.tool(
    "platform_get_annotation",
    "Get annotation details by ID.",
    {
      id: z.string().describe("The annotation ID"),
    },
    withToolLogging("platform_get_annotation", async (params) => {
      requireApiKey();
      const { getAnnotation } = await import("./langwatch-api-annotations.ts");
      const annotation = await getAnnotation(params.id);
      const lines = [
        `**ID**: ${annotation.id}`,
        `**Trace ID**: ${annotation.traceId}`,
        `**Comment**: ${annotation.comment ?? "—"}`,
        `**Score**: ${annotation.isThumbsUp ? "Thumbs Up" : "—"}`,
        `**Created**: ${annotation.createdAt}`,
      ];
      return {
        content: [{ type: "text", text: lines.join("\n") }],
      };
    }),
  );
}

// --- Platform Insight Tools (a personal API key, except the team's reactions) ---
function registerInsightTools(server: McpServer): void {
  server.tool(
    "platform_list_insights",
    "List your own insights in the project: what LangWatch noticed for you on your dashboards, each with the actions its card offers. Needs a personal API key; a key that belongs to no person is refused.",
    {},
    withToolLogging("platform_list_insights", async () => {
      requireApiKey();
      const { handleListInsights } = await import("./tools/list-insights.ts");
      return {
        content: [{ type: "text", text: await handleListInsights() }],
      };
    }),
  );

  server.tool(
    "platform_get_insight",
    "Get one of your insights, or one of the project's team insights, by its ID: its audience (person or team), its full text, its evidence query, the actions its card offers and its draft.",
    {
      insightId: z.string().describe("The insight ID"),
    },
    withToolLogging("platform_get_insight", async (params) => {
      requireApiKey();
      const { handleGetInsight } = await import("./tools/get-insight.ts");
      return {
        content: [{ type: "text", text: await handleGetInsight(params) }],
      };
    }),
  );

  server.tool(
    "platform_get_insight_reactions",
    "Get each member's reactions to one of the project's team insights: when they opened it, kept, finished or postponed it, and their last button press or comment. Any key with analytics:view reads it, a project key too; a personal insight or another project's answers 404.",
    {
      insightId: z.string().describe("The team insight ID"),
    },
    withToolLogging("platform_get_insight_reactions", async (params) => {
      requireApiKey();
      const { handleGetInsightReactions } = await import("./tools/get-insight-reactions.ts");
      return {
        content: [{ type: "text", text: await handleGetInsightReactions(params) }],
      };
    }),
  );
}

// --- Platform Trigger/Automation Tools (require API key) ---
function registerTriggerTools(server: McpServer): void {
  server.tool(
    "platform_list_triggers",
    "List all triggers (automations) in the project. Triggers automate actions like sending emails, Slack messages, or adding to datasets when conditions are met.",
    {
      format: z.enum(["digest", "json"]).optional().describe("Output format"),
    },
    withToolLogging("platform_list_triggers", async (params) => {
      requireApiKey();
      const { handleListTriggers } = await import("./tools/list-triggers.ts");
      return { content: [{ type: "text", text: await handleListTriggers(params) }] };
    }),
  );

  server.tool(
    "platform_get_trigger",
    "Read one trigger (automation) by its ID, including its delivery configuration. Credential values come back as [redacted]; sending them back unchanged on an update keeps the stored values.",
    {
      id: z.string().describe("The trigger ID"),
    },
    withToolLogging("platform_get_trigger", async (params) => {
      requireApiKey();
      const { getTrigger } = await import("./langwatch-api-triggers.ts");
      const trigger = await getTrigger(params.id);
      return { content: [{ type: "text", text: JSON.stringify(trigger, null, 2) }] };
    }),
  );

  server.tool(
    "platform_create_trigger",
    [
      "Create a trigger (automation): the alert or follow-up action on traces or on an online evaluation's results.",
      "",
      "To follow up on an online evaluation, send `monitorId` with its id and a `query` over its results: SELECT TraceId FROM evaluations WHERE EvaluatorId = '<monitor id>' AND Passed = 0 fires once for each trace or conversation that failed. EvaluatorId holds the monitor's id, not the evaluator's.",
      "It is about one of three things: matching traces (send `query`, `filters` or `filterQuery`), a metric crossing a threshold on a graph (an Alert: send `customGraphId`, `graphAlert` and `alertType`), a query's value crossing a threshold (an Alert: send a `query` selecting AS value and `valueAlert`), or a schedule (a Report: send `report`, on an email or Slack channel).",
      "`actionParams` is the delivery configuration for the channel named in `action` — recipients for SEND_EMAIL, a destination for SEND_SLACK_MESSAGE, a URL for SEND_WEBHOOK, a dataset for ADD_TO_DATASET (with a mapping, or none on a rows query so the selected columns become the row, and an optional sampleRate), annotators for ADD_TO_ANNOTATION_QUEUE, a label for ADD_LABEL. Omitted, it is sent as {} and the server refuses a channel that cannot deliver without one.",
      SLACK_DELIVERY_NOTE,
      `filters: ${TRIGGER_FILTERS_DESCRIPTION}`,
      "The delivery channel cannot be changed afterwards.",
    ].join("\n"),
    {
      name: z.string().describe("Trigger name"),
      action: triggerActionSchema.describe("Which channel it delivers on"),
      actionParams: actionParamsSchema
        .optional()
        .describe("The delivery configuration the channel named in `action` reads. Defaults to {}"),
      filters: z.string().optional().describe(TRIGGER_FILTERS_DESCRIPTION),
      filterQuery: z.string().optional().describe(TRIGGER_FILTER_QUERY_DESCRIPTION),
      query: z.string().optional().describe(TRIGGER_QUERY_DESCRIPTION),
      monitorId: z.string().optional().describe(TRIGGER_MONITOR_ID_DESCRIPTION),
      customGraphId: z.string().optional().describe("Set to make this an alert on that graph"),
      graphAlert: graphAlertSchema.optional(),
      valueAlert: valueAlertSchema.optional(),
      report: reportSchema.optional().describe("Set to make this a scheduled report"),
      templates: templatesSchema.optional(),
      notificationCadence: notificationCadenceSchema.optional(),
      message: z.string().optional().describe("Custom alert message"),
      alertType: alertTypeSchema.optional().describe("Alert severity. Required for a graph alert."),
    },
    withToolLogging("platform_create_trigger", async (params) => {
      requireApiKey();
      const { handleCreateTrigger } = await import("./tools/create-trigger.ts");
      return handleCreateTrigger(params);
    }),
  );

  server.tool(
    "platform_update_trigger",
    [
      "Update a trigger (automation). Anything left out is left alone.",
      "",
      "`actionParams` replaces the delivery configuration as a whole, so send every field it should have from now on. A credential the read hid comes back as [redacted]; send that back to keep the stored value. Changing a webhook's `url` means sending its header values in the same call.",
      "The delivery channel, the kind of automation and an alert's graph cannot be changed.",
    ].join("\n"),
    {
      id: z.string().describe("The trigger ID"),
      name: z.string().optional().describe("New name"),
      active: z.boolean().optional().describe("Resume or pause it"),
      actionParams: actionParamsSchema
        .optional()
        .describe("The delivery configuration this automation should have from now on"),
      filters: z.string().optional().describe(TRIGGER_FILTERS_DESCRIPTION),
      filterQuery: z
        .string()
        .nullable()
        .optional()
        .describe(`${TRIGGER_FILTER_QUERY_DESCRIPTION} null clears the saved query.`),
      query: z
        .string()
        .nullable()
        .optional()
        .describe(`${TRIGGER_QUERY_DESCRIPTION} null clears it.`),
      monitorId: z
        .string()
        .nullable()
        .optional()
        .describe(`${TRIGGER_MONITOR_ID_DESCRIPTION} null clears it.`),
      graphAlert: graphAlertSchema
        .optional()
        .describe("Only for an automation that is already a graph alert"),
      valueAlert: valueAlertSchema
        .optional()
        .describe("Only for an automation whose query selects AS value"),
      report: reportSchema
        .optional()
        .describe("Only for an automation that is already a scheduled report"),
      templates: templatesSchema.optional(),
      notificationCadence: notificationCadenceSchema.optional(),
      message: z
        .string()
        .nullable()
        .optional()
        .describe("New alert message. null removes the custom message"),
      alertType: alertTypeSchema
        .nullable()
        .optional()
        .describe("New alert severity. null clears it"),
    },
    withToolLogging("platform_update_trigger", async (params) => {
      requireApiKey();
      const { getTrigger, updateTrigger } = await import("./langwatch-api-triggers.ts");
      if (params.actionParams !== undefined) {
        // The channel cannot change on update, so the SAVED action decides
        // which shape the replacement configuration must fit.
        const saved = await getTrigger(params.id);
        const boundParams = validateActionParamsForAction({
          action: saved.action,
          actionParams: params.actionParams,
        });
        if (!boundParams.ok) {
          const { toolError } = await import("./tools/create-trigger.ts");
          return toolError(boundParams.message);
        }
      }
      const { parseJsonObject, toolError } = await import("./tools/create-trigger.ts");
      const filters = params.filters ? parseJsonObject(params.filters) : undefined;
      if (params.filters && !filters) {
        return toolError("filters must be a JSON object");
      }
      const trigger = await updateTrigger({ ...params, filters });
      return {
        content: [
          { type: "text", text: `Trigger "${trigger.name}" updated (active: ${trigger.active}).` },
        ],
      };
    }),
  );

  server.tool(
    "platform_test_fire_trigger",
    "Send a trigger's message to the destination it is configured with, to confirm it arrives. Nothing is recorded as a fire.",
    {
      id: z.string().describe("The trigger ID"),
    },
    withToolLogging("platform_test_fire_trigger", async (params) => {
      requireApiKey();
      const { testFireTrigger } = await import("./langwatch-api-triggers.ts");
      const result = await testFireTrigger(params.id);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    }),
  );

  server.tool(
    "platform_check_trigger_query",
    "Check a query before saving an automation with it: the issues a save would refuse it for, or the ids of the newest traces it matched in the last 7 days. Saves nothing and fires nothing.",
    {
      query: z.string().describe(TRIGGER_QUERY_DESCRIPTION),
      monitorId: z.string().optional().describe(TRIGGER_MONITOR_ID_DESCRIPTION),
    },
    withToolLogging("platform_check_trigger_query", async (params) => {
      requireApiKey();
      const { handleCheckTriggerQuery } = await import("./tools/check-trigger-query.ts");
      return handleCheckTriggerQuery(params);
    }),
  );

  server.tool(
    "platform_list_trigger_fires",
    "What an automation has done, newest first. Metadata only — no message content. Answers with `nextCursor`; pass it back as `cursor` for the next page (null means there is none).",
    {
      id: z.string().describe("The trigger ID"),
      limit: z.number().int().positive().optional().describe("How many fires to return"),
      cursor: z.string().optional().describe("The `nextCursor` a previous call answered with"),
    },
    withToolLogging("platform_list_trigger_fires", async (params) => {
      requireApiKey();
      const { handleListTriggerFires } = await import("./tools/list-trigger-fires.ts");
      return { content: [{ type: "text", text: await handleListTriggerFires(params) }] };
    }),
  );

  server.tool(
    "platform_delete_trigger",
    "Delete a trigger (automation).",
    {
      id: z.string().describe("The trigger ID to delete"),
    },
    withToolLogging("platform_delete_trigger", async (params) => {
      requireApiKey();
      const { deleteTrigger } = await import("./langwatch-api-triggers.ts");
      const result = await deleteTrigger(params.id);
      return { content: [{ type: "text", text: `Trigger ${result.id} deleted.` }] };
    }),
  );
}

// --- Platform Monitor Tools (require API key) ---
function registerMonitorTools(server: McpServer): void {
  server.tool(
    "platform_list_monitors",
    "List all online evaluation monitors for the project. With results true, each line adds the result, runs and cost of the last 7 days.",
    {
      results: z
        .boolean()
        .optional()
        .describe("Add each one's result, runs and cost over the last 7 days"),
    },
    withToolLogging("platform_list_monitors", async (params) => {
      requireApiKey();
      const { getMonitorResultsSummary, listMonitors } =
        await import("./langwatch-api-monitors.ts");
      const { monitorWeekLabel } = await import("./tools/get-monitor-results.ts");
      const { monitorLevelLabel } = await import("./tools/format-monitor.ts");
      const monitors = await listMonitors();
      if (monitors.length === 0) {
        return { content: [{ type: "text", text: "No monitors found." }] };
      }
      const summaries = params.results ? await getMonitorResultsSummary() : null;
      const lines = monitors.map(
        (m) =>
          `• ${m.name} (id: ${m.id}, type: ${m.checkType}, level: ${monitorLevelLabel(m.level)}, ${m.enabled ? "enabled" : "disabled"}, mode: ${m.executionMode}, sample: ${Math.round(m.sample * 100)}%)${summaries ? monitorWeekLabel({ monitorId: m.id, summaries }) : ""}`,
      );
      return {
        content: [
          {
            type: "text",
            text: `Found ${monitors.length} monitor(s):\n${lines.join("\n")}`,
          },
        ],
      };
    }),
  );

  server.tool(
    "platform_get_monitor",
    "Get details of a specific online evaluation monitor.",
    {
      id: z.string().describe("The monitor ID"),
    },
    withToolLogging("platform_get_monitor", async (params) => {
      requireApiKey();
      const { getMonitor } = await import("./langwatch-api-monitors.ts");
      const { monitorLevelLabel, monitorQueryLines } = await import("./tools/format-monitor.ts");
      const m = await getMonitor(params.id);
      const lines = [
        `**${m.name}** (${m.id})`,
        `- Type: ${m.checkType}`,
        `- Status: ${m.enabled ? "enabled" : "disabled"}`,
        `- Mode: ${m.executionMode}`,
        `- Sample: ${Math.round(m.sample * 100)}%`,
        `- Level: ${monitorLevelLabel(m.level)}`,
        m.evaluatorId ? `- Evaluator: ${m.evaluatorId}` : null,
        ...monitorQueryLines(m),
        `- Created: ${m.createdAt}`,
      ].filter(Boolean);
      return { content: [{ type: "text", text: lines.join("\n") }] };
    }),
  );

  server.tool(
    "platform_list_monitor_templates",
    "List the ready-made online evaluations: what each one asks, and the tool span names the ones judging a tool can read.",
    {},
    withToolLogging("platform_list_monitor_templates", async () => {
      requireApiKey();
      const { handleListMonitorTemplates } = await import("./tools/monitor-templates.ts");
      return handleListMonitorTemplates();
    }),
  );

  server.tool(
    "platform_apply_monitor_template",
    "Turn a template on: it saves the evaluator and an online evaluation, which runs at once on every match. One that calls a model gets a daily cap of 1 USD.",
    {
      templateId: z.string().describe("A template id from platform_list_monitor_templates"),
      span: z.string().optional().describe("The tool span to judge, for a template that needs one"),
      models: z
        .object({ llmJudge: z.string().optional(), decision: z.string().optional() })
        .optional()
        .describe("The models the judge runs on; the project's defaults when left out"),
    },
    withToolLogging("platform_apply_monitor_template", async (params) => {
      requireApiKey();
      const { handleApplyMonitorTemplate } = await import("./tools/monitor-templates.ts");
      return handleApplyMonitorTemplate(params);
    }),
  );

  server.tool(
    "platform_check_monitor_query",
    "Check an online evaluation's query before saving it: whether it can run at the level, which {{variables}} it gives the evaluator, and about how many traces or conversations it matched. Without query it shows and checks the default one, application traffic only. Returns counts and issues, never trace content, and saves nothing.",
    {
      query: z.string().optional().describe(MONITOR_QUERY_DESCRIPTION),
      level: monitorLevelSchema.optional(),
      evaluatorId: z
        .string()
        .optional()
        .describe("Also check that the query selects what this evaluator reads, and price it."),
      endRule: monitorEndRuleInputSchema.optional(),
      schedule: monitorScheduleInputSchema.optional(),
      sample: z.number().gt(0).max(1).optional().describe("Sampling rate the cost is counted at."),
      preconditions: monitorPreconditionsInputSchema
        .optional()
        .describe(MONITOR_PRECONDITIONS_DESCRIPTION),
    },
    withToolLogging("platform_check_monitor_query", async (params) => {
      requireApiKey();
      const { handleCheckMonitorQuery } = await import("./tools/check-monitor-query.ts");
      return handleCheckMonitorQuery(params);
    }),
  );

  server.tool(
    "platform_create_monitor",
    [
      "Create an online evaluation: an evaluator judging live traffic.",
      "",
      "1. Create or pick the evaluator (platform_create_evaluator, platform_list_evaluators). An LLM judge's prompt reads the query's names as {{name}}: {{input}} and {{output}} at trace level, {{conversation}} at conversation level.",
      "2. Check your query with platform_check_monitor_query.",
      "3. Create it here. Without query it takes the default one, application traffic only, when the evaluator can read it; else at trace level it judges every trace. The answer says what it judges.",
      "4. To be told when it fails, or to follow up on failures, call platform_create_trigger with its id as monitorId.",
    ].join("\n"),
    {
      name: z.string().describe("Name of the online evaluation"),
      evaluatorId: z.string().describe("The saved evaluator to run, by ID"),
      checkType: z
        .string()
        .optional()
        .describe("Evaluator check type; read from the evaluator when left out."),
      level: monitorLevelSchema.optional(),
      query: z.string().optional().describe(MONITOR_QUERY_DESCRIPTION),
      endRule: monitorEndRuleInputSchema.optional(),
      schedule: monitorScheduleInputSchema.optional(),
      sample: z.number().min(0).max(1).optional().describe("Sampling rate 0.0-1.0 (default: 1.0)"),
      dailyCapUsd: z.number().positive().optional().describe(MONITOR_DAILY_CAP_DESCRIPTION),
      evaluatorLabel: z
        .string()
        .optional()
        .describe(`${MONITOR_EVALUATOR_LABEL_DESCRIPTION} Left out runs the latest.`),
      executionMode: z
        .enum(["ON_MESSAGE", "AS_GUARDRAIL", "MANUALLY"])
        .optional()
        .describe("When to run: ON_MESSAGE (default), AS_GUARDRAIL, or MANUALLY"),
      preconditions: monitorPreconditionsInputSchema
        .optional()
        .describe(MONITOR_PRECONDITIONS_DESCRIPTION),
      enabled: z
        .boolean()
        .optional()
        .describe("false saves it switched off, to look at it before it runs (default: true)"),
    },
    withToolLogging("platform_create_monitor", async (params) => {
      requireApiKey();
      const { handleCreateMonitor } = await import("./tools/create-monitor.ts");
      return handleCreateMonitor(params);
    }),
  );

  server.tool(
    "platform_update_monitor",
    "Update an online evaluation. Anything left out is left alone. Check a new query with platform_check_monitor_query first.",
    {
      id: z.string().describe("The monitor ID to update"),
      name: z.string().optional().describe("New monitor name"),
      enabled: z.boolean().optional().describe("Enable or disable the monitor"),
      executionMode: z
        .enum(["ON_MESSAGE", "AS_GUARDRAIL", "MANUALLY"])
        .optional()
        .describe("New execution mode"),
      sample: z.number().min(0).max(1).optional().describe("New sampling rate"),
      evaluatorId: z.string().optional().describe("Run another saved evaluator"),
      checkType: z
        .string()
        .optional()
        .describe("Check type of the new evaluator; read from the evaluator when left out."),
      evaluatorLabel: z
        .string()
        .nullable()
        .optional()
        .describe(`${MONITOR_EVALUATOR_LABEL_DESCRIPTION} null runs the latest.`),
      level: monitorLevelSchema.optional(),
      query: z.string().optional().describe(MONITOR_QUERY_DESCRIPTION),
      endRule: monitorEndRuleInputSchema
        .nullable()
        .optional()
        .describe(MONITOR_UPDATE_END_RULE_DESCRIPTION),
      schedule: monitorScheduleInputSchema
        .nullable()
        .optional()
        .describe(MONITOR_UPDATE_SCHEDULE_DESCRIPTION),
      dailyCapUsd: z
        .number()
        .positive()
        .nullable()
        .optional()
        .describe(`${MONITOR_DAILY_CAP_DESCRIPTION} null removes the cap.`),
      preconditions: monitorPreconditionsInputSchema
        .optional()
        .describe(`${MONITOR_PRECONDITIONS_DESCRIPTION} An empty list removes them.`),
    },
    withToolLogging("platform_update_monitor", async (params) => {
      requireApiKey();
      const { handleUpdateMonitor } = await import("./tools/update-monitor.ts");
      return handleUpdateMonitor(params);
    }),
  );

  server.tool(
    "platform_get_monitor_results",
    "Read what an online evaluation answered. View overview: pass rate or score, runs, cost, versions, and the most frequent errors and skips. View latest: the newest results, each with its trace; failed true keeps only those that failed or errored. View batches: the periods a batch-level one read. View topics: the topics a topic clustering one found.",
    {
      id: z.string().describe("The monitor ID, from platform_list_monitors"),
      view: z
        .enum(["overview", "latest", "batches", "topics"])
        .optional()
        .describe("What to read (default: overview)"),
      days: z
        .number()
        .int()
        .min(1)
        .max(400)
        .optional()
        .describe("The last days to read (default: 7). Not for batches"),
      failed: z
        .boolean()
        .optional()
        .describe("Only for latest: keep only results that failed or ended with an error"),
      limit: z
        .number()
        .int()
        .min(1)
        .max(50)
        .optional()
        .describe("Only for latest and batches: how many to list"),
      outcomeMonitorId: z
        .string()
        .optional()
        .describe(
          "Only for topics: the monitor whose pass counts as resolved (default: the one that judged most of the same items). Refused when it judged none of them",
        ),
    },
    withToolLogging("platform_get_monitor_results", async (params) => {
      requireApiKey();
      const { handleGetMonitorResults } = await import("./tools/get-monitor-results.ts");
      return handleGetMonitorResults(params);
    }),
  );

  server.tool(
    "platform_preview_monitor",
    "List the newest traces an online evaluation picks, with the variables its evaluator would read: a saved one, a saved one with changes, or a query that is not saved. Runs no judge, costs nothing and saves nothing.",
    monitorPreviewFields,
    withToolLogging("platform_preview_monitor", async (params) => {
      requireApiKey();
      const { handlePreviewMonitor } = await import("./tools/test-monitor.ts");
      return handlePreviewMonitor(params);
    }),
  );

  server.tool(
    "platform_test_monitor",
    `Judge the newest traces an online evaluation picks, before it is saved or turned on, and answer each verdict and what it cost. Preview first with platform_preview_monitor. Stores no result. ${MONITOR_PAID_RUN_DESCRIPTION}`,
    monitorTestFields,
    withToolLogging("platform_test_monitor", async (params, extra) => {
      requireApiKey();
      const { handleTestMonitor } = await import("./tools/test-monitor.ts");
      return handleTestMonitor(params, extra.signal);
    }),
  );

  server.tool(
    "platform_backtest_monitor",
    `Judge past traces and compare each verdict with the result the online evaluation stored, or, with datasetId, judge a dataset's rows and compare with their expected answers. Stores no result. ${MONITOR_PAID_RUN_DESCRIPTION}`,
    {
      ...monitorTestFields,
      datasetId: z
        .string()
        .optional()
        .describe("Judge this dataset's rows in place of traces: its id or slug"),
      columns: z
        .record(z.string(), z.string())
        .optional()
        .describe(
          'With datasetId, the column each variable of the evaluator reads, e.g. {"input":"question"}',
        ),
      expectedColumn: z
        .string()
        .optional()
        .describe("With datasetId, the column with the expected answer"),
    },
    withToolLogging("platform_backtest_monitor", async (params, extra) => {
      requireApiKey();
      const { handleBacktestMonitor } = await import("./tools/test-monitor.ts");
      return handleBacktestMonitor(params, extra.signal);
    }),
  );

  server.tool(
    "platform_delete_monitor",
    "Delete an online evaluation monitor.",
    {
      id: z.string().describe("The monitor ID to delete"),
    },
    withToolLogging("platform_delete_monitor", async (params) => {
      requireApiKey();
      const { deleteMonitor } = await import("./langwatch-api-monitors.ts");
      const result = await deleteMonitor(params.id);
      return {
        content: [{ type: "text", text: `Monitor ${result.id} deleted.` }],
      };
    }),
  );
}

// --- Platform Secret Tools (require API key) ---
function registerSecretTools(server: McpServer): void {
  server.tool(
    "platform_list_secrets",
    "List all project secrets (values are never returned, only metadata).",
    {},
    withToolLogging("platform_list_secrets", async () => {
      requireApiKey();
      const { listSecrets } = await import("./langwatch-api-secrets.ts");
      const secrets = await listSecrets();
      if (secrets.length === 0) {
        return { content: [{ type: "text", text: "No secrets found." }] };
      }
      const lines = secrets.map((s) => `• ${s.name} (id: ${s.id}, updated: ${s.updatedAt})`);
      return {
        content: [
          {
            type: "text",
            text: `Found ${secrets.length} secret(s):\n${lines.join("\n")}`,
          },
        ],
      };
    }),
  );

  server.tool(
    "platform_create_secret",
    "Create a new encrypted project secret. Name must be UPPER_SNAKE_CASE (e.g. MY_API_KEY).",
    {
      name: z.string().describe("Secret name in UPPER_SNAKE_CASE (e.g. OPENAI_API_KEY)"),
      value: z.string().describe("The secret value (will be encrypted at rest)"),
    },
    withToolLogging("platform_create_secret", async (params) => {
      requireApiKey();
      const { createSecret } = await import("./langwatch-api-secrets.ts");
      const secret = await createSecret({ name: params.name, value: params.value });
      return {
        content: [
          {
            type: "text",
            text: `Secret "${secret.name}" created (id: ${secret.id}).`,
          },
        ],
      };
    }),
  );

  server.tool(
    "platform_update_secret",
    "Update an existing project secret's value.",
    {
      id: z.string().describe("The secret ID to update"),
      value: z.string().describe("The new secret value (will be encrypted at rest)"),
    },
    withToolLogging("platform_update_secret", async (params) => {
      requireApiKey();
      const { updateSecret } = await import("./langwatch-api-secrets.ts");
      const secret = await updateSecret({ id: params.id, value: params.value });
      return {
        content: [
          {
            type: "text",
            text: `Secret "${secret.name}" updated.`,
          },
        ],
      };
    }),
  );

  server.tool(
    "platform_delete_secret",
    "Delete a project secret.",
    {
      id: z.string().describe("The secret ID to delete"),
    },
    withToolLogging("platform_delete_secret", async (params) => {
      requireApiKey();
      const { deleteSecret } = await import("./langwatch-api-secrets.ts");
      const result = await deleteSecret(params.id);
      return { content: [{ type: "text", text: `Secret ${result.id} deleted.` }] };
    }),
  );
}

// --- Platform Experiment Execution Tools (require API key) ---
function registerExperimentTools(server: McpServer): void {
  server.tool(
    "platform_run_experiment",
    "Start an experiment run by slug. Returns a run ID for polling status. Models rarely answer the same way twice, so before calling a failing row a real failure, run again with `repeat` (3 or more): every dataset row then runs that many times in one run, and a row that fails only some of its runs is noise, not a regression.",
    runExperimentSchema.shape,
    withToolLogging("platform_run_experiment", async (params) => {
      requireApiKey();
      return {
        content: [{ type: "text", text: await handleRunExperiment(params) }],
      };
    }),
  );

  server.tool(
    "platform_experiment_status",
    "Check the status of an experiment run (running, completed, stopped, or interrupted) plus its progress. Works for both platform-run and SDK-logged experiments; pass experimentSlug for SDK runs or runs older than 24h.",
    {
      runId: z.string().describe("The run ID returned from platform_run_experiment"),
      experimentSlug: z
        .string()
        .optional()
        .describe(
          "Experiment slug — required for SDK-logged runs and runs older than 24h (the Redis run-state they would otherwise be read from is absent/expired). Use platform_experiment_list_runs to find the slug.",
        ),
    },
    withToolLogging("platform_experiment_status", async (params) => {
      requireApiKey();
      return {
        content: [{ type: "text", text: await handleExperimentStatus(params) }],
      };
    }),
  );

  server.tool(
    "platform_experiment_list",
    "List experiments configured in the LangWatch project. Returns a markdown table with each experiment's slug, name, last-run timestamp, and run count. Use this to discover experiment slugs before drilling into runs with platform_experiment_list_runs. Output is capped (default 25, max 100) to protect the agent's context window.",
    {
      limit: z
        .number()
        .int()
        .positive()
        .max(100)
        .optional()
        .describe("Maximum number of experiments to include (default 25, hard-capped at 100)"),
    },
    withToolLogging("platform_experiment_list", async (params) => {
      requireApiKey();
      return {
        content: [{ type: "text", text: await handleExperimentList(params) }],
      };
    }),
  );

  server.tool(
    "platform_experiment_list_runs",
    "List experiment runs for a specific experiment slug. Returns a markdown table with each run's id, status, started/finished timestamps, and pass-rate summary. Use this to discover run ids before calling platform_experiment_results. Output is capped (default 25, max 100) to protect the agent's context window.",
    {
      experimentSlug: z
        .string()
        .describe("Experiment slug from platform_experiment_list (e.g. 'checkout-flow')"),
      limit: z
        .number()
        .int()
        .positive()
        .max(100)
        .optional()
        .describe("Maximum number of runs to include (default 25, hard-capped at 100)"),
    },
    withToolLogging("platform_experiment_list_runs", async (params) => {
      requireApiKey();
      return {
        content: [{ type: "text", text: await handleExperimentListRuns(params) }],
      };
    }),
  );

  server.tool(
    "platform_experiment_results",
    "Fetch per-row results for an experiment run so you can debug evaluator scores and missed rows. Serves partial results for runs that are still running or were interrupted (it does not require a completed run), with the run status noted in the output. Returns a markdown report: per-evaluator averages plus row-by-row scores and failure details. Output is capped at 50 rows to protect the agent's context window — narrow with `filter: 'failed'` or `evaluator` to see what matters.",
    {
      runId: z.string().describe("The run ID returned from platform_run_experiment"),
      experimentSlug: z
        .string()
        .optional()
        .describe(
          "Experiment slug — required when fetching results for runs older than 24h (Redis state may have expired). Use platform_experiment_list_runs to find the slug.",
        ),
      filter: z
        .enum(["all", "failed"])
        .optional()
        .describe(
          "Filter rows: 'failed' shows only rows that errored or failed an evaluation; 'all' (default) shows everything",
        ),
      evaluator: z
        .string()
        .optional()
        .describe("Show only this evaluator's results (matched on `evaluator` field)"),
      limit: z
        .number()
        .int()
        .positive()
        .max(50)
        .optional()
        .describe(
          "Maximum number of rows to include in the markdown output (default 50, hard-capped at 50).",
        ),
    },
    withToolLogging("platform_experiment_results", async (params) => {
      requireApiKey();
      return {
        content: [{ type: "text", text: await handleExperimentResults(params) }],
      };
    }),
  );
}

// --- Platform Dataset Tools (require API key) ---
// These tools manage datasets on the LangWatch platform via API.
function registerDatasetTools(server: McpServer): void {
  server.tool(
    "platform_list_datasets",
    "List all datasets on the LangWatch platform with their names, slugs, columns, and record counts. Returns AI-readable digest by default.",
    {
      format: z
        .enum(["digest", "json"])
        .optional()
        .describe("Output format: 'digest' (default, AI-readable) or 'json' (full raw data)"),
    },
    async (params) => {
      const { requireApiKey } = await import("./config.ts");
      requireApiKey();
      const { handleListDatasets } = await import("./tools/list-datasets.ts");
      return {
        content: [{ type: "text", text: await handleListDatasets(params) }],
      };
    },
  );

  server.tool(
    "platform_get_dataset",
    "Get full details of a dataset on the LangWatch platform by slug or ID, including column definitions and a preview of records.",
    {
      slugOrId: z.string().describe("The dataset slug or ID to retrieve"),
      format: z
        .enum(["digest", "json"])
        .optional()
        .describe("Output format: 'digest' (default, AI-readable) or 'json' (full raw data)"),
    },
    async (params) => {
      const { requireApiKey } = await import("./config.ts");
      requireApiKey();
      const { handleGetDataset } = await import("./tools/get-dataset.ts");
      return {
        content: [{ type: "text", text: await handleGetDataset(params) }],
      };
    },
  );

  server.tool(
    "platform_create_dataset",
    "Create a new dataset on the LangWatch platform.",
    createDatasetSchema.shape,
    async (params) => {
      const { requireApiKey } = await import("./config.ts");
      requireApiKey();
      const { handleCreateDataset } = await import("./tools/create-dataset.ts");
      return {
        content: [{ type: "text", text: await handleCreateDataset(params) }],
      };
    },
  );

  server.tool(
    "platform_update_dataset",
    "Update an existing dataset on the LangWatch platform (name and/or column types).",
    {
      slugOrId: z.string().describe("The dataset slug or ID to update"),
      name: z.string().optional().describe("Updated dataset name"),
      columnTypes: z
        .array(datasetColumnDefinitionSchema)
        .optional()
        .describe("Updated column definitions"),
    },
    async (params) => {
      const { requireApiKey } = await import("./config.ts");
      requireApiKey();
      const { handleUpdateDataset } = await import("./tools/update-dataset.ts");
      return {
        content: [{ type: "text", text: await handleUpdateDataset(params) }],
      };
    },
  );

  server.tool(
    "platform_delete_dataset",
    "Delete (archive) a dataset on the LangWatch platform.",
    {
      slugOrId: z.string().describe("The dataset slug or ID to delete"),
    },
    async (params) => {
      const { requireApiKey } = await import("./config.ts");
      requireApiKey();
      const { handleDeleteDataset } = await import("./tools/delete-dataset.ts");
      return {
        content: [{ type: "text", text: await handleDeleteDataset(params) }],
      };
    },
  );

  server.tool(
    "platform_list_dataset_records",
    "List records in a dataset on the LangWatch platform with pagination.",
    {
      slugOrId: z.string().describe("The dataset slug or ID to list records from"),
      page: z.number().int().min(1).optional().describe("Page number (default: 1)"),
      limit: z
        .number()
        .int()
        .min(1)
        .max(1000)
        .optional()
        .describe("Records per page (default: 50, max: 1000)"),
      format: z
        .enum(["digest", "json"])
        .optional()
        .describe("Output format: 'digest' (default, AI-readable) or 'json' (full raw data)"),
    },
    async (params) => {
      const { requireApiKey } = await import("./config.ts");
      requireApiKey();
      const { handleListDatasetRecords } = await import("./tools/list-dataset-records.ts");
      return {
        content: [{ type: "text", text: await handleListDatasetRecords(params) }],
      };
    },
  );

  server.tool(
    "platform_create_dataset_records",
    "Add records to a dataset on the LangWatch platform in batch (max 1000 per call).",
    {
      slugOrId: z.string().describe("The dataset slug or ID to add records to"),
      entries: z
        .array(z.record(z.string(), z.unknown()))
        .min(1)
        .max(1000)
        .describe("Array of record entries to create (key-value objects matching dataset columns)"),
    },
    async (params) => {
      const { requireApiKey } = await import("./config.ts");
      requireApiKey();
      const { handleCreateDatasetRecords } = await import("./tools/create-dataset-records.ts");
      return {
        content: [{ type: "text", text: await handleCreateDatasetRecords(params) }],
      };
    },
  );

  server.tool(
    "platform_update_dataset_record",
    "Update a single record in a dataset on the LangWatch platform.",
    {
      slugOrId: z.string().describe("The dataset slug or ID containing the record"),
      recordId: z.string().describe("The record ID to update"),
      entry: z.record(z.string(), z.unknown()).describe("Updated record entry (key-value object)"),
    },
    async (params) => {
      const { requireApiKey } = await import("./config.ts");
      requireApiKey();
      const { handleUpdateDatasetRecord } = await import("./tools/update-dataset-record.ts");
      return {
        content: [{ type: "text", text: await handleUpdateDatasetRecord(params) }],
      };
    },
  );

  server.tool(
    "platform_delete_dataset_records",
    "Delete records from a dataset on the LangWatch platform by their IDs.",
    {
      slugOrId: z.string().describe("The dataset slug or ID containing the records"),
      recordIds: z.array(z.string()).min(1).max(1000).describe("Array of record IDs to delete"),
    },
    async (params) => {
      const { requireApiKey } = await import("./config.ts");
      requireApiKey();
      const { handleDeleteDatasetRecords } = await import("./tools/delete-dataset-records.ts");
      return {
        content: [{ type: "text", text: await handleDeleteDatasetRecords(params) }],
      };
    },
  );
}

// --- Platform Project Tools ---
// These tools manage projects on the LangWatch platform via the REST API.
// They require an API key with org-level permissions.
function registerProjectTools(server: McpServer): void {
  server.tool(
    "platform_list_projects",
    "List all projects in your LangWatch organization. Requires an org-level API key.",
    {
      page: z.number().int().positive().optional().describe("Page number (default: 1)"),
      limit: z
        .number()
        .int()
        .positive()
        .max(1000)
        .optional()
        .describe("Results per page (default: 100)"),
    },
    withToolLogging("platform_list_projects", async (params) => {
      requireApiKey();
      const { handleListProjects } = await import("./tools/list-projects.ts");
      return {
        content: [{ type: "text", text: await handleListProjects(params) }],
      };
    }),
  );

  server.tool(
    "platform_get_project",
    "Get details of a specific project by its ID.",
    {
      id: z.string().describe("The project ID"),
    },
    withToolLogging("platform_get_project", async (params) => {
      requireApiKey();
      const { handleGetProject } = await import("./tools/get-project.ts");
      return {
        content: [{ type: "text", text: await handleGetProject(params) }],
      };
    }),
  );

  server.tool(
    "platform_create_project",
    `Create a new project in your LangWatch organization. Returns a one-time service API key for the project.

You must provide either teamId (to add the project to an existing team) or newTeamName (to create a new team for the project).`,
    {
      name: z.string().describe("Project name"),
      language: z.string().describe('Programming language (e.g. "python", "typescript")'),
      framework: z.string().describe('Framework (e.g. "openai", "langchain", "custom")'),
      teamId: z.string().optional().describe("ID of an existing team to add the project to"),
      newTeamName: z.string().optional().describe("Name for a new team to create for this project"),
    },
    withToolLogging("platform_create_project", async (params) => {
      requireApiKey();
      const { handleCreateProject } = await import("./tools/create-project.ts");
      return {
        content: [{ type: "text", text: await handleCreateProject(params) }],
      };
    }),
  );

  server.tool(
    "platform_update_project",
    "Update an existing project's name, language, framework, or PII redaction level.",
    {
      id: z.string().describe("The project ID to update"),
      name: z.string().optional().describe("New project name"),
      language: z.string().optional().describe("New programming language"),
      framework: z.string().optional().describe("New framework"),
      piiRedactionLevel: z
        .enum(["STRICT", "ESSENTIAL", "DISABLED"])
        .optional()
        .describe("PII redaction level"),
    },
    withToolLogging("platform_update_project", async (params) => {
      requireApiKey();
      const { handleUpdateProject } = await import("./tools/update-project.ts");
      return {
        content: [{ type: "text", text: await handleUpdateProject(params) }],
      };
    }),
  );

  server.tool(
    "platform_archive_project",
    "Archive (soft-delete) a project. The project can be restored later if needed.",
    {
      id: z.string().describe("The project ID to archive"),
    },
    withToolLogging("platform_archive_project", async (params) => {
      requireApiKey();
      const { handleArchiveProject } = await import("./tools/archive-project.ts");
      return {
        content: [{ type: "text", text: await handleArchiveProject(params) }],
      };
    }),
  );
}

// --- Platform API Key Tools (require org-level API key) ---
// These tools manage API keys on the LangWatch platform via the REST API.
function registerApiKeyTools(server: McpServer): void {
  server.tool(
    "platform_list_api_keys",
    "List all API keys in your LangWatch organization. Shows key metadata, status (active/revoked/expired), and role bindings. API key tokens are never returned.",
    {},
    withToolLogging("platform_list_api_keys", async () => {
      requireApiKey();
      const { handleListApiKeys } = await import("./tools/list-api-keys.ts");
      return {
        content: [{ type: "text", text: await handleListApiKeys() }],
      };
    }),
  );

  server.tool(
    "platform_create_api_key",
    `Create a new API key. Two types available:

- **personal**: Tied to a user, requires explicit role bindings (e.g. ADMIN on PROJECT:proj_123).
- **service**: Not tied to a user. Use projectIds for project-scoped service keys, or omit for org-wide access.

The token is returned once and cannot be retrieved again.`,
    {
      keyType: z
        .enum(["personal", "service"])
        .describe("Key type: 'personal' (user-tied) or 'service' (headless)"),
      name: z.string().describe("Key name (max 100 chars)"),
      description: z.string().optional().describe("Key description (max 500 chars)"),
      expiresAt: z.string().optional().describe("Expiration date (ISO string)"),
      bindings: z
        .array(
          z.object({
            role: z.enum(["ADMIN", "MEMBER", "VIEWER"]).describe("Role"),
            scopeType: z.enum(["ORGANIZATION", "TEAM", "PROJECT"]).describe("Scope type"),
            scopeId: z.string().describe("Scope ID (org, team, or project ID)"),
          }),
        )
        .optional()
        .describe("Role bindings (required for personal keys)"),
      projectIds: z
        .array(z.string())
        .optional()
        .describe("Project IDs for service keys (creates ADMIN bindings per project)"),
    },
    withToolLogging("platform_create_api_key", async (params) => {
      requireApiKey();
      const { handleCreateApiKey } = await import("./tools/create-api-key.ts");
      return {
        content: [{ type: "text", text: await handleCreateApiKey(params) }],
      };
    }),
  );

  server.tool(
    "platform_revoke_api_key",
    "Revoke an API key. Once revoked, the key can no longer be used for authentication.",
    {
      id: z.string().describe("The API key ID to revoke"),
    },
    withToolLogging("platform_revoke_api_key", async (params) => {
      requireApiKey();
      const { handleRevokeApiKey } = await import("./tools/revoke-api-key.ts");
      return {
        content: [{ type: "text", text: await handleRevokeApiKey(params) }],
      };
    }),
  );
}
