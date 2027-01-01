/**
 * Edit with Langy: what the project's model is asked, what of its answer reaches the editor, and
 * how it fails.
 * @see modules/monitor/specs/online-evaluation-editor-edit-with-langy.feature
 */
import type { AnalyticsApi, LangWatchQLSchema } from "@langwatch/analytics-contract";
import { ModelNotConfiguredError, type ModelProviderApi } from "@langwatch/model-provider-contract";
import type {
  MonitorDescribeQueryInput,
  MonitorQueryDescription,
  MonitorQueryLevel,
} from "@langwatch/monitor-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it, vi } from "vitest";

import {
  isSameStatement,
  queryRewriteSystemPrompt,
  rewrittenItemOf,
} from "../../rules/monitor-query-rewrite.rules.ts";
import { MonitorQueryRewriteService } from "../monitor-query-rewrite.service.ts";

const STATEMENT =
  "SELECT TraceId,\n  CapturedInput AS input\nFROM traces\nWHERE TraceName = 'chat'";
const REWRITTEN = `${STATEMENT}\n  AND TotalCost > 1`;

const INPUT = {
  projectId: "project-1",
  level: "trace",
  query: STATEMENT,
  request: "only the ones that cost more than 1 dollar",
} as const;

function columnOf(
  name: string,
  available = true,
): LangWatchQLSchema["views"][number]["columns"][0] {
  return { name, type: "String", description: `The ${name}.`, unit: null, gates: [], available };
}

function viewOf({ name, columns }: { name: string; columns: ReturnType<typeof columnOf>[] }) {
  return {
    name,
    description: `The ${name} view.`,
    grain: "one row each",
    joinKeys: ["TraceId"],
    timeColumn: null,
    freshness: "seconds",
    columns,
    exampleSql: "SELECT 1",
  };
}

const SCHEMA: LangWatchQLSchema = {
  database: "lwql",
  functions: ["count"],
  views: [
    viewOf({ name: "traces", columns: [columnOf("TraceName"), columnOf("SecretColumn", false)] }),
    viewOf({ name: "evaluations", columns: [columnOf("EvaluatorId")] }),
    viewOf({ name: "invoices", columns: [columnOf("Amount")] }),
  ],
  appFunctions: [
    {
      name: "conversation",
      signature: "conversation(ConversationId)",
      description: "Every turn as text.",
      returns: "String",
      encoding: "text",
      keyKind: "conversation",
      kind: "extraction",
      cap: 1000,
      gates: [],
      available: true,
      exampleSql: "SELECT 1",
    },
  ],
};

const ACCEPTED: MonitorQueryDescription = {
  valid: true,
  matchPlan: {
    version: 2,
    mode: "streaming",
    conditions: [],
    end: null,
    reads: [],
    dependsOn: [],
    variables: [],
  },
};

const UNKNOWN_COLUMN = {
  field: "query",
  code: "query_unknown_column",
  message: "Unknown column Cost.",
  at: { line: 5, column: 7 },
} as const;

const UNKNOWN_FUNCTION = {
  field: "query",
  code: "query_unknown_function",
  message: "Unknown function price.",
} as const;

/** An error as the model library throws it, told apart by its name. */
function libraryError(fields: { name: string; message: string; isRetryable?: boolean }): Error {
  return Object.assign(new Error(fields.message), fields);
}

function serviceWith({
  answers = [],
  descriptions = [ACCEPTED],
  enabled = true,
  findEvaluations = async () => [{ id: "monitor_refunds", name: "Refund promised" }],
}: {
  /** One per try: what the model answers, or the error it throws. */
  answers?: readonly unknown[];
  descriptions?: readonly MonitorQueryDescription[];
  enabled?: boolean;
  findEvaluations?: () => Promise<{ id: string; name: string }[]>;
} = {}) {
  const asked: { system: string; prompt: string; featureKey: string }[] = [];
  const described: MonitorDescribeQueryInput[] = [];
  const generateStructured = vi.fn(async (request: unknown): Promise<unknown> => {
    // recorded narrowly: the fields these tests read
    asked.push(request as (typeof asked)[number]);
    const answer = answers[asked.length - 1];
    if (answer instanceof Error || answer instanceof DOMException) throw answer;
    return answer;
  });
  const service = MonitorQueryRewriteService.create({
    analytics: createApiFixture<AnalyticsApi>({
      resolveProjectProtections: async () => ({}) as never,
      describeLangWatchQLSchema: async () => SCHEMA,
    }),
    models: createApiFixture<ModelProviderApi>({ generateStructured }),
    isEnabled: async () => enabled,
    describe: async (input) => {
      described.push(input);
      return descriptions[described.length - 1] ?? ACCEPTED;
    },
    findEvaluations,
  });
  return { service, asked, described, generateStructured };
}

const edited = (query: string) => ({ change: "edited", query });

describe("MonitorQueryRewriteService.rewrite()", () => {
  /** @scenario "Langy answers a new statement that the query check accepts" */
  it("answers the statement once the check accepts it, at its level and schedule", async () => {
    const schedule = { cron: "0 0 * * *", timezone: "Europe/Amsterdam" };
    const { service, asked, described } = serviceWith({ answers: [edited(`${REWRITTEN};`)] });

    await expect(service.rewrite({ ...INPUT, level: "batch", schedule })).resolves.toEqual({
      outcome: "rewritten",
      query: REWRITTEN,
    });
    expect(described).toEqual([
      { projectId: "project-1", level: "batch", query: REWRITTEN, schedule },
    ]);
    expect(asked[0]).toMatchObject({ featureKey: "monitor.rewrite_query" });
    expect(asked[0]?.prompt).toContain(STATEMENT);
    expect(asked[0]?.prompt).toContain(INPUT.request);
  });

  /** @scenario "A statement the check refuses goes back to Langy once with the reasons" */
  it("asks again with the refused statement and its reasons", async () => {
    const wrong = `${STATEMENT}\n  AND Cost > 1`;
    const { service, asked } = serviceWith({
      answers: [edited(wrong), edited(REWRITTEN)],
      descriptions: [{ valid: false, issues: [UNKNOWN_COLUMN] }, ACCEPTED],
    });

    await expect(service.rewrite(INPUT)).resolves.toEqual({
      outcome: "rewritten",
      query: REWRITTEN,
    });
    expect(asked[0]?.prompt).not.toContain("cannot be saved");
    expect(asked[1]?.prompt).toContain(wrong);
    expect(asked[1]?.prompt).toContain("Line 5, column 7: Unknown column Cost.");
  });

  /** @scenario "A statement refused twice is answered as refused, with the reasons" */
  it.each([
    ["another refused statement", edited(`${STATEMENT}\n  AND price() > 1`), UNKNOWN_FUNCTION],
    ["the statement as it was", edited(STATEMENT), UNKNOWN_COLUMN],
  ])(
    "answers the last reasons and no statement when the second try is %s",
    async (_case, second, reason) => {
      const { service, generateStructured } = serviceWith({
        answers: [edited(`${STATEMENT}\n  AND Cost > 1`), second],
        descriptions: [
          { valid: false, issues: [UNKNOWN_COLUMN] },
          { valid: false, issues: [UNKNOWN_FUNCTION] },
        ],
      });

      await expect(service.rewrite(INPUT)).resolves.toEqual({
        outcome: "refused",
        issues: [reason],
      });
      expect(generateStructured).toHaveBeenCalledTimes(2);
    },
  );

  /** @scenario "A request the statement already answers, or none can, changes nothing" */
  it.each([
    ["it says so", { change: "already_asked", query: "" }, "already_asked"],
    ["the statement comes back", edited(`${STATEMENT.replaceAll("\n", " ")};`), "already_asked"],
    ["none can", { change: "not_possible", query: STATEMENT }, "not_possible"],
  ])("answers unchanged when %s", async (_case, answer, reason) => {
    const { service, described } = serviceWith({ answers: [answer] });

    await expect(service.rewrite(INPUT)).resolves.toEqual({ outcome: "unchanged", reason });
    expect(described).toEqual([]);
  });

  /** @scenario "Spacing inside quoted text is part of what a statement asks" */
  it("answers a statement that only changes the spacing of a quoted value", async () => {
    const spaced = STATEMENT.replace("'chat'", "'chat  bot'");
    const { service } = serviceWith({
      answers: [edited(STATEMENT.replace("'chat'", "'chat bot'"))],
    });

    await expect(service.rewrite({ ...INPUT, query: spaced })).resolves.toEqual({
      outcome: "rewritten",
      query: STATEMENT.replace("'chat'", "'chat bot'"),
    });
  });

  /** @scenario "Langy reads the project's own names" */
  it("lists the project's names and only the columns it may read", async () => {
    const { service, asked } = serviceWith({ answers: [edited(REWRITTEN)] });

    await service.rewrite({
      ...INPUT,
      spanNames: ["transfer_to_human"],
      metadataKeys: ["plan"],
    });

    const system = asked[0]?.system ?? "";
    for (const name of ['"transfer_to_human"', '"plan"', 'monitor_refunds "Refund promised"']) {
      expect(system).toContain(name);
    }
    expect(system).toContain("TraceName String: The TraceName.");
    expect(system).toContain("conversation(ConversationId): Every turn as text.");
    expect(system).not.toContain("SecretColumn");
    expect(system).not.toContain("invoices");
  });

  /** @scenario "A model failure while editing with Langy is an AI call failure" */
  it.each([
    ["times out", new DOMException("The operation timed out", "TimeoutError"), true],
    [
      "is down",
      libraryError({ name: "AI_APICallError", message: "connection reset", isRetryable: true }),
      true,
    ],
    [
      "refuses",
      libraryError({ name: "AI_APICallError", message: "invalid request", isRetryable: false }),
      false,
    ],
    ["answers outside the schema", { change: "edited", query: " " }, false],
    [
      "answers what the library cannot read",
      libraryError({ name: "AI_NoObjectGeneratedError", message: "No object generated" }),
      false,
    ],
  ])("refuses with ai_call_failed when the model %s", async (_case, answer, retryable) => {
    const { service } = serviceWith({ answers: [answer] });

    await expect(service.rewrite(INPUT)).rejects.toMatchObject({
      code: "ai_call_failed",
      retryable,
      meta: { featureKey: "monitor.rewrite_query", featureDisplayName: "Edit with Langy" },
    });
  });

  /** @scenario "A model failure while editing with Langy is an AI call failure" */
  it("passes on that the project has no model", async () => {
    const unset = new ModelNotConfiguredError({
      featureKey: "monitor.rewrite_query",
      role: "FAST",
      featureDisplayName: "Edit with Langy",
      projectId: "project-1",
    });
    const { service } = serviceWith({ answers: [unset] });

    await expect(service.rewrite(INPUT)).rejects.toBe(unset);
  });

  /** @scenario "A failure of LangWatch's own while editing with Langy is not blamed on the model" */
  it("passes an infrastructure failure through as it is", async () => {
    const outage = new Error("Can't reach database server");
    const { service, generateStructured } = serviceWith({
      findEvaluations: () => Promise.reject(outage),
    });

    await expect(service.rewrite(INPUT)).rejects.toBe(outage);
    expect(generateStructured).not.toHaveBeenCalled();
  });

  /** @scenario "Edit with Langy is refused without the online evaluations editor" */
  it("refuses with the editor flag off and never calls the model", async () => {
    const { service, generateStructured } = serviceWith({ enabled: false });

    await expect(service.rewrite(INPUT)).resolves.toMatchObject({
      outcome: "refused",
      issues: [{ field: "query", code: "query_fields_unavailable" }],
    });
    expect(generateStructured).not.toHaveBeenCalled();
  });
});

describe("isSameStatement()", () => {
  /** @scenario "Spacing inside quoted text is part of what a statement asks" */
  it.each([
    ["line breaks alone", "SELECT a\nFROM traces;", "SELECT a  FROM traces", true],
    ["a value's spacing", "WHERE a = 'x  y'", "WHERE a = 'x y'", false],
    [
      "a value's spacing after an escaped quote",
      "WHERE a = 'it\\'s  y'",
      "WHERE a = 'it\\'s y'",
      false,
    ],
    ["a quoted name's spacing", 'SELECT "x  y"', 'SELECT "x y"', false],
    ["a condition a comment swallows", "WHERE a -- b\nAND c", "WHERE a -- b AND c", false],
  ])("compares %s", (_case, left, right, isSame) => {
    expect(isSameStatement(left, right)).toBe(isSame);
  });
});

describe("rewrittenItemOf()", () => {
  /** @scenario "A batch is read as the view its own FROM names" */
  it.each([
    ["traces", "SELECT TraceId FROM traces WHERE CapturedInput = 'from conversations'", "trace"],
    [
      "traces with a nested query",
      "SELECT TraceId FROM traces WHERE TraceId IN (SELECT TraceId FROM conversations)",
      "trace",
    ],
    ["traces under a comment", "-- from conversations\nSELECT TraceId FROM traces", "trace"],
    ["conversations", "SELECT TraceId, ConversationId\nFROM conversations", "conversation"],
  ] as const)("reads a batch over %s", (_view, query, item) => {
    expect(rewrittenItemOf({ level: "batch", query })).toBe(item);
  });
});

describe("queryRewriteSystemPrompt()", () => {
  const names = { spanNames: [], metadataKeys: [], evaluations: [] };
  const promptAt = (level: MonitorQueryLevel, item: "trace" | "conversation") =>
    queryRewriteSystemPrompt({ level, item, schema: SCHEMA, names });

  /** @scenario "The instructions say which JSON fields to answer with" */
  it("names the two fields and what each level keeps", () => {
    const trace = promptAt("trace", "trace");
    const conversation = promptAt("conversation", "conversation");
    const batch = promptAt("batch", "conversation");

    for (const prompt of [trace, conversation, batch]) {
      expect(prompt).toContain("JSON object with two text fields, both required: change and query");
    }
    expect(trace).toContain("reads FROM traces and selects TraceId");
    expect(conversation).toContain("selects TraceId and ConversationId");
    expect(conversation).not.toContain("dashboard_context_period_start");
    expect(batch).toContain("LastTraceAt >= {dashboard_context_period_start:DateTime64(3)}");
  });
});
