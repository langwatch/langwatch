/** @see specs/mcp-server/monitor-tools.feature */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../langwatch-api.ts", async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
  return { ...actual, makeRequest: vi.fn() };
});

vi.mock("../config.ts", async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
  return { ...actual, requireApiKey: vi.fn(() => "test-key") };
});

import { createMcpServer } from "../create-mcp-server.ts";
import { LangWatchApiError, makeRequest } from "../langwatch-api.ts";

type Body = Record<string, unknown>;

const DEFAULT_END = { onEndedAttribute: true, alsoEndsWhen: null, quietMinutes: 30 };
const DEFAULT_QUERY = "SELECT TraceId, CapturedInput AS input FROM traces WHERE Origin = ''";
const OWN_QUERY =
  "SELECT TraceId, ConversationId, conversation(ConversationId) AS conversation FROM conversations WHERE TraceCount > 3";

const defaults = (fields: Body = {}, evaluator: Body = {}) => ({
  level: "trace",
  isAvailable: true,
  query: DEFAULT_QUERY,
  variables: ["input"],
  endRule: DEFAULT_END,
  evaluator: {
    checkType: "langevals/llm_boolean",
    variables: ["input"],
    needsAll: true,
    missingVariables: [],
    engine: { kind: "llm_judge", model: "openai/gpt-5-mini" },
    ...evaluator,
  },
  ...fields,
});

const saved = (fields: Body) => ({
  id: "monitor_1",
  name: "Helpful",
  checkType: "langevals/llm_boolean",
  enabled: true,
  executionMode: "ON_MESSAGE",
  sample: 1,
  level: "trace",
  ...fields,
});

let answers: Record<string, (body: Body) => unknown>;
let sent: { route: string; path: string; body: Body }[];
let client: Client;

beforeEach(async () => {
  sent = [];
  answers = {
    "GET /api/v1/monitors/defaults": () => defaults(),
    "POST /api/v1/monitors/describe-query": () => ({
      valid: true,
      matchPlan: { variables: [{ name: "input" }] },
    }),
    "POST /api/v1/monitors/estimate": () => ({
      valid: true,
      window: { days: 7 },
      traces: { perDay: 700, isAtLeast: false },
      matched: { perDay: 200, isAtLeast: true },
      matchedUnit: "conversation",
      calls: { perDay: 100, isAtLeast: false },
      costPerDayUsd: 0.1,
    }),
    "POST /api/v1/monitors": (body) =>
      saved({ ...body, ...(body.level === "conversation" ? { level: "thread" } : {}) }),
    "GET /api/v1/monitors/monitor_1": () => saved({}),
    "PATCH /api/v1/monitors/monitor_1": saved,
    "POST /api/v1/evaluators": (body) => ({ id: "evaluator_1", slug: "e", ...body }),
  };
  vi.mocked(makeRequest).mockImplementation(async (method, path, body) => {
    const route = `${method} ${path.split("?")[0]}`;
    sent.push({ route, path, body: (body ?? {}) as Body });
    const answer = answers[route];
    if (!answer) throw new LangWatchApiError(`no answer for ${route}`, 404, "", {});
    return answer((body ?? {}) as Body);
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await createMcpServer().connect(serverTransport);
  client = new Client({ name: "monitor-test", version: "0.0.0" });
  await client.connect(clientTransport);
});

afterEach(async () => {
  await client.close();
});

const bodyOf = (route: string) => sent.find((request) => request.route === route)?.body;
const created = () => bodyOf("POST /api/v1/monitors");

const call = async (name: string, args: Body) => {
  const result = await client.callTool({ name, arguments: args });
  const text = (result.content as { text?: string }[]).map((part) => part.text ?? "").join("");
  return { text, isError: result.isError === true };
};

const create = (args: Body = {}) =>
  call("platform_create_monitor", { name: "Helpful", evaluatorId: "evaluator_1", ...args });

describe("platform_create_monitor", () => {
  describe("when no query is given", () => {
    /** @scenario Agent creates an online evaluation without a query */
    it("saves the default query and says what it judges", async () => {
      const { text } = await create();

      expect(created()).toMatchObject({
        checkType: "langevals/llm_boolean",
        evaluatorId: "evaluator_1",
        query: DEFAULT_QUERY,
      });
      expect(created()).not.toHaveProperty("endRule");
      expect(text).toContain("application traffic only");
      expect(text).toContain("platform_create_trigger");
      expect(text).toContain("EvaluatorId = 'monitor_1' AND Passed = 0");
    });

    /** @scenario Agent creates one the default query does not fit */
    it.each([undefined, "trace", "thread"])("creates as before at level %s", async (level) => {
      answers["GET /api/v1/monitors/defaults"] = () =>
        defaults({}, { missingVariables: ["contexts"] });

      const { text, isError } = await create({ level });

      expect(isError).toBe(false);
      expect(created()).not.toHaveProperty("query");
      expect(created()).not.toHaveProperty("endRule");
      expect(text).toContain("every trace");
      expect(text).toContain("{{contexts}}");
    });

    /** @scenario Agent creates one the default query does not fit */
    it("refuses at conversation level, naming the missing name", async () => {
      answers["GET /api/v1/monitors/defaults"] = () =>
        defaults({}, { missingVariables: ["topic"] });

      const { text, isError } = await create({ level: "conversation" });

      expect(isError).toBe(true);
      expect(text).toContain("{{topic}}");
      expect(text).toContain("platform_check_monitor_query");
      expect(created()).toBeUndefined();
    });

    it("creates with the given check type on an older LangWatch", async () => {
      answers["GET /api/v1/monitors/defaults"] = () => {
        throw new LangWatchApiError("Not found", 404, "", { code: "monitor_not_found" });
      };

      expect((await create()).isError).toBe(true);
      expect((await create({ checkType: "ragas/faithfulness" })).isError).toBe(false);
      expect(created()).toMatchObject({ checkType: "ragas/faithfulness" });
    });

    it("gives a guardrail no query", async () => {
      await create({ executionMode: "AS_GUARDRAIL" });

      expect(created()).not.toHaveProperty("query");
    });

    /** @scenario The default query cannot be read */
    it("creates nothing when the defaults fail", async () => {
      answers["GET /api/v1/monitors/defaults"] = () => {
        throw new LangWatchApiError("LangWatch API error 500: Internal", 500, "", {});
      };

      const { text, isError } = await create();

      expect(isError).toBe(true);
      expect(text).toContain("500");
      expect(created()).toBeUndefined();
    });
  });

  describe("when a conversation query is given", () => {
    /** @scenario Agent creates one at conversation level with a query */
    it("saves it with the cap and the default end rule", async () => {
      const { text } = await create({
        level: "conversation",
        query: OWN_QUERY,
        dailyCapUsd: 2,
        sample: 0.5,
      });

      expect(created()).toMatchObject({
        level: "conversation",
        query: OWN_QUERY,
        endRule: DEFAULT_END,
        dailyCapUsd: 2,
        sample: 0.5,
      });
      expect(text).toContain("- Level: conversation");
      expect(text).toContain("simulations and tests included");
      expect(text).toContain(OWN_QUERY);
    });
  });

  describe("when the level is batch", () => {
    /** @scenario Agent creates a batch without a schedule */
    it("refuses without a schedule and gives an example", async () => {
      const { text, isError } = await create({ level: "batch" });

      expect(isError).toBe(true);
      expect(text).toContain('"cron": "0 9 * * 1"');
      expect(created()).toBeUndefined();
    });

    it("sends the schedule, in UTC unless it says otherwise", async () => {
      await create({ level: "batch", schedule: { cron: "0 9 * * 1" } });

      expect(created()).toMatchObject({
        query: DEFAULT_QUERY,
        schedule: { cron: "0 9 * * 1", timezone: "UTC" },
      });
    });
  });
});

describe("platform_update_monitor", () => {
  /** @scenario Agent changes the query of an online evaluation */
  it("sends only what changes", async () => {
    await call("platform_update_monitor", { id: "monitor_1", dailyCapUsd: null });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.body).toEqual({ dailyCapUsd: null });

    sent = [];
    const { text } = await call("platform_update_monitor", { id: "monitor_1", query: OWN_QUERY });
    expect(sent.map((request) => request.route)).toEqual([
      "GET /api/v1/monitors/monitor_1",
      "PATCH /api/v1/monitors/monitor_1",
    ]);
    expect(bodyOf("PATCH /api/v1/monitors/monitor_1")).toEqual({ query: OWN_QUERY });
    expect(text).toContain(OWN_QUERY);
  });

  /** @scenario Agent changes the query of a conversation that never ends */
  it.each([
    ["conversation", {}, { endRule: DEFAULT_END }],
    ["thread", { endRule: null, threadIdleTimeout: null }, { endRule: DEFAULT_END }],
    ["thread", { threadIdleTimeout: 600 }, {}],
    ["conversation", { endRule: { ...DEFAULT_END, quietMinutes: 5 } }, {}],
  ])("sends a new query to a saved %s with %j", async (level, fields, added) => {
    answers["GET /api/v1/monitors/monitor_1"] = () => saved({ level, ...fields });

    await call("platform_update_monitor", { id: "monitor_1", query: OWN_QUERY });

    expect(bodyOf("PATCH /api/v1/monitors/monitor_1")).toEqual({ query: OWN_QUERY, ...added });
  });

  /** @scenario Agent changes the query with a key that may not view evaluations */
  it.each([{ code: "permission_denied" }, {}])(
    "names evaluations:view when the monitor cannot be read: %j",
    async (options) => {
      answers["GET /api/v1/monitors/monitor_1"] = () => {
        throw new LangWatchApiError("Forbidden", 403, "", options);
      };

      const { isError, text } = await call("platform_update_monitor", {
        id: "monitor_1",
        query: OWN_QUERY,
      });

      expect(isError).toBe(true);
      expect(text).toContain("evaluations:view");
      expect(bodyOf("PATCH /api/v1/monitors/monitor_1")).toBeUndefined();
    },
  );

  /** @scenario Agent sends a whole end rule with a query */
  it("reads no defaults when the end rule is sent", async () => {
    answers["GET /api/v1/monitors/monitor_1"] = () => saved({ level: "conversation" });
    const change = { query: OWN_QUERY, endRule: DEFAULT_END };

    await call("platform_update_monitor", { id: "monitor_1", ...change });

    expect(bodyOf("GET /api/v1/monitors/defaults")).toBeUndefined();
    expect(bodyOf("PATCH /api/v1/monitors/monitor_1")).toEqual(change);
  });

  /** @scenario Agent moves to an evaluator whose check type cannot be read */
  it("refuses another evaluator without a check type, and takes checkType", async () => {
    answers["GET /api/v1/monitors/defaults"] = () => {
      throw new LangWatchApiError("Forbidden", 403, "", { code: "permission_denied" });
    };
    const move = { id: "monitor_1", evaluatorId: "evaluator_2" };

    const { isError, text } = await call("platform_update_monitor", move);
    expect(isError).toBe(true);
    expect(text).toContain("checkType");
    expect(bodyOf("PATCH /api/v1/monitors/monitor_1")).toBeUndefined();

    await call("platform_update_monitor", { ...move, checkType: "ragas/faithfulness" });
    expect(bodyOf("PATCH /api/v1/monitors/monitor_1")).toEqual({
      evaluatorId: "evaluator_2",
      checkType: "ragas/faithfulness",
    });
  });

  it("reads the check type of another evaluator, and the end rule of a new level", async () => {
    await call("platform_update_monitor", {
      id: "monitor_1",
      evaluatorId: "evaluator_2",
      level: "conversation",
      query: OWN_QUERY,
    });

    expect(bodyOf("PATCH /api/v1/monitors/monitor_1")).toEqual({
      evaluatorId: "evaluator_2",
      checkType: "langevals/llm_boolean",
      level: "conversation",
      query: OWN_QUERY,
      endRule: DEFAULT_END,
    });
  });
});

describe("platform_update_monitor to another level", () => {
  const WEEKLY = { cron: "0 9 * * 1", timezone: "UTC" };

  /** @scenario Agent moves an online evaluation to another level */
  it.each([
    ["keeps a saved end rule", { endRule: DEFAULT_END }, { level: "conversation" }, {}],
    ["clears the end rule", { endRule: DEFAULT_END }, { level: "trace" }, { endRule: null }],
    ["clears the schedule", { schedule: WEEKLY }, { level: "trace" }, { schedule: null }],
    [
      "gives a conversation its end rule",
      { schedule: WEEKLY },
      { level: "conversation" },
      { schedule: null, endRule: DEFAULT_END },
    ],
    [
      "sends an explicit null",
      { endRule: DEFAULT_END },
      { endRule: null, schedule: null },
      { endRule: null, schedule: null },
    ],
  ])("%s", async (_case, fields, args, changed) => {
    answers["GET /api/v1/monitors/monitor_1"] = () => saved({ query: OWN_QUERY, ...fields });

    const { isError } = await call("platform_update_monitor", { id: "monitor_1", ...args });

    expect(isError).toBe(false);
    expect(bodyOf("PATCH /api/v1/monitors/monitor_1")).toEqual({ ...args, ...changed });
  });
});

describe("platform_check_monitor_query", () => {
  const check = (args: Body) => call("platform_check_monitor_query", args);

  /** @scenario Agent checks a query before saving it */
  it("answers the variables, the counts and the cost, and saves nothing", async () => {
    const { text, isError } = await check({
      level: "conversation",
      query: OWN_QUERY,
      evaluatorId: "evaluator_1",
      sample: 0.5,
    });

    expect(isError).toBe(false);
    expect(text).toContain("The query can be saved.");
    expect(text).toContain("{{input}}");
    expect(text).toContain("at least 200 a day (conversations)");
    expect(text).toContain("about 100 a day");
    expect(text).toContain("about 0.10 USD a day");
    expect(bodyOf("POST /api/v1/monitors/estimate")).toEqual({
      level: "conversation",
      query: OWN_QUERY,
      sample: 0.5,
      engine: { kind: "llm_judge", model: "openai/gpt-5-mini" },
    });
    expect(created()).toBeUndefined();
  });

  /** @scenario Agent checks a query before saving it */
  it("counts over the window what matches less than once a day, and says a cost is unknown", async () => {
    answers["POST /api/v1/monitors/estimate"] = () => ({
      valid: true,
      window: { days: 7 },
      traces: { perDay: 50, isAtLeast: false },
      matched: { perDay: 3 / 7, isAtLeast: false },
      calls: { perDay: 0, isAtLeast: false },
      costPerDayUsd: null,
    });

    const { text } = await check({ query: DEFAULT_QUERY, evaluatorId: "evaluator_1" });

    expect(text).toContain("- Matched: about 3 in 7 days, counted over");
    expect(text).toContain("- Traces in the project: about 50 a day");
    expect(text).toContain("- Model calls: none in 7 days");
    expect(text).toMatch(/^- Cost: unknown$/m);
  });

  /** @scenario Agent checks a query before saving it */
  it("names the day and the unit counted, and never answers a small cost as 0.00", async () => {
    const none = { perDay: 0, isAtLeast: false };
    const counted = { valid: true, traces: none, matched: none, calls: none };
    answers["POST /api/v1/monitors/estimate"] = () => ({
      ...counted,
      window: { days: 7 },
      matchedUnit: "conversation",
      costPerDayUsd: 0.004,
    });
    const batch = await check({ level: "batch", evaluatorId: "evaluator_1" });
    answers["POST /api/v1/monitors/estimate"] = () => ({
      ...counted,
      window: { days: 1 },
      matchedUnit: "trace",
      costPerDayUsd: 0,
    });
    const busy = await check({ evaluatorId: "evaluator_1" });

    expect(batch.text).toContain("- Matched: none in 7 days (conversations)");
    expect(batch.text).toContain("- Traces in the project: none in the last day");
    expect(batch.text).toContain("- Cost: under 0.01 USD a day");
    expect(busy.text).toContain(
      "- Matched: none in the last day (traces), counted over the last day",
    );
    expect(busy.text).toContain("- Cost: about 0.00 USD a day");
  });

  it("checks the default query when none is given", async () => {
    const { text } = await check({ level: "batch" });

    expect(bodyOf("POST /api/v1/monitors/describe-query")).toMatchObject({
      level: "batch",
      query: DEFAULT_QUERY,
      schedule: { timezone: "UTC" },
    });
    expect(text).toContain(DEFAULT_QUERY);
  });

  /** @scenario Agent checks a query with an evaluator that calls no model */
  it.each(["code", "query"])("names no model calls for a %s evaluator", async (kind) => {
    answers["GET /api/v1/monitors/defaults"] = () => defaults({}, { engine: { kind } });

    const { text } = await check({ query: DEFAULT_QUERY, evaluatorId: "evaluator_1" });

    expect(text).not.toContain("Model calls");
    expect(text).toContain("- Cost: about 0.10 USD a day");
  });

  /** @scenario Agent checks a query that cannot be saved */
  it("names each issue and where it is, without counting", async () => {
    answers["POST /api/v1/monitors/describe-query"] = () => ({
      valid: false,
      issues: [
        {
          field: "query",
          code: "syntax",
          message: "Unknown column Foo",
          at: { line: 1, column: 8 },
        },
      ],
    });

    const { text, isError } = await check({ query: "SELECT Foo FROM traces" });

    expect(isError).toBe(true);
    expect(text).toContain("- query: Unknown column Foo (line 1, column 8)");
    expect(bodyOf("POST /api/v1/monitors/estimate")).toBeUndefined();
  });

  /** @scenario Agent checks a query the evaluator cannot read */
  it("names what the evaluator reads and the query does not select", async () => {
    answers["GET /api/v1/monitors/defaults"] = () =>
      defaults({}, { variables: ["input", "topic"] });

    const { text } = await check({ query: DEFAULT_QUERY, evaluatorId: "evaluator_1" });

    expect(text).toContain("the evaluator reads {{topic}}, which it does not select");
  });
});

describe("platform_create_evaluator", () => {
  /** @scenario Agent creates an evaluator with the answers that fail */
  it("sends failOn", async () => {
    await call("platform_create_evaluator", {
      name: "Rude",
      config: { evaluatorType: "langevals/llm_category" },
      failOn: ["rude"],
    });

    expect(bodyOf("POST /api/v1/evaluators")).toMatchObject({ failOn: ["rude"] });
  });
});

/** OpenAI models shut down by 14 January 2027. */
const SHUT_DOWN_MODEL =
  /\b(?:gpt-5(?:-mini|-nano)?|o3|gpt-4o(?:-mini)?|gpt-4\.1(?:-mini|-nano)?)(?![\w.-])/;

describe("the evaluator label of the monitor tools", () => {
  /** @scenario The tools say what an evaluator label takes */
  it("offers null on the update only", async () => {
    const { tools } = await client.listTools();
    const labelOf = (name: string) =>
      JSON.stringify(
        tools.find((tool) => tool.name === name)?.inputSchema.properties?.evaluatorLabel,
      );

    expect(labelOf("platform_create_monitor")).toContain("Left out runs the latest");
    expect(labelOf("platform_create_monitor")).not.toContain("null");
    expect(labelOf("platform_update_monitor")).toContain("null runs the latest");
  });
});

describe("the tools' examples", () => {
  /** @scenario The tools' examples name models that still answer */
  it("name no model its provider shut down", async () => {
    const { tools } = await client.listTools();

    const outdated = tools
      .filter((tool) => SHUT_DOWN_MODEL.test(JSON.stringify(tool)))
      .map((tool) => tool.name);

    expect(tools.length).toBeGreaterThan(0);
    expect(outdated).toEqual([]);
  });
});

const TOTALS = {
  runs: 10,
  errors: 2,
  skipped: 1,
  passed: 6,
  passCount: 10,
  passRate: 0.6,
  scoreCount: 0,
  meanScore: null,
  labels: [],
  costUsd: 0.42,
};
const RESULTS_ROUTE = "GET /api/v1/monitors/monitor_1/results";
const results = (args: Body = {}) =>
  call("platform_get_monitor_results", { id: "monitor_1", ...args });

describe("platform_get_monitor_results", () => {
  /** @scenario Agent reads what an online evaluation answered */
  it("answers the last 7 days and names the call that lists the failures", async () => {
    answers[RESULTS_ROUTE] = () => ({
      metric: "pass_rate",
      totals: TOTALS,
      versions: [
        { version: 1, totals: { ...TOTALS, runs: 4, passRate: 0.25 } },
        { version: 2, totals: { ...TOTALS, runs: 6, passRate: 0.8 } },
      ],
      failureReasons: [{ status: "error", message: "The model timed out.", count: 2 }],
    });

    const { text, isError } = await results();

    expect(isError).toBe(false);
    expect(sent[0]?.path).toContain("days=7");
    expect(text).toContain("60% passed (6 of 10)");
    expect(text).toContain("10 judged, 2 errors, 1 skipped");
    expect(text).toContain("0.42 USD");
    expect(text).toContain("Version 2: 80% passed");
    expect(text).toContain("Error, 2 times: The model timed out.");
    expect(text).toContain('view "latest", failed true');
  });

  /** @scenario Agent reads results with a key that hides content and cost */
  it("says what the key hides and why", async () => {
    answers[RESULTS_ROUTE] = () => ({
      metric: "pass_rate",
      totals: { ...TOTALS, costUsd: null },
      versions: [],
      contentHidden: true,
      costHidden: true,
    });

    const { text } = await results();

    expect(text).toContain("10 judged");
    expect(text).toContain("this API key lacks cost:view");
    expect(text).toContain("hides captured content from this API key");
  });

  /** @scenario Agent lists the results that failed */
  it("asks for the failed ones and names each trace", async () => {
    answers["GET /api/v1/monitors/monitor_1/results/latest"] = () => ({
      results: [
        {
          traceId: "trace_1",
          traceName: "Reschedule",
          occurredAt: 1_766_100_000_000,
          status: "processed",
          passed: false,
          score: null,
          label: null,
          details: "Never confirmed the new date.",
        },
      ],
    });

    const { text } = await results({ view: "latest", failed: true, limit: 5 });

    expect(sent[0]?.path).toContain("limit=5&failed=true");
    expect(text).toContain("fail, trace trace_1 (Reschedule)");
    expect(text).toContain("Never confirmed the new date.");
    expect(text).toContain('get_trace with traceId "trace_1"');
  });

  /** @scenario Agent reads the batches and the topics */
  it("lists each period and each topic with its counts", async () => {
    answers["GET /api/v1/monitors/monitor_1/batches"] = () => ({
      batches: [
        {
          periodStart: 1_766_100_000_000,
          periodEnd: 1_766_186_400_000,
          status: "judged",
          matched: 40,
          sent: 40,
          judged: 38,
          capped: 0,
          skipped: 1,
          failed: 1,
          error: null,
        },
      ],
    });
    answers["GET /api/v1/monitors/monitor_1/topics"] = () => ({
      totalItems: 20,
      topics: [
        {
          name: "Refunds",
          items: 15,
          share: 0.75,
          resolved: { share: 0.4, passed: 4, judged: 10 },
        },
      ],
      outcome: { monitorId: "monitor_2", name: "Solved" },
      outcomes: [{ monitorId: "monitor_2", name: "Solved" }],
    });

    const batches = await results({ view: "batches" });
    const topics = await results({ view: "topics", outcomeMonitorId: "monitor_2" });

    expect(batches.text).toContain("40 matched, 38 of 40 judged, 1 skipped, 1 failed");
    expect(topics.text).toContain("Refunds: 15 items, 75%, 40% resolved (4 of 10)");
    expect(topics.text).toContain("Solved (id: monitor_2)");
  });

  /** @scenario Agent reads topics by an outcome that judged none of the items */
  it("refuses it and names the ids that can be sent", async () => {
    answers["GET /api/v1/monitors/monitor_1/topics"] = () => ({
      totalItems: 1,
      topics: [{ name: "Refunds", items: 1, share: 1, resolved: null }],
      outcome: { monitorId: "monitor_2", name: "Solved" },
      outcomes: [{ monitorId: "monitor_2", name: "Solved" }],
    });

    const { text, isError } = await results({ view: "topics", outcomeMonitorId: "Solvd" });

    expect(isError).toBe(true);
    expect(text).toContain("Send one of these ids: monitor_2 (Solved)");
  });

  /** @scenario Agent reads the batches with a key that hides content */
  it("says a failed batch's error text is hidden", async () => {
    const counts = { matched: 4, sent: 1, judged: 0, capped: 0, skipped: 0, failed: 0 };
    const period = { periodStart: 1_766_100_000_000, periodEnd: 1_766_186_400_000 };
    answers["GET /api/v1/monitors/monitor_1/batches"] = () => ({
      batches: [{ ...period, ...counts, status: "failed", error: null }],
      contentHidden: true,
    });

    const { text } = await results({ view: "batches" });

    expect(text).toContain("hides captured content from this API key");
  });

  /** @scenario Agent reads results with a parameter the view does not take */
  it("refuses a parameter the view would ignore", async () => {
    const { text, isError } = await results({ view: "batches", days: 7 });

    expect(isError).toBe(true);
    expect(text).toContain("days is only for view overview or latest or topics");
    expect(sent).toEqual([]);
  });
});

const SPENT = {
  limitUsd: 0.5,
  totalCostUsd: 0.0008,
  judgeCalls: 2,
  unknownCostCalls: 0,
  stoppedAtLimit: false,
  hasLateCosts: false,
};
const VERDICT = {
  traceId: "trace_1",
  status: "processed",
  passed: false,
  score: null,
  label: null,
  details: "The customer is angry.",
  costUsd: 0.0004,
};

describe("platform_preview_monitor", () => {
  /** @scenario Agent previews the traces an online evaluation picks */
  it("lists each trace with its variables and names the test to run next", async () => {
    answers["POST /api/v1/monitors/preview-traces"] = () => ({
      traces: [{ traceId: "trace_1", variables: { input: "Where is my order?" } }],
      hasMore: true,
      cutToDays: null,
    });

    const { text } = await call("platform_preview_monitor", { monitorId: "monitor_1", days: 3 });

    expect(bodyOf("POST /api/v1/monitors/preview-traces")).toEqual({
      monitorId: "monitor_1",
      window: { days: 3 },
    });
    expect(text).toContain("trace trace_1");
    expect(text).toContain("input: Where is my order?");
    expect(text).toContain("More traces match");
    expect(text).toContain("platform_test_monitor");
  });

  /** @scenario Agent previews with conditions no checked match meets */
  it("says how many matches were checked, not that the query matched nothing", async () => {
    answers["POST /api/v1/monitors/preview-traces"] = () => ({
      traces: [],
      hasMore: true,
      checkedMatches: 200,
      cutToDays: null,
    });

    const { text } = await call("platform_preview_monitor", { monitorId: "monitor_1" });

    expect(text).toContain("None of the newest 200 traces the query matches met the conditions");
    expect(text).not.toContain("matched no trace");
  });
});

describe("platform_test_monitor", () => {
  const TEST = "POST /api/v1/monitors/test";

  /** @scenario Agent tests an online evaluation under a spending limit */
  it("sends the limit and answers the verdicts and the cost", async () => {
    answers[TEST] = () => ({ traces: [VERDICT], ...SPENT });

    const { text } = await call("platform_test_monitor", {
      query: OWN_QUERY,
      level: "conversation",
      evaluatorId: "evaluator_1",
      limitUsd: 0.5,
    });

    expect(bodyOf(TEST)).toEqual({
      query: OWN_QUERY,
      level: "conversation",
      evaluatorId: "evaluator_1",
      limitUsd: 0.5,
    });
    expect(text).toContain("fail, trace trace_1: The customer is angry.");
    expect(text).toContain("Cost: 0.0008 USD (2 judge calls, limit 0.5 USD)");
  });

  /** @scenario Agent tests an evaluator whose cost cannot be read */
  it("says the cost is unknown, not zero, and what the limit cannot stop", async () => {
    answers[TEST] = () => ({
      traces: [{ ...VERDICT, costUsd: null }],
      ...SPENT,
      totalCostUsd: null,
      unknownCostCalls: 2,
    });

    const { text } = await call("platform_test_monitor", { monitorId: "monitor_1", limitUsd: 0.5 });

    expect(text).toContain("Cost: unknown");
    expect(text).toContain("2 of 2 calls answered no cost");
    expect(text).toContain("limitUsd cannot stop such calls");
  });

  /** @scenario Agent tests an online evaluation whose last call was still running */
  it("shows the total as a lower bound while a cost is still to come", async () => {
    answers[TEST] = () => ({ traces: [VERDICT], ...SPENT, hasLateCosts: true });

    const { text } = await call("platform_test_monitor", { monitorId: "monitor_1", limitUsd: 0.5 });

    expect(text).toContain("Cost: at least 0.0008 USD");
    expect(text).toContain("Its cost is recorded later");
  });

  /** @scenario Agent tests traces the query no longer matches */
  it("answers what grouping the topics cost when no row came back", async () => {
    answers[TEST] = () => ({ traces: [], ...SPENT });

    const { text } = await call("platform_test_monitor", { monitorId: "monitor_1", limitUsd: 0.5 });

    expect(text).not.toContain("nothing was judged");
    expect(text).toContain("Cost: 0.0008 USD");
  });

  /** @scenario "Agent tests with a key that hides content" */
  it("says the variables hide text, and that the judge did not read it", async () => {
    const hidden = "the variables show no hidden text";
    const trace = { traceId: "trace_1", variables: {} };
    answers["POST /api/v1/monitors/preview-traces"] = () => ({
      traces: [trace],
      hasMore: false,
      cutToDays: null,
      contentHidden: true,
    });
    answers[TEST] = () => ({ traces: [VERDICT], ...SPENT, contentHidden: true });
    answers["POST /api/v1/monitors/backtest/dataset"] = () => ({
      rows: [],
      agreement: { matched: 0, compared: 0 },
      ...SPENT,
      contentHidden: true,
    });
    const paid = { monitorId: "monitor_1", limitUsd: 0.5 };

    const previewed = await call("platform_preview_monitor", { monitorId: "monitor_1" });
    const tested = await call("platform_test_monitor", paid);
    const onDataset = await call("platform_backtest_monitor", {
      ...paid,
      datasetId: "dataset_1",
      columns: { input: "question" },
    });

    expect(previewed.text).toContain(hidden);
    expect(previewed.text).not.toContain("the judge did not read it");
    expect(tested.text).toContain(`${hidden} and the judge did not read it`);
    expect(onDataset.text).not.toContain("hides captured content");
  });

  /** @scenario "Agent previews a query that matches nothing" */
  it("says nothing was judged, and what to change", async () => {
    answers["POST /api/v1/monitors/preview-traces"] = () => ({
      traces: [],
      hasMore: false,
      cutToDays: null,
    });
    answers[TEST] = () => ({ traces: [], ...SPENT, judgeCalls: 0, totalCostUsd: 0 });

    for (const tool of ["platform_preview_monitor", "platform_test_monitor"]) {
      const { text } = await call(tool, { monitorId: "monitor_1" });
      expect(text).toContain("matched no trace in this window, so nothing was judged");
      expect(text).toContain("Raise days");
    }
  });

  /** @scenario Agent stops a paid run */
  it.each([
    ["platform_test_monitor", {}],
    ["platform_backtest_monitor", {}],
    ["platform_backtest_monitor", { datasetId: "dataset_1", columns: { input: "question" } }],
    ["platform_test_evaluator", { evaluatorId: "evaluator_1", rows: [{ variables: {} }] }],
  ])("closes the request of %s when the call is cancelled", async (name, fields) => {
    const stop = new AbortController();
    let closed: Promise<unknown> | undefined;
    vi.mocked(makeRequest).mockImplementation(async (_method, _path, _body, options) => {
      const signal = options?.signal;
      closed = new Promise((resolve) => signal?.addEventListener("abort", resolve));
      stop.abort();
      await closed;
      throw new Error("aborted");
    });

    const args = { monitorId: "monitor_1", limitUsd: 0.5, ...fields };
    const called = client.callTool({ name, arguments: args }, undefined, { signal: stop.signal });

    await expect(called).rejects.toThrow(/abort/i);
    await expect(closed).resolves.toBeDefined();
  });

  /** @scenario The paid tools tell the agent not to repeat a call that was lost */
  it("says a second call is a new paid run", async () => {
    const { tools } = await client.listTools();
    const described = (name: string) => tools.find((tool) => tool.name === name)?.description;

    for (const name of [
      "platform_test_monitor",
      "platform_backtest_monitor",
      "platform_test_evaluator",
    ]) {
      expect(described(name)).toContain("do not call it again on your own");
      expect(described(name)).toContain("a second call is a new paid run");
    }
    expect(described("platform_preview_monitor")).toContain("Runs no judge");
  });
});

describe("platform_backtest_monitor", () => {
  /** @scenario Agent backtests an online evaluation on past traces */
  it("sets each verdict beside the stored one", async () => {
    answers["POST /api/v1/monitors/backtest"] = () => ({
      rows: [
        {
          ...VERDICT,
          previous: { status: "processed", passed: true, score: null, label: null },
          agrees: false,
        },
      ],
      agreement: { matched: 0, compared: 1 },
      ...SPENT,
    });

    const { text } = await call("platform_backtest_monitor", {
      monitorId: "monitor_1",
      limitUsd: 0.5,
    });

    expect(text).toContain("fail (stored: pass), trace trace_1");
    expect(text).toContain("0 of 1 match the stored results");
  });

  /** @scenario Agent backtests a judge on a dataset */
  it("sends the columns and sets each verdict beside the expected answer", async () => {
    answers["POST /api/v1/monitors/backtest/dataset"] = () => ({
      rows: [{ ...VERDICT, rowId: "row_1", expected: "false", agrees: true }],
      agreement: { matched: 1, compared: 1 },
      ...SPENT,
    });
    const dataset = {
      evaluatorId: "evaluator_1",
      datasetId: "dataset_1",
      columns: { input: "question" },
      expectedColumn: "verdict",
      limitUsd: 0.5,
    };

    const { text } = await call("platform_backtest_monitor", dataset);

    expect(bodyOf("POST /api/v1/monitors/backtest/dataset")).toEqual(dataset);
    expect(text).toContain("fail (expected: false), row row_1");
    expect(text).toContain("1 of 1 match the expected answers");
  });

  /** @scenario Agent mixes trace and dataset fields in a backtest */
  it.each([
    [{ datasetId: "dataset_1", columns: { input: "question" }, days: 7 }, "days chooses traces"],
    [
      { datasetId: "dataset_1", columns: { input: "question" }, preconditions: [VIP] },
      "preconditions chooses traces",
    ],
    [{ datasetId: "dataset_1" }, "datasetId needs columns"],
    [{ columns: { input: "question" } }, "need datasetId"],
  ])("refuses %o before any judge call", async (args, message) => {
    const { text, isError } = await call("platform_backtest_monitor", {
      monitorId: "monitor_1",
      ...args,
    });

    expect(isError).toBe(true);
    expect(text).toContain(message);
    expect(sent).toEqual([]);
  });
});

describe("platform_list_monitors", () => {
  /** @scenario Agent lists the online evaluations with their results */
  it("adds the last 7 days to each line when asked", async () => {
    answers["GET /api/v1/monitors"] = () => [saved({})];
    answers["GET /api/v1/monitors/results/summary"] = () => ({
      evaluations: [{ monitorId: "monitor_1", metric: "pass_rate", totals: TOTALS }],
    });

    const plain = await call("platform_list_monitors", {});
    const week = await call("platform_list_monitors", { results: true });

    expect(plain.text).not.toContain("last 7 days");
    expect(week.text).toContain("last 7 days: 60% passed (6 of 10), 10 runs, cost 0.42 USD");
  });
});

describe("platform_test_evaluator", () => {
  /** @scenario Agent tests an evaluator on rows it sends */
  it("sends the rows and answers each verdict, the matches and the cost", async () => {
    answers["POST /api/v1/evaluators/test"] = () => ({
      rows: [{ ...VERDICT, rowId: "1", expected: "true", agrees: false }],
      agreement: { matched: 0, compared: 1 },
      ...SPENT,
    });
    const body = {
      evaluatorId: "evaluator_1",
      rows: [{ variables: { input: "Where is my order?" }, expected: "true" }],
      limitUsd: 0.5,
    };

    const { text } = await call("platform_test_evaluator", body);

    expect(bodyOf("POST /api/v1/evaluators/test")).toEqual(body);
    expect(text).toContain("fail (expected: true), row 1: The customer is angry.");
    expect(text).toContain("0 of 1 match the expected answers");
    expect(text).toContain("Cost: 0.0008 USD (2 judge calls, limit 0.5 USD)");
  });
});

describe("platform_check_trigger_query", () => {
  const CHECK = "POST /api/v1/triggers/check-query";
  const query = "SELECT TraceId FROM evaluations WHERE EvaluatorId = 'monitor_1' AND Passed = 0";

  /** @scenario Agent checks a follow-up query before saving it */
  it("answers the newest traces the query matched", async () => {
    answers[CHECK] = () => ({
      valid: true,
      kind: "AUTOMATION",
      subject: "evaluations",
      selections: [],
      matches: { traceIds: ["trace_1", "trace_2"], hasMore: true },
      matchesUnavailable: null,
    });

    const { text } = await call("platform_check_trigger_query", { query, monitorId: "monitor_1" });

    expect(bodyOf(CHECK)).toEqual({ query, monitorId: "monitor_1" });
    expect(text).toContain("The query can be saved.");
    expect(text).toContain("newest 2 it matched in the last 7 days, of more: trace_1, trace_2");
  });

  /** @scenario Agent checks a query its key may not read */
  it("names the permissions the key lacks", async () => {
    answers[CHECK] = () => ({
      valid: true,
      kind: "AUTOMATION",
      subject: "evaluations",
      selections: [],
      matches: null,
      matchesUnavailable: "permission",
    });

    const { text, isError } = await call("platform_check_trigger_query", { query });

    expect(isError).toBeFalsy();
    expect(text).toContain("needs analytics:view, and evaluations:view");
  });

  /** @scenario Agent checks a follow-up query that cannot be saved */
  it("answers the issues as an error", async () => {
    answers[CHECK] = () => ({
      valid: false,
      issues: [{ code: "PARSE", message: "Expected FROM", at: { line: 1, column: 8 } }],
    });

    const { text, isError } = await call("platform_check_trigger_query", { query });

    expect(isError).toBe(true);
    expect(text).toContain("Expected FROM (line 1, column 8)");
  });
});

const VIP = { field: "metadata.labels", rule: "contains", value: "vip" };

describe("preconditions", () => {
  /** @scenario Agent sets the conditions a match must also meet */
  it("counts, saves and shows them", async () => {
    answers["GET /api/v1/monitors/monitor_1"] = () => saved({ preconditions: [VIP] });

    await call("platform_check_monitor_query", { preconditions: [VIP] });
    const { text } = await create({ preconditions: [VIP] });
    await call("platform_update_monitor", { id: "monitor_1", preconditions: [] });
    const read = await call("platform_get_monitor", { id: "monitor_1" });

    expect(bodyOf("POST /api/v1/monitors/estimate")).toMatchObject({ preconditions: [VIP] });
    expect(created()).toMatchObject({ preconditions: [VIP] });
    expect(bodyOf("PATCH /api/v1/monitors/monitor_1")).toEqual({ preconditions: [] });
    expect(text).toContain('- Only when: metadata.labels contains "vip"');
    expect(read.text).toContain('- Only when: metadata.labels contains "vip"');
  });

  /** @scenario "Agent tests with the conditions a match must also meet" */
  it("sends them with a preview, a test and a backtest, and refuses them at batch level", async () => {
    const tools = [
      { tool: "platform_preview_monitor", path: "preview-traces" },
      { tool: "platform_test_monitor", path: "test" },
      { tool: "platform_backtest_monitor", path: "backtest" },
    ];
    for (const { path } of tools) {
      answers[`POST /api/v1/monitors/${path}`] = () => ({ traces: [], rows: [], ...SPENT });
    }

    for (const { tool, path } of tools) {
      await call(tool, { monitorId: "monitor_1", preconditions: [VIP] });
      expect(bodyOf(`POST /api/v1/monitors/${path}`)).toMatchObject({ preconditions: [VIP] });

      sent.length = 0;
      const refused = await call(tool, { query: "SELECT", level: "batch", preconditions: [VIP] });
      expect(refused.isError).toBe(true);
      expect(refused.text).toContain("Put the condition in the query");
      expect(sent).toEqual([]);
    }
  });

  /** @scenario Agent sets the conditions a match must also meet */
  it("refuses them at batch level", async () => {
    const batch = { level: "batch", schedule: { cron: "0 9 * * 1" }, preconditions: [VIP] };

    answers["GET /api/v1/monitors/monitor_1"] = () => saved({ level: "batch" });
    const change = { id: "monitor_1", preconditions: [VIP] };

    for (const answer of [
      await create(batch),
      await call("platform_check_monitor_query", batch),
      await call("platform_update_monitor", change),
    ]) {
      expect(answer.isError).toBe(true);
      expect(answer.text).toContain("Put the condition in the query");
    }
    expect(created()).toBeUndefined();
    expect(bodyOf("PATCH /api/v1/monitors/monitor_1")).toBeUndefined();
  });

  /** @scenario Agent sets the conditions a match must also meet */
  it("shows a monitor whose saved condition cannot be read", async () => {
    answers["GET /api/v1/monitors/monitor_1"] = () => saved({ preconditions: [null] });

    const { text } = await call("platform_get_monitor", { id: "monitor_1" });

    expect(text).toContain("- Only when: a condition that cannot be read");
  });
});

describe("platform_create_monitor with enabled false", () => {
  /** @scenario Agent creates an online evaluation switched off */
  it("saves it switched off and says how to start it", async () => {
    const { text } = await create({ enabled: false });

    expect(created()).toMatchObject({ enabled: false });
    expect(text).toContain("- Status: disabled");
    expect(text).toContain('platform_update_monitor with id "monitor_1" and enabled true');
  });

  /** @scenario Agent creates an online evaluation switched off */
  it("switches it off on an older LangWatch that started it", async () => {
    answers["POST /api/v1/monitors"] = () => saved({ enabled: true });
    answers["POST /api/v1/monitors/monitor_1/toggle"] = () => ({ enabled: false });

    const { text } = await create({ enabled: false });

    expect(bodyOf("POST /api/v1/monitors/monitor_1/toggle")).toEqual({ enabled: false });
    expect(text).toContain("- Status: disabled");
    expect(text).toContain("it may have judged a few items");
  });

  /** @scenario Agent creates an online evaluation switched off */
  it("keeps the id and how to stop it when switching it off fails", async () => {
    answers["POST /api/v1/monitors"] = () => saved({ enabled: true });

    const { text, isError } = await create({ enabled: false });

    expect(isError).toBe(true);
    expect(text).toContain("(id: monitor_1)");
    expect(text).toContain("it may be running");
    expect(text).toContain('platform_update_monitor with id "monitor_1" and enabled false');
  });
});

describe("the template tools", () => {
  /** @scenario Agent turns a template on */
  it("list the templates with the tool spans, and turn one on", async () => {
    const template = { id: "required-tool-called", name: "Required tool called" };
    answers["GET /api/v1/evaluators/templates"] = () => [
      { ...template, question: "Was it called?", level: "trace", span: { kind: "tool" } },
    ];
    answers["GET /api/v1/monitors/template-span-names"] = () => ({
      names: [{ name: "search_orders", count: 4 }],
    });
    answers["POST /api/v1/monitors/templates/apply"] = () => ({
      created: [{ name: template.name, monitorId: "monitor_9", evaluatorId: "evaluator_9" }],
    });
    const picked = { templateId: template.id, span: "search_orders" };

    const listed = await call("platform_list_monitor_templates", {});
    const applied = await call("platform_apply_monitor_template", picked);

    expect(listed.text).toContain("required-tool-called: Required tool called (trace, needs span)");
    expect(listed.text).toContain("search_orders");
    expect(bodyOf("POST /api/v1/monitors/templates/apply")).toEqual({ templates: [picked] });
    expect(applied.text).toContain("monitor: monitor_9, evaluator: evaluator_9");
    expect(applied.text).toContain("enabled false");
  });

  /** @scenario Agent turns a template on */
  it("lists the templates without the tool spans, and says where to find a missing one", async () => {
    answers["GET /api/v1/evaluators/templates"] = () => [
      { id: "task-resolved", name: "Task resolved", question: "Was it?", level: "conversation" },
    ];
    answers["POST /api/v1/monitors/templates/apply"] = () => {
      throw new LangWatchApiError("Name the span.", 422, "", {
        code: "monitor_template_needs_span",
      });
    };

    const listed = await call("platform_list_monitor_templates", {});
    const applied = await call("platform_apply_monitor_template", { templateId: "tool" });

    expect(listed.text).toContain("task-resolved: Task resolved (conversation)");
    expect(listed.text).toContain("could not be read");
    expect(applied.isError).toBe(true);
    expect(applied.text).toContain("Send span with a tool span name");
  });
});

describe("the evaluator version tools", () => {
  const OLD = {
    id: "evaluator_1",
    name: "Tone",
    config: { evaluatorType: "langevals/llm_boolean", settings: { prompt: "First" } },
    failOn: ["false"],
    decisionAsks: { questions: [{ id: "tone", kind: "boolean", instructions: "Polite?" }] },
    version: 1,
    labels: [{ label: "production", version: 3 }],
  };
  const evaluatorId = OLD.id;
  const RESTORE = "POST /api/v1/evaluators/evaluator_1/versions/1/restore";
  const restore = () => call("platform_restore_evaluator_version", { evaluatorId, version: 1 });

  beforeEach(() => {
    answers["GET /api/v1/evaluators/evaluator_1"] = () => OLD;
    answers["PUT /api/v1/evaluators/evaluator_1"] = () => ({ ...OLD, version: 4 });
    answers[RESTORE] = () => ({
      saved: true,
      restoredVersion: 1,
      evaluator: { ...OLD, version: 4 },
    });
  });

  /** @scenario Agent works with the versions of an evaluator */
  it("list, read, restore and label", async () => {
    answers["GET /api/v1/evaluators/evaluator_1/versions"] = () => ({
      data: [{ version: 3, commitMessage: null, createdAt: "2026-12-01", labels: ["production"] }],
    });
    answers["PUT /api/v1/evaluators/evaluator_1/labels/production"] = (body) => ({
      label: "production",
      ...body,
    });
    const moved = { evaluatorId, label: "production", version: 4 };

    const listed = await call("platform_list_evaluator_versions", { evaluatorId });
    const read = await call("platform_get_evaluator", { idOrSlug: evaluatorId, version: 1 });
    const restored = await restore();
    const labelled = await call("platform_set_evaluator_label", moved);

    expect(listed.text).toContain("- 3 [production] no message");
    expect(sent.some(({ path }) => path.endsWith("/evaluator_1?version=1"))).toBe(true);
    expect(read.text).toContain("**Labels**: production → 3");
    expect(bodyOf(RESTORE)).toEqual({});
    expect(restored.text).toContain("saved again as version 4");
    expect(restored.text).toContain("Labels did not move: production → 3");
    expect(labelled.text).toContain("production now points at version 4");
  });

  /** @scenario "A client says when a restore saved nothing" */
  it("says the evaluator already is that version", async () => {
    answers[RESTORE] = () => ({ saved: false, restoredVersion: 1, evaluator: OLD });

    const { text, isError } = await restore();

    expect(isError).toBe(false);
    expect(text).toContain("already the same as version 1, so nothing was saved");
  });

  /** @scenario "A client stops when the server restored another version" */
  it("fails on another version, and on a LangWatch without the restore", async () => {
    answers[RESTORE] = () => ({ saved: true, restoredVersion: 3, evaluator: OLD });
    const other = await restore();
    delete answers[RESTORE];
    const missing = await restore();

    expect(other.isError && missing.isError).toBe(true);
    expect(other.text).toContain("asked for version 1, but LangWatch restored version 3");
    expect(missing.text).toContain("cannot restore evaluator versions yet, so nothing was saved");
  });

  /** @scenario Agent gives a decision model judge extra questions */
  it("send the extra questions and the message, and show the questions", async () => {
    const { decisionAsks, config } = OLD;
    const change = { decisionAsks, commitMessage: "Ask the tone" };

    await call("platform_create_evaluator", { name: "Tone", config, decisionAsks });
    await call("platform_update_evaluator", { evaluatorId, ...change });
    const read = await call("platform_get_evaluator", { idOrSlug: evaluatorId });

    expect(bodyOf("POST /api/v1/evaluators")).toMatchObject({ decisionAsks });
    expect(bodyOf("PUT /api/v1/evaluators/evaluator_1")).toEqual(change);
    expect(read.text).toContain("## Extra questions and reasons");
  });
});

describe("a cost with no price", () => {
  /** @scenario Agent checks a query before saving it */
  it("gives the platform's reason", async () => {
    const none = { perDay: 0, isAtLeast: false };
    answers["POST /api/v1/monitors/estimate"] = () => ({
      valid: true,
      window: { days: 7 },
      traces: none,
      matched: none,
      calls: none,
      costPerDayUsd: null,
      pricing: { basis: "unpriced", detail: "hosted_off" },
    });

    const { text } = await call("platform_check_monitor_query", { evaluatorId: "evaluator_1" });

    expect(text).toContain("- Cost: unknown, hosted models are off for this organization");
  });
});
