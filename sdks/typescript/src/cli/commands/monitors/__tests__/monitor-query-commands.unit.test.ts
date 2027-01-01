/**
 * The query flags of the monitor commands against a stand-in for the platform's REST answers.
 * @see specs/features/monitor-cli.feature
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../../utils/apiKey", () => ({
  resolveCredentials: vi.fn(async () => ({
    apiKey: "test-key",
    source: "env",
    endpoint: "https://app.langwatch.ai",
  })),
}));

vi.mock("ora", () => ({
  default: () => ({
    start: vi.fn().mockReturnThis(),
    succeed: vi.fn(),
    warn: vi.fn(),
    fail: vi.fn(),
  }),
}));

import { EvaluatorsApiService } from "@/client-sdk/services/evaluators";

import { applyOutputContext, resolveOutputOptions } from "../../../utils/output";
import { applyMonitorTemplateCommand } from "../applyTemplate";
import { checkMonitorQueryCommand } from "../checkQuery";
import { createMonitorCommand } from "../create";
import { getMonitorCommand } from "../get";
import { listMonitorTemplatesCommand } from "../templates";
import { updateMonitorCommand } from "../update";

class ProcessExitError extends Error {}

const DEFAULT_END = { onEndedAttribute: true, alsoEndsWhen: null, quietMinutes: 30 };
const DEFAULT_QUERIES: Record<string, string> = {
  trace:
    "SELECT TraceId, CapturedInput AS input FROM traces WHERE Attributes['langwatch.origin'] = ''",
  conversation: "SELECT TraceId, ConversationId FROM conversations WHERE Origin = ''",
  batch: "SELECT TraceId FROM traces WHERE Attributes['langwatch.origin'] = '' /* window */",
};
const WEEKLY = { cron: "0 9 * * 1", timezone: "UTC" };
const OWN_QUERY = "SELECT TraceId, ConversationId FROM conversations WHERE TraceCount > 3";

interface Answer {
  status?: number;
  body: unknown;
}
type Routes = Record<string, (request: { url: URL; body: Record<string, unknown> }) => Answer>;

const levelOf = (url: URL): string => {
  const level = url.searchParams.get("level") ?? "trace";
  return level === "thread" ? "conversation" : level;
};

const defaultsOf =
  ({ isAvailable = true, missing = [] as string[], needsAll = true } = {}) =>
  ({ url }: { url: URL }): Answer => {
    const level = levelOf(url);
    return {
      body: {
        level,
        isAvailable,
        query: DEFAULT_QUERIES[level],
        variables: ["input"],
        endRule: level === "conversation" ? DEFAULT_END : null,
        evaluator: url.searchParams.has("evaluatorId")
          ? {
              checkType: "langevals/llm_boolean",
              variables: ["input", ...missing],
              needsAll,
              missingVariables: missing,
              engine: { kind: "llm_judge", model: "openai/gpt-5-mini" },
            }
          : null,
      },
    };
  };

const savedMonitor = (fields: Record<string, unknown>) => ({
  id: "monitor_1",
  name: "Helpful",
  slug: "helpful",
  checkType: "langevals/llm_boolean",
  enabled: true,
  executionMode: "ON_MESSAGE",
  sample: 1,
  level: "trace",
  evaluatorId: "evaluator_1",
  ...fields,
});

const VALID = {
  valid: true,
  matchPlan: { mode: "streaming", variables: [{ name: "input" }] },
};
const COUNTED = {
  valid: true,
  window: { days: 7, start: "2026-12-06T00:00:00Z", end: "2026-12-13T00:00:00Z" },
  traces: { perDay: 700, isAtLeast: false },
  matched: { perDay: 200, isAtLeast: false },
  matchedUnit: "trace",
  calls: { perDay: 100, isAtLeast: false },
  costPerCallUsd: 0.001,
  costPerDayUsd: 0.1,
  countedAt: "2026-12-13T00:00:00Z",
  isCached: false,
};

/** Every request sent, answered by the first route its method and path start with. */
const platform = (routes: Routes = {}) => {
  const sent: { route: string; url: URL; body: Record<string, unknown> }[] = [];
  const answers: Routes = {
    "GET /api/v1/monitors/defaults": defaultsOf(),
    "POST /api/v1/monitors/describe-query": () => ({ body: VALID }),
    "POST /api/v1/monitors/estimate": () => ({ body: COUNTED }),
    "GET /api/v1/monitors/monitor_1": () => ({ body: savedMonitor({}) }),
    "PATCH /api/v1/monitors/monitor_1": ({ body }) => ({ body: savedMonitor(body) }),
    "POST /api/v1/monitors": ({ body }) => ({ status: 201, body: savedMonitor(body) }),
    ...routes,
  };
  global.fetch = (async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const route = `${init?.method ?? "GET"} ${url.pathname}`;
    const body = (typeof init?.body === "string" ? JSON.parse(init.body) : {}) as Record<
      string,
      unknown
    >;
    sent.push({ route, url, body });
    const answer = answers[route]?.({ url, body }) ?? { status: 404, body: { code: "not_found" } };
    return new Response(JSON.stringify(answer.body), { status: answer.status ?? 200 });
  }) as typeof fetch;
  const bodyOf = (route: string) => sent.find((request) => request.route === route)?.body;
  return {
    sent,
    created: () => bodyOf("POST /api/v1/monitors"),
    patched: () => bodyOf("PATCH /api/v1/monitors/monitor_1"),
    bodyOf,
  };
};

/** The error document a command that fails prints for a machine. */
const failureOf = async (run: () => Promise<unknown>) => {
  await applyOutputContext(resolveOutputOptions({ output: "json" }, {}));
  await expect(run()).rejects.toThrow(ProcessExitError);
  const doc = JSON.parse(String(vi.mocked(console.log).mock.calls[0]![0])) as {
    error: { code: string; message: string; meta?: { fields?: string[] } };
  };
  await applyOutputContext(resolveOutputOptions({}, {}));
  return doc.error;
};

const dataOf = (result: unknown) => (result as { data: Record<string, unknown> }).data;

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.spyOn(process, "exit").mockImplementation(() => {
    throw new ProcessExitError();
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("createMonitorCommand()", () => {
  const evaluatorId = "evaluator_1";

  describe("when no query is given", () => {
    /** @scenario Create without a query judges application traffic only */
    it("saves the default query, reads the check type and says what it judges", async () => {
      const api = platform();

      const result = await createMonitorCommand("Helpful", { evaluatorId });

      expect(api.created()).toMatchObject({
        checkType: "langevals/llm_boolean",
        level: "trace",
        sample: 1,
        query: DEFAULT_QUERIES.trace,
      });
      expect(api.created()).not.toHaveProperty("endRule");
      expect(dataOf(result).scope).toMatchObject({ kind: "application_traffic" });
    });

    it("keeps --level thread, with the conversation default and its end rule", async () => {
      const api = platform();

      await createMonitorCommand("Helpful", { evaluatorId, level: "thread" });

      expect(api.created()).toMatchObject({
        level: "thread",
        query: DEFAULT_QUERIES.conversation,
        endRule: DEFAULT_END,
      });
    });

    /** @scenario Create without a query keeps working where the default cannot be used */
    it.each([
      ["the project cannot save a query", defaultsOf({ isAvailable: false })],
      ["the evaluator reads another name", defaultsOf({ missing: ["contexts"] })],
      ["the server is older", () => ({ status: 404, body: { code: "monitor_not_found" } })],
      ["the key may not view", () => ({ status: 403, body: { code: "permission_denied" } })],
    ])("creates without a query when %s", async (_why, defaults) => {
      for (const level of [undefined, "trace", "thread"]) {
        const api = platform({ "GET /api/v1/monitors/defaults": defaults });

        const result = await createMonitorCommand("Helpful", {
          checkType: "ragas/faithfulness",
          evaluatorId,
          level,
        });

        expect(api.created()).toEqual({
          name: "Helpful",
          checkType: "ragas/faithfulness",
          executionMode: "ON_MESSAGE",
          sample: 1,
          evaluatorId,
          level: level ?? "trace",
          parameters: {},
          preconditions: [],
        });
        expect(dataOf(result).scope).toMatchObject({ kind: "every_trace" });
      }
    });

    it("leaves a guardrail without a query", async () => {
      const api = platform();

      const result = await createMonitorCommand("Filter", {
        evaluatorId,
        executionMode: "AS_GUARDRAIL",
      });

      expect(api.created()).not.toHaveProperty("query");
      expect(dataOf(result).scope).toMatchObject({ kind: "on_demand" });
    });

    /** @scenario Create a conversation evaluation the default query does not fit is refused */
    it("refuses conversation when the evaluator reads another name", async () => {
      const api = platform({
        "GET /api/v1/monitors/defaults": defaultsOf({ missing: ["topic"] }),
      });

      const error = await failureOf(() =>
        createMonitorCommand("Topic", { evaluatorId, level: "conversation" }),
      );

      expect(error.code).toBe("validation_error");
      expect(error.message).toContain("{{topic}}");
      expect(error.message).toContain("--query");
      expect(api.created()).toBeUndefined();
    });

    /** @scenario A failing server does not silently create without the default query */
    it("creates nothing when the default cannot be read", async () => {
      const api = platform({
        "GET /api/v1/monitors/defaults": () => ({ status: 500, body: { error: "Internal" } }),
      });

      await failureOf(() => createMonitorCommand("Helpful", { evaluatorId }));

      expect(api.created()).toBeUndefined();
    });
  });

  describe("when a conversation query is given", () => {
    /** @scenario Create at conversation level with a query */
    it("sends it with the cap and the default end rule", async () => {
      const api = platform();

      const result = await createMonitorCommand("Resolved", {
        evaluatorId,
        level: "conversation",
        query: OWN_QUERY,
        dailyCap: "2.5",
        evaluatorLabel: "production",
      });

      expect(api.created()).toMatchObject({
        level: "conversation",
        query: OWN_QUERY,
        endRule: DEFAULT_END,
        dailyCapUsd: 2.5,
        evaluatorLabel: "production",
      });
      expect(dataOf(result).scope).toMatchObject({
        kind: "query",
        description: expect.stringContaining("simulations and tests included"),
      });
    });

    /** @scenario Create at conversation level with a query */
    it("changes only the parts of the end rule the flags name", async () => {
      const api = platform();

      await createMonitorCommand("Resolved", {
        evaluatorId,
        level: "conversation",
        query: OWN_QUERY,
        quietMinutes: "10",
        endedAttribute: false,
        endsWhen: "Attributes['metadata.status'] = 'resolved'",
      });

      expect(api.created()?.endRule).toEqual({
        onEndedAttribute: false,
        alsoEndsWhen: "Attributes['metadata.status'] = 'resolved'",
        quietMinutes: 10,
      });
    });
  });

  describe("when the level is batch", () => {
    /** @scenario Create a batch on a schedule */
    it("sends the schedule and the default batch query", async () => {
      const api = platform();

      await createMonitorCommand("Weekly", {
        evaluatorId,
        level: "batch",
        schedule: "0 9 * * 1",
        timezone: "Europe/Amsterdam",
        windowDays: "7",
      });

      expect(api.created()).toMatchObject({
        level: "batch",
        query: DEFAULT_QUERIES.batch,
        schedule: { cron: "0 9 * * 1", timezone: "Europe/Amsterdam", windowDays: 7 },
      });
    });

    /** @scenario Create a batch without a schedule is refused */
    it("refuses a batch without a schedule", async () => {
      const api = platform();

      const error = await failureOf(() =>
        createMonitorCommand("Weekly", { evaluatorId, level: "batch" }),
      );

      expect(error.code).toBe("validation_error");
      expect(error.message).toContain('--schedule "0 9 * * 1"');
      expect(api.created()).toBeUndefined();
    });
  });

  describe("when a query flag is malformed", () => {
    /** @scenario A malformed query flag fails before any network call */
    it.each([
      ["level", { level: "session" }],
      ["queryFile", { query: OWN_QUERY, queryFile: "query.sql" }],
      ["queryFile", { queryFile: "/does/not/exist.sql" }],
      ["query", { query: "  " }],
      ["dailyCap", { dailyCap: "five" }],
      ["schedule", { level: "batch", windowDays: "7" }],
      ["windowDays", { level: "batch", schedule: "0 9 * * 1", windowDays: "-1" }],
    ])("names %s and sends nothing", async (field, flags) => {
      const api = platform();

      const error = await failureOf(() => createMonitorCommand("Bad", { evaluatorId, ...flags }));

      expect(error.code).toBe("validation_error");
      expect(error.meta?.fields).toContain(field);
      expect(api.sent).toEqual([]);
    });
  });

  it("reads the query from a file", async () => {
    const folder = mkdtempSync(join(tmpdir(), "monitor-query-"));
    const queryFile = join(folder, "query.sql");
    writeFileSync(queryFile, `${OWN_QUERY}\n`);
    const api = platform();

    await createMonitorCommand("From a file", { evaluatorId, level: "conversation", queryFile });
    rmSync(folder, { recursive: true });

    expect(api.created()?.query).toBe(OWN_QUERY);
  });
});

/** What a check prints for a person, over an estimate changed by `fields`. */
const printedCheckOf = async (
  fields: Record<string, unknown>,
  { level = "trace" }: { level?: string } = {},
): Promise<string> => {
  platform({ "POST /api/v1/monitors/estimate": () => ({ body: { ...COUNTED, ...fields } }) });
  const printed: string[] = [];
  vi.mocked(console.log).mockImplementation((line) => void printed.push(String(line)));

  const result = await checkMonitorQueryCommand({ level, evaluatorId: "evaluator_1" });
  if (result) result.table();
  return printed.join("\n");
};

describe("checkMonitorQueryCommand()", () => {
  /** @scenario Check a query before saving it */
  it("answers the names, what the evaluator misses and the counts, and creates nothing", async () => {
    const api = platform({
      "GET /api/v1/monitors/defaults": defaultsOf({ missing: ["output"] }),
    });

    const result = await checkMonitorQueryCommand({
      query: DEFAULT_QUERIES.trace,
      evaluatorId: "evaluator_1",
      sample: "0.5",
    });

    expect(dataOf(result)).toEqual({
      valid: true,
      level: "trace",
      query: DEFAULT_QUERIES.trace,
      variables: ["input"],
      missingVariables: ["output"],
      issues: [],
      estimate: {
        window: COUNTED.window,
        traces: COUNTED.traces,
        matched: COUNTED.matched,
        matchedUnit: "trace",
        calls: COUNTED.calls,
        costPerCallUsd: 0.001,
        costPerDayUsd: 0.1,
        countedAt: COUNTED.countedAt,
      },
    });
    expect(api.bodyOf("POST /api/v1/monitors/estimate")).toEqual({
      level: "trace",
      query: DEFAULT_QUERIES.trace,
      sample: 0.5,
      engine: { kind: "llm_judge", model: "openai/gpt-5-mini" },
    });
    expect(api.created()).toBeUndefined();
  });

  /** @scenario Check a query that matches less than once a day */
  it("prints the count over the window, and says a cost is unknown", async () => {
    const text = await printedCheckOf({
      matched: { perDay: 3 / 7, isAtLeast: false },
      costPerDayUsd: null,
    });

    expect(text).toMatch(/Traces matched:\S* about 3 in 7 days, counted over the last 7 days/);
    expect(text).toMatch(/Model calls:\S* about 100 a day/);
    expect(text).toMatch(/Cost:\S*\s+unknown$/m);
  });

  /** @scenario Check a query on a project counted over one day */
  it("names the one day the matches are counted over", async () => {
    const text = await printedCheckOf({
      window: { ...COUNTED.window, days: 1 },
      matched: { perDay: 0, isAtLeast: false },
    });

    expect(text).toMatch(/Traces matched:\S* none in the last day, counted over the last day/);
  });

  /** @scenario Check a query on a quiet project */
  it("counts the project's traces over the last day, not the matches' window", async () => {
    const text = await printedCheckOf({ traces: { perDay: 0, isAtLeast: false } });

    expect(text).toMatch(/Traces in the project:\S* none in the last day/);
  });

  /** @scenario Check a query that costs less than a cent a day */
  it("never prints a small cost as 0.00", async () => {
    const small = await printedCheckOf({ costPerDayUsd: 0.004 });
    const free = await printedCheckOf({ costPerDayUsd: 0 });

    expect(small).toMatch(/Cost:\S*\s+under 0\.01 USD a day/);
    expect(free).toMatch(/Cost:\S*\s+about 0\.00 USD a day/);
  });

  /** @scenario Check a batch over conversations */
  it("names the unit the platform counted", async () => {
    const batch = await printedCheckOf({ matchedUnit: "conversation" }, { level: "batch" });

    expect(batch).toContain("Conversations matched:");
  });

  /** @scenario Check a query on a platform that does not name what it counted */
  it.each(["trace", "conversation", "batch"])("leaves the unit out at level %s", async (level) => {
    const { matchedUnit: _unit, ...older } = COUNTED;
    const text = await printedCheckOf({ matchedUnit: undefined }, { level });
    platform({ "POST /api/v1/monitors/estimate": () => ({ body: older }) });
    const result = await checkMonitorQueryCommand({ level });

    expect(text).toMatch(/^ {2}\S*Matched:\S* about 200 a day/m);
    expect(text).not.toMatch(/(Traces|Conversations) matched/);
    expect(dataOf(result).estimate).not.toHaveProperty("matchedUnit");
  });

  /** @scenario Check a query with an evaluator that calls no model */
  it.each(["code", "query"])("names no model calls for a %s evaluator", async (kind) => {
    const routes: Routes = {
      "GET /api/v1/monitors/defaults": (request) => {
        const { body } = defaultsOf()(request);
        const { evaluator, ...rest } = body as { evaluator: object };
        return { body: { ...rest, evaluator: { ...evaluator, engine: { kind } } } };
      },
      "POST /api/v1/monitors/estimate": () => ({
        body: { ...COUNTED, costPerCallUsd: 0, costPerDayUsd: 0 },
      }),
    };
    platform(routes);
    const result = await checkMonitorQueryCommand({ evaluatorId: "evaluator_1" });
    if (result) result.table();
    const text = vi.mocked(console.log).mock.calls.flat().join("\n");

    expect(dataOf(result).estimate).not.toHaveProperty("calls");
    expect(dataOf(result).estimate).toHaveProperty("costPerDayUsd", 0);
    expect(text).not.toContain("Model calls");
    expect(text).toMatch(/Cost:\S*\s+about 0\.00 USD a day/);
  });

  it("answers no calls or cost without an evaluator to price", async () => {
    platform();

    const result = await checkMonitorQueryCommand({ query: DEFAULT_QUERIES.trace });

    expect(dataOf(result).estimate).not.toHaveProperty("calls");
  });

  /** @scenario Check the default query */
  it("checks the level's default query with its end rule", async () => {
    const api = platform();

    const result = await checkMonitorQueryCommand({ level: "conversation" });

    expect(dataOf(result).query).toBe(DEFAULT_QUERIES.conversation);
    expect(api.bodyOf("POST /api/v1/monitors/describe-query")).toEqual({
      level: "conversation",
      query: DEFAULT_QUERIES.conversation,
      endRule: DEFAULT_END,
    });
  });

  /** @scenario Check a query with a mistake */
  it("fails with the issue and where it is, and counts nothing", async () => {
    const api = platform({
      "POST /api/v1/monitors/describe-query": () => ({
        body: {
          valid: false,
          issues: [
            {
              field: "query",
              code: "PARSE_FAILED",
              message: "Syntax error near 'FORM'.",
              at: { line: 1, column: 15 },
            },
          ],
        },
      }),
    });

    const error = await failureOf(() =>
      checkMonitorQueryCommand({ query: "SELECT TraceId FORM traces" }),
    );

    expect(error.code).toBe("validation_error");
    expect(error.message).toContain("line 1, column 15");
    expect(api.bodyOf("POST /api/v1/monitors/estimate")).toBeUndefined();
  });
});

describe("updateMonitorCommand()", () => {
  /** @scenario Update the query of a monitor */
  it("sends only the fields the flags name", async () => {
    const api = platform();

    await updateMonitorCommand("monitor_1", {
      query: OWN_QUERY,
      level: "conversation",
      dailyCap: "none",
      evaluatorLabel: "latest",
    });

    expect(api.patched()).toEqual({
      query: OWN_QUERY,
      level: "conversation",
      endRule: DEFAULT_END,
      dailyCapUsd: null,
      evaluatorLabel: null,
    });
  });

  /** @scenario Moving to conversation level keeps a saved end rule */
  it("leaves a saved end rule alone", async () => {
    const endRule = { onEndedAttribute: false, alsoEndsWhen: null, quietMinutes: 5 };
    const api = platform({
      "GET /api/v1/monitors/monitor_1": () => ({
        body: savedMonitor({ level: "thread", query: OWN_QUERY, endRule }),
      }),
    });

    await updateMonitorCommand("monitor_1", { level: "conversation", query: OWN_QUERY });

    expect(api.patched()).toEqual({ level: "conversation", query: OWN_QUERY });
  });

  /** @scenario Leaving a level clears what only it takes */
  it.each([
    ["trace", { endRule: DEFAULT_END }, { endRule: null }],
    ["batch", { endRule: DEFAULT_END }, { endRule: null, schedule: WEEKLY }],
    ["trace", { schedule: WEEKLY }, { schedule: null }],
    [
      "conversation",
      { schedule: WEEKLY, query: OWN_QUERY },
      { schedule: null, endRule: DEFAULT_END },
    ],
  ])("moves to %s and changes only what the level needs", async (level, saved, changed) => {
    const api = platform({
      "GET /api/v1/monitors/monitor_1": () => ({ body: savedMonitor(saved) }),
    });

    await updateMonitorCommand("monitor_1", {
      level,
      ...(level === "batch" ? { schedule: WEEKLY.cron } : {}),
    });

    expect(api.patched()).toEqual({ level, ...changed });
  });

  /** @scenario Update one part of a schedule or an end rule */
  it("keeps the rest of the saved schedule and end rule", async () => {
    const saved = {
      schedule: { cron: "0 9 * * 1", timezone: "UTC", windowDays: 7 },
      endRule: { onEndedAttribute: false, alsoEndsWhen: "Model = 'x'", quietMinutes: 30 },
    };
    const api = platform({
      "GET /api/v1/monitors/monitor_1": () => ({ body: savedMonitor(saved) }),
    });

    await updateMonitorCommand("monitor_1", { timezone: "Europe/Amsterdam", quietMinutes: "5" });

    expect(api.patched()).toEqual({
      schedule: { cron: "0 9 * * 1", timezone: "Europe/Amsterdam", windowDays: 7 },
      endRule: { onEndedAttribute: false, alsoEndsWhen: "Model = 'x'", quietMinutes: 5 },
    });
  });

  /** @scenario A new query on a conversation that never ends gets the default end rule */
  it.each([
    ["conversation", {}, { endRule: DEFAULT_END }],
    ["thread", { endRule: null, threadIdleTimeout: null }, { endRule: DEFAULT_END }],
    ["thread", { threadIdleTimeout: 600 }, {}],
    ["conversation", { endRule: { ...DEFAULT_END, quietMinutes: 5 } }, {}],
    ["trace", {}, {}],
  ])("sends a new query to a saved %s with %j", async (level, fields, added) => {
    const api = platform({
      "GET /api/v1/monitors/monitor_1": () => ({ body: savedMonitor({ level, ...fields }) }),
    });

    await updateMonitorCommand("monitor_1", { query: OWN_QUERY });

    expect(api.patched()).toEqual({ query: OWN_QUERY, ...added });
  });

  /** @scenario A whole end rule needs no default */
  it("reads no defaults when the flags give every part of the end rule", async () => {
    const api = platform({
      "GET /api/v1/monitors/monitor_1": () => ({ body: savedMonitor({ level: "conversation" }) }),
      "GET /api/v1/monitors/defaults": () => ({ status: 500, body: { code: "internal" } }),
    });

    await updateMonitorCommand("monitor_1", {
      query: OWN_QUERY,
      endedAttribute: false,
      endsWhen: "Model = 'x'",
      quietMinutes: "5",
    });

    expect(api.patched()).toEqual({
      query: OWN_QUERY,
      endRule: { onEndedAttribute: false, alsoEndsWhen: "Model = 'x'", quietMinutes: 5 },
    });
  });

  /** @scenario Updating the query with a key that may not view evaluations is refused */
  it.each([{ code: "permission_denied", message: "No access" }, {}])(
    "names evaluations:view when the monitor cannot be read: %j",
    async (body) => {
      const api = platform({
        "GET /api/v1/monitors/monitor_1": () => ({ status: 403, body }),
      });

      const error = await failureOf(() => updateMonitorCommand("monitor_1", { query: OWN_QUERY }));

      expect(error.code).toBe("permission_denied");
      expect(error.message).toContain("evaluations:view");
      expect(api.patched()).toBeUndefined();
    },
  );

  /** @scenario Update to an evaluator whose check type cannot be read is refused */
  it("refuses another evaluator without a check type, and takes --check-type", async () => {
    const routes: Routes = {
      "GET /api/v1/monitors/defaults": () => ({
        status: 403,
        body: { code: "permission_denied" },
      }),
    };
    const refused = platform(routes);
    const error = await failureOf(() =>
      updateMonitorCommand("monitor_1", { evaluatorId: "evaluator_2" }),
    );
    const named = platform(routes);
    await updateMonitorCommand("monitor_1", {
      evaluatorId: "evaluator_2",
      checkType: "ragas/faithfulness",
    });

    expect(error.code).toBe("validation_error");
    expect(error.meta?.fields).toEqual(["checkType"]);
    expect(refused.patched()).toBeUndefined();
    expect(named.patched()).toEqual({
      evaluatorId: "evaluator_2",
      checkType: "ragas/faithfulness",
    });
  });

  /** @scenario Update a monitor to run another evaluator */
  it("saves the other evaluator's check type with it", async () => {
    const api = platform();

    await updateMonitorCommand("monitor_1", { evaluatorId: "evaluator_2" });

    expect(api.patched()).toEqual({
      evaluatorId: "evaluator_2",
      checkType: "langevals/llm_boolean",
    });
  });
});

const VIP = { field: "metadata.labels", rule: "contains", value: "vip" };
const PRO = { field: "metadata.value", key: "plan", rule: "is", value: "pro" };
const printedOf = (result: unknown): string => {
  vi.mocked(console.log).mockClear();
  (result as { table: () => void }).table();
  return vi
    .mocked(console.log)
    .mock.calls.map((call) => String(call[0] ?? ""))
    .join("\n");
};

describe("--only-when", () => {
  /** @scenario Set the conditions a match must also meet */
  it("counts, saves, shows and removes the conditions", async () => {
    const onlyWhen = JSON.stringify([VIP, PRO]);
    const api = platform({
      "GET /api/v1/monitors/monitor_1": () => ({
        body: savedMonitor({ preconditions: [VIP, PRO], createdAt: "2026-12-01T00:00:00Z" }),
      }),
    });

    await checkMonitorQueryCommand({ evaluatorId: "evaluator_1", onlyWhen });
    await createMonitorCommand("Helpful", { evaluatorId: "evaluator_1", onlyWhen });
    await updateMonitorCommand("monitor_1", { onlyWhen: "none" });
    const read = await getMonitorCommand("monitor_1");

    expect(api.bodyOf("POST /api/v1/monitors/estimate")?.preconditions).toEqual([VIP, PRO]);
    expect(api.created()?.preconditions).toEqual([VIP, PRO]);
    expect(api.patched()).toEqual({ preconditions: [] });
    expect(printedOf(read)).toContain(
      'metadata.labels contains "vip" and metadata.value.plan is "pro"',
    );
  });

  /** @scenario Set the conditions a match must also meet */
  it("refuses conditions alone on a saved batch, and still clears them", async () => {
    const api = platform({
      "GET /api/v1/monitors/monitor_1": () => ({ body: savedMonitor({ level: "batch" }) }),
    });

    const onlyWhen = JSON.stringify([VIP]);
    const error = await failureOf(() => updateMonitorCommand("monitor_1", { onlyWhen }));

    expect(error).toMatchObject({ code: "validation_error", meta: { fields: ["onlyWhen"] } });
    expect(api.patched()).toBeUndefined();
    await updateMonitorCommand("monitor_1", { onlyWhen: "none" });
    expect(api.patched()).toEqual({ preconditions: [] });
  });

  /** @scenario Set the conditions a match must also meet */
  it("shows a monitor whose saved condition cannot be read", async () => {
    const preconditions = [null, VIP];
    platform({
      "GET /api/v1/monitors/monitor_1": () => ({
        body: savedMonitor({ preconditions, createdAt: "2026-12-01T00:00:00Z" }),
      }),
    });

    expect(printedOf(await getMonitorCommand("monitor_1"))).toContain(
      'a condition that cannot be read and metadata.labels contains "vip"',
    );
  });

  /** @scenario Set the conditions a match must also meet */
  it.each([
    ["text that is not JSON", { onlyWhen: "vip" }],
    ["one condition outside a list", { onlyWhen: JSON.stringify(VIP) }],
    ["a condition without a value", { onlyWhen: '[{"field":"input","rule":"is"}]' }],
    ["a batch", { onlyWhen: JSON.stringify([VIP]), level: "batch" }],
  ])("refuses %s before any request", async (_what, flags) => {
    const api = platform();

    const error = await failureOf(() => checkMonitorQueryCommand(flags));

    expect(error).toMatchObject({ code: "validation_error", meta: { fields: ["onlyWhen"] } });
    expect(api.sent).toEqual([]);
  });
});

describe("--disabled", () => {
  /** @scenario Create a monitor switched off */
  it("saves it switched off and says how to start it", async () => {
    const api = platform();

    const result = await createMonitorCommand("Helpful", {
      evaluatorId: "evaluator_1",
      disabled: true,
    });

    expect(api.created()).toMatchObject({ enabled: false });
    expect(api.sent.some(({ route }) => route.endsWith("/toggle"))).toBe(false);
    expect(printedOf(result)).toContain("langwatch monitor update monitor_1 --enabled true");
  });

  /** @scenario Create a monitor switched off */
  it("switches it off on an older LangWatch that started it", async () => {
    const api = platform({
      "POST /api/v1/monitors": () => ({ status: 201, body: savedMonitor({ enabled: true }) }),
      "POST /api/v1/monitors/monitor_1/toggle": () => ({ body: { enabled: false } }),
    });

    const result = await createMonitorCommand("Helpful", {
      evaluatorId: "evaluator_1",
      disabled: true,
    });

    expect(api.bodyOf("POST /api/v1/monitors/monitor_1/toggle")).toEqual({ enabled: false });
    expect(dataOf(result).enabled).toBe(false);
    expect(printedOf(result)).toContain("it may have judged a few items");
  });

  /** @scenario Create a monitor switched off */
  it("keeps the id and how to stop it when switching it off fails", async () => {
    platform({
      "POST /api/v1/monitors": () => ({ status: 201, body: savedMonitor({ enabled: true }) }),
      "POST /api/v1/monitors/monitor_1/toggle": () => ({ status: 500, body: { error: "down" } }),
    });
    const flags = { evaluatorId: "evaluator_1", disabled: true };

    const error = await failureOf(() => createMonitorCommand("Helpful", flags));

    expect(error).toMatchObject({
      meta: { monitorId: "monitor_1", next: "langwatch monitor update monitor_1 --enabled false" },
    });
    expect(error.message).toContain("may be running");
  });
});

describe("the template commands", () => {
  const templates = [
    {
      id: "task-resolved",
      name: "Task resolved",
      question: "Was it solved?",
      level: "conversation",
    },
    {
      id: "required-tool-called",
      name: "Required tool called",
      question: "Was the tool called?",
      level: "trace",
      span: { kind: "tool", example: "search" },
    },
  ];

  /** @scenario List the templates */
  it("lists the templates and the tool spans", async () => {
    platform({
      "GET /api/v1/monitors/template-span-names": () => ({
        body: { names: [{ name: "search_orders", count: 4 }] },
      }),
    });
    vi.spyOn(EvaluatorsApiService.prototype, "listTemplates").mockResolvedValue(templates as never);

    const result = await listMonitorTemplatesCommand();

    const printed = printedOf(result);
    expect(printed).toMatch(/required-tool-called.*--span.*Was the tool called/);
    expect(printed).toContain("search_orders");
    expect(printed).toContain("langwatch monitor apply-template");
    expect(dataOf(result)).toMatchObject({ templates, spanNames: [{ name: "search_orders" }] });
  });

  /** @scenario List the templates */
  it("lists the templates when the tool spans cannot be read", async () => {
    platform({
      "GET /api/v1/monitors/template-span-names": () => ({ status: 500, body: { error: "down" } }),
    });
    vi.spyOn(EvaluatorsApiService.prototype, "listTemplates").mockResolvedValue(templates as never);

    const result = await listMonitorTemplatesCommand();

    expect(dataOf(result)).toMatchObject({ spanNames: null });
    expect(printedOf(result)).toMatch(/task-resolved[\s\S]*could not be read/);
  });

  /** @scenario Turn a template on */
  it("turns one on and answers its ids", async () => {
    const created = {
      templateId: "required-tool-called",
      monitorId: "monitor_9",
      evaluatorId: "evaluator_9",
      name: "Required tool called",
    };
    const api = platform({
      "POST /api/v1/monitors/templates/apply": () => ({
        status: 201,
        body: { created: [created] },
      }),
    });

    const result = await applyMonitorTemplateCommand("required-tool-called", {
      span: "search_orders",
    });

    expect(api.bodyOf("POST /api/v1/monitors/templates/apply")).toEqual({
      templates: [{ templateId: "required-tool-called", span: "search_orders" }],
    });
    expect(dataOf(result)).toEqual(created);
    expect(printedOf(result)).toContain("langwatch monitor update monitor_9 --enabled false");
  });

  /** @scenario Turn a template on */
  it("answers the warning about the model it was given", async () => {
    const created = { templateId: "t", monitorId: "m", evaluatorId: "e", name: "Task resolved" };
    const warnings = [
      {
        code: "model_shutting_down",
        message: "GPT-5.4 Nano shuts down on 1 April 2027. Pick another model before then.",
      },
    ];
    platform({
      "POST /api/v1/monitors/templates/apply": () => ({
        status: 201,
        body: { created: [created], warnings },
      }),
    });

    const result = await applyMonitorTemplateCommand("task-resolved", {
      llmJudgeModel: "openai/gpt-5.4-nano",
    });

    expect(dataOf(result)).toEqual({ ...created, warnings });
  });

  /** @scenario Turn a template on */
  it("keeps the platform's error when the span is missing", async () => {
    platform({
      "POST /api/v1/monitors/templates/apply": () => ({
        status: 422,
        body: { code: "monitor_template_needs_span", message: "Name a span" },
      }),
    });

    const error = await failureOf(() => applyMonitorTemplateCommand("required-tool-called", {}));

    expect(error.code).toBe("monitor_template_needs_span");
    expect(error).toMatchObject({
      suggestions: [expect.stringContaining("Pass --span <name>")],
    });
  });
});

describe("a cost with no price", () => {
  /** @scenario Check a query that matches less than once a day */
  it("says why when the platform does", async () => {
    platform({
      "POST /api/v1/monitors/estimate": () => ({
        body: {
          ...COUNTED,
          costPerCallUsd: null,
          costPerDayUsd: null,
          pricing: { basis: "unpriced", detail: "own_unavailable" },
        },
      }),
    });

    const result = await checkMonitorQueryCommand({ evaluatorId: "evaluator_1" });

    expect(printedOf(result)).toContain("unknown, this model can't run here");
  });
});
