/**
 * The commands that try an online evaluation before it is saved, against a stand-in for the REST
 * answers.
 * @see specs/features/monitor-cli.feature
 */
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

import { applyOutputContext, resolveOutputOptions } from "../../../utils/output";
import { previewMonitorCommand } from "../preview";
import { testMonitorCommand } from "../test";

class ProcessExitError extends Error {}

const MONITOR = { id: "monitor_1", name: "Angry customers", slug: "angry-customers" };
const WINDOW = { from: "2026-12-19T00:00:00.000Z", to: "2026-12-26T00:00:00.000Z" };
const QUERY = "SELECT TraceId, CapturedInput AS input FROM traces";
const VERDICT = {
  variables: { input: "Where is my order?" },
  status: "processed",
  passed: false,
  score: null,
  label: null,
  details: "The customer is angry.",
  costUsd: 0.0004,
};
const SPENT = {
  limitUsd: 0.5,
  totalCostUsd: 0.0008,
  judgeCalls: 2,
  unknownCostCalls: 0,
  stoppedAtLimit: false,
  hasLateCosts: false,
};

const VIP = '[{"field":"metadata.labels","rule":"contains","value":"vip"}]';

/** What `monitor test` is answered: one failed trace, with these changes. */
const testAnswer = (changes: Record<string, unknown>) => ({
  window: WINDOW,
  traces: [{ ...VERDICT, traceId: "trace_1" }],
  hasMore: false,
  ...SPENT,
  ...changes,
});

type Body = Record<string, unknown>;
type Result = { data: Body; table: () => void };

let sent: { path: string; body: Body }[];
/** Every request, reads included. */
let requested: string[];

const platform = (routes: Record<string, unknown>) => {
  const answers: Record<string, unknown> = { "/api/v1/monitors/monitor_1": MONITOR, ...routes };
  global.fetch = (async (input: string | URL, init?: RequestInit) => {
    const path = new URL(String(input)).pathname;
    requested.push(`${init?.method ?? "GET"} ${path}`);
    if (init?.method === "POST") sent.push({ path, body: JSON.parse(init.body as string) as Body });
    const body = answers[path];
    return new Response(JSON.stringify(body ?? { code: "not_found" }), {
      status: body === undefined ? 404 : 200,
    });
  }) as typeof fetch;
};

/** What the command prints for a person, as one text without colours. */
const printed = (result: unknown): string => {
  vi.mocked(console.log).mockClear();
  (result as Result).table();
  const lines = vi.mocked(console.log).mock.calls.map((call) => call.join(" "));
  // eslint-disable-next-line no-control-regex
  return lines.join("\n").replaceAll(/\u001b\[\d+m/g, "");
};

/** The message a refused command answers in JSON mode. */
const refusalOf = async (run: () => Promise<unknown>): Promise<string> => {
  await applyOutputContext(resolveOutputOptions({ output: "json" }, {}));
  await expect(run()).rejects.toThrow(ProcessExitError);
  const answer = JSON.parse(String(vi.mocked(console.log).mock.calls[0]![0])) as {
    error: { code: string; message: string };
  };
  await applyOutputContext(resolveOutputOptions({}, {}));
  expect(answer.error.code).toBe("validation_error");
  return answer.error.message;
};

beforeEach(() => {
  sent = [];
  requested = [];
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.spyOn(process, "exit").mockImplementation(() => {
    throw new ProcessExitError();
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("previewMonitorCommand()", () => {
  const trace = { traceId: "trace_1", variables: { input: "Where is my order?" } };

  /** @scenario Preview the traces an online evaluation picks */
  it("lists each trace with its variables and names the test to run next", async () => {
    platform({
      "/api/v1/monitors/preview-traces": {
        window: WINDOW,
        cutToDays: null,
        traces: [trace],
        hasMore: true,
      },
    });

    const result = await previewMonitorCommand("monitor_1", {});
    const text = printed(result);

    expect(sent).toEqual([
      { path: "/api/v1/monitors/preview-traces", body: { monitorId: "monitor_1" } },
    ]);
    expect(text).toContain("trace_1");
    expect(text).toContain("input: Where is my order?");
    expect(text).toContain("More traces match");
    expect((result as Result).data.next).toEqual([
      "langwatch monitor test monitor_1 --limit-usd <usd>",
    ]);
  });

  /** @scenario A preview that lists its most traces says how to see others */
  it("asks for a narrower query once --limit cannot be raised", async () => {
    platform({
      "/api/v1/monitors/preview-traces": {
        window: WINDOW,
        cutToDays: null,
        traces: Array.from({ length: 50 }, (_, index) => ({ ...trace, traceId: `trace_${index}` })),
        hasMore: true,
      },
    });

    const text = printed(await previewMonitorCommand("monitor_1", { limit: "50" }));

    expect(text).toContain("a preview lists 50 at most. Narrow the query or --days");
    expect(text).not.toContain("Raise --limit");
  });

  /** @scenario A preview whose conditions left out every match it checked says so */
  it("does not say that the query matched nothing", async () => {
    platform({
      "/api/v1/monitors/preview-traces": {
        window: WINDOW,
        cutToDays: null,
        traces: [],
        hasMore: true,
        checkedMatches: 200,
      },
    });

    const result = await previewMonitorCommand("monitor_1", { onlyWhen: VIP });
    const text = printed(result);

    expect(text).toContain("None of the newest 200 traces the query matches met the conditions");
    expect(text).not.toContain("No traces met");
    expect((result as Result).data.next).toEqual(["langwatch monitor get monitor_1"]);
  });

  /** @scenario Preview a query that is not saved */
  it("sends the query of the flags and carries them to the next command", async () => {
    platform({
      "/api/v1/monitors/preview-traces": {
        window: WINDOW,
        cutToDays: null,
        traces: [trace],
        hasMore: false,
      },
    });

    const flags = { query: QUERY, level: "trace", evaluatorId: "evaluator_1", days: "3" };
    const result = await previewMonitorCommand(undefined, flags);

    expect(sent[0]?.body).toEqual({
      query: QUERY,
      level: "trace",
      evaluatorId: "evaluator_1",
      window: { days: 3 },
    });
    expect((result as Result).data.next).toEqual([
      `langwatch monitor test --query '${QUERY}' --level trace --evaluator-id evaluator_1 --days 3 --limit-usd <usd>`,
    ]);
  });

  /** @scenario Preview a query that is not saved */
  it("asks for a judge in the next command, and prints no control characters", async () => {
    const hostile = { traceId: "trace\u001b[2J", variables: { "in\u001b[2J": "text\u001b[2J" } };
    platform({
      "/api/v1/monitors/preview-traces": {
        window: WINDOW,
        cutToDays: null,
        traces: [hostile],
        hasMore: false,
      },
    });

    const result = await previewMonitorCommand(undefined, { query: "SELECT", limit: "1" });

    expect(printed(result)).not.toContain("\u001b[2J");
    expect((result as Result).data.next).toEqual([
      "langwatch monitor test --query SELECT --evaluator-id <id> --limit 1 --limit-usd <usd>",
    ]);
  });
});

describe("testMonitorCommand()", () => {
  const traces = [
    { ...VERDICT, traceId: "trace_1" },
    { ...VERDICT, traceId: "trace_2", passed: true },
  ];

  /** @scenario Test an online evaluation before saving a change to it */
  it("sends the saved id, the change and the limit, and shows verdicts and cost", async () => {
    platform({
      "/api/v1/monitors/test": { window: WINDOW, traces, hasMore: false, ...SPENT },
    });

    const result = await testMonitorCommand("monitor_1", {
      query: QUERY,
      limitUsd: "0.5",
      limit: "2",
      days: "30",
      traceIds: "trace_1, trace_2",
    });
    const text = printed(result);

    expect(sent).toEqual([
      {
        path: "/api/v1/monitors/test",
        body: {
          monitorId: "monitor_1",
          query: QUERY,
          limitUsd: 0.5,
          limit: 2,
          window: { days: 30 },
          traceIds: ["trace_1", "trace_2"],
        },
      },
    ]);
    expect(text).toMatch(/fail +trace_1 +0\.0004 USD +The customer is angry\./);
    expect(text).toContain("Cost: 0.0008 USD (2 judge calls, limit 0.5 USD)");
    expect((result as Result).data).toMatchObject({
      monitor: { id: "monitor_1", name: "Angry customers" },
      totalCostUsd: 0.0008,
      next: [],
    });
  });

  /** @scenario A test of a check that calls no model shows no cost */
  it("shows no cost for an evaluator that costs nothing", async () => {
    platform({
      "/api/v1/monitors/test": testAnswer({
        traces: [{ ...VERDICT, traceId: "trace_1", costUsd: null }],
        limitUsd: null,
        totalCostUsd: 0,
      }),
    });

    const text = printed(await testMonitorCommand("monitor_1", {}));

    expect(text).toMatch(/trace_1 +0\.00 USD/);
    expect(text).not.toContain("unknown");
  });

  /** @scenario The next command after a test is one that can run */
  it.each([
    [
      "creates a query that is not saved",
      undefined,
      { query: QUERY, evaluatorId: "evaluator_1", onlyWhen: VIP, days: "3" },
      [
        `langwatch monitor create <name> --query '${QUERY}' --only-when '${VIP}' --evaluator-id evaluator_1`,
      ],
    ],
    [
      "names none for a version, which create does not take",
      undefined,
      { query: QUERY, evaluatorId: "evaluator_1", evaluatorVersion: "2" },
      [],
    ],
    [
      "names none for an evaluator that is not saved",
      undefined,
      { query: QUERY, evaluatorType: "langevals/exact_match" },
      [],
    ],
    ["reads the topics", "topics_1", {}, ["langwatch monitor topics topics_1"]],
    [
      "names none for topics on another evaluation's traces",
      "monitor_1",
      { evaluatorType: "langwatch/topic_clustering" },
      [],
    ],
  ])("%s", async (_what, reference, flags, next) => {
    platform({
      "/api/v1/monitors/topics_1": {
        ...MONITOR,
        id: "topics_1",
        checkType: "langwatch/topic_clustering",
      },
      "/api/v1/monitors/test": testAnswer({}),
    });

    const result = await testMonitorCommand(reference, { ...flags, limitUsd: "0.5" });

    expect((result as Result).data.next).toEqual(next);
  });

  /** @scenario Nothing matched */
  it.each([
    ["monitor_1", {}, "langwatch monitor preview monitor_1 --days 30"],
    ["monitor_1", { days: "29" }, "langwatch monitor preview monitor_1 --days 30"],
    ["monitor_1", { days: "30" }, "langwatch monitor get monitor_1"],
    [
      undefined,
      { query: "SELECT", evaluatorId: "evaluator_1", days: "30" },
      "langwatch monitor check-query --help",
    ],
  ])("carries on from no match of %s with %o", async (reference, flags, next) => {
    platform({
      "/api/v1/monitors/preview-traces": {
        window: WINDOW,
        cutToDays: null,
        traces: [],
        hasMore: false,
      },
      "/api/v1/monitors/test": testAnswer({ traces: [], judgeCalls: 0, totalCostUsd: 0 }),
    });

    const previewed = await previewMonitorCommand(reference, flags);
    const tested = await testMonitorCommand(reference, { ...flags, limitUsd: "0.5" });

    expect(printed(previewed)).toContain("No traces met the query and the conditions");
    expect(printed(tested)).toContain("so nothing was judged");
    expect((previewed as Result).data.next).toEqual([next]);
    expect((tested as Result).data.next).toEqual([next]);
  });

  /** @scenario No row came back from a paid run */
  it("says what grouping cost when no row came back", async () => {
    platform({
      "/api/v1/monitors/test": testAnswer({ traces: [], judgeCalls: 1, totalCostUsd: 0.01 }),
    });

    const text = printed(
      await testMonitorCommand("monitor_1", { traceIds: "trace_9", limitUsd: "1" }),
    );

    expect(text).toContain("No row to show for the traces asked for.");
    expect(text).not.toContain("nothing was judged");
    expect(text).toContain("Cost: 0.01 USD (1 judge call");
  });

  /** @scenario Text the project hides from the key is named in a test */
  it("says the judge did not read the hidden text", async () => {
    platform({
      "/api/v1/monitors/preview-traces": {
        window: WINDOW,
        cutToDays: null,
        traces: [],
        hasMore: false,
        contentHidden: true,
      },
      "/api/v1/monitors/test": testAnswer({ contentHidden: true }),
      "/api/v1/monitors/test/dataset": {
        ...SPENT,
        rows: [],
        rowCount: 0,
        agreement: { matched: 0, compared: 0 },
        contentHidden: true,
      },
    });
    const paid = { limitUsd: "0.5" };
    const onDataset = { ...paid, dataset: "answers", column: ["input=question"] };

    const hidden = "the variables show no hidden text";
    const unread = `${hidden} and the judge did not read it.`;
    expect(printed(await previewMonitorCommand("monitor_1", {}))).toContain(`${hidden}.`);
    expect(printed(await testMonitorCommand("monitor_1", paid))).toContain(unread);
    expect(printed(await testMonitorCommand("monitor_1", onDataset))).not.toContain(
      "hides captured content",
    );
  });

  /** @scenario Conditions of a test */
  it("sends the conditions and keeps them in the next command", async () => {
    platform({ "/api/v1/monitors/test": testAnswer({ traces: [], judgeCalls: 0 }) });

    const result = await testMonitorCommand("monitor_1", { onlyWhen: VIP, limitUsd: "0.5" });

    expect(sent[0]?.body).toMatchObject({ preconditions: JSON.parse(VIP) as unknown });
    expect((result as Result).data.next).toEqual([
      `langwatch monitor preview monitor_1 --only-when '${VIP}' --days 30`,
    ]);
  });

  /** @scenario An id with control characters is cleaned before it is shown */
  it("prints no control characters of an id", async () => {
    const traceId = "trace\u001b[2J 1";
    const row = { ...VERDICT, traceId, previous: null, agrees: false };
    platform({
      "/api/v1/monitors/test": testAnswer({
        traces: [row],
        agreement: { matched: 0, compared: 1 },
      }),
    });

    const text = printed(await testMonitorCommand("monitor_1", { limitUsd: "0.5" }));

    expect(text).not.toContain("\u001b");
    expect(text).toMatch(/langwatch trace get '[^']+'/);
  });

  /** @scenario A test without a spending limit is left to the platform to refuse */
  it("adds no limit of its own", async () => {
    platform({
      "/api/v1/monitors/test": { window: WINDOW, traces, hasMore: false, ...SPENT },
    });

    await testMonitorCommand("monitor_1", {});

    expect(sent[0]?.body).toEqual({ monitorId: "monitor_1" });
  });

  /** @scenario A test whose cost cannot be read says so */
  it("says the cost is unknown and what the limit cannot stop", async () => {
    platform({
      "/api/v1/monitors/test": {
        window: WINDOW,
        traces: [{ ...VERDICT, traceId: "trace_1", costUsd: null }],
        hasMore: false,
        ...SPENT,
        totalCostUsd: null,
        judgeCalls: 1,
        unknownCostCalls: 1,
      },
    });

    const text = printed(await testMonitorCommand("monitor_1", { limitUsd: "0.5" }));

    expect(text).toContain("Cost: unknown (1 judge call, limit 0.5 USD)");
    expect(text).toContain("1 of 1 calls answered no cost");
    expect(text).toContain("--limit-usd cannot stop such calls");
  });

  /** @scenario A test whose cost cannot be read says so */
  it("names only --limit as what caps a dataset's calls", async () => {
    platform({
      "/api/v1/monitors/test/dataset": {
        ...SPENT,
        rows: [],
        rowCount: 0,
        agreement: { matched: 0, compared: 0 },
        totalCostUsd: null,
        judgeCalls: 1,
        unknownCostCalls: 1,
      },
    });

    const flags = { dataset: "answers", column: ["input=question"], limitUsd: "0.5" };
    const text = printed(await testMonitorCommand("monitor_1", flags));

    expect(text).toContain("only the number of rows, which is --limit, caps them");
    expect(text).not.toContain("--trace-ids");
  });

  /** @scenario A test whose last call was still running shows a lower bound */
  it("says at least while a call's cost is still to come", async () => {
    platform({ "/api/v1/monitors/test": testAnswer({ hasLateCosts: true }) });

    const text = printed(await testMonitorCommand("monitor_1", { limitUsd: "0.5" }));

    expect(text).toContain("Cost: at least 0.0008 USD (2 judge calls, limit 0.5 USD)");
  });

  /** @scenario A test that stopped at its limit says what was not judged */
  it("names the rows left out and the call still running", async () => {
    platform({
      "/api/v1/monitors/test": {
        window: WINDOW,
        traces,
        hasMore: false,
        ...SPENT,
        stoppedAtLimit: true,
        hasLateCosts: true,
      },
    });

    const text = printed(await testMonitorCommand("monitor_1", { limitUsd: "0.5" }));

    expect(text).toContain("Stopped at --limit-usd");
    expect(text).toContain("still running");
  });

  /** @scenario A flag of a test that cannot be right is refused before any request */
  it.each([
    [undefined, {}, "Name an online evaluation, or pass --query"],
    [undefined, { query: QUERY }, "pass --evaluator-id or --evaluator-type"],
    ["monitor_1", { limitUsd: "0" }, "--limit-usd must be an amount in USD above 0"],
    ["monitor_1", { limitUsd: "lots" }, "--limit-usd must be an amount in USD above 0"],
    ["monitor_1", { limit: "51" }, "--limit must be a whole number from 1 to 50"],
    ["monitor_1", { traceIds: "," }, "--trace-ids names no id"],
    ["monitor_1", { conversationIds: "" }, "--conversation-ids names no id"],
    ["monitor_1", { conversationIds: "thread_1" }, "--conversation-ids needs --trace-ids"],
    ["monitor_1", { level: "batch", onlyWhen: VIP }, "--only-when is not read at batch level"],
    ["monitor_1", { settings: "{}" }, "--settings needs --evaluator-type"],
    ["monitor_1", { evaluatorType: "a/b", settings: "[1]" }, "--settings must be a JSON object"],
  ])("refuses %s with %o", async (reference, flags, message) => {
    platform({});

    await expect(refusalOf(() => testMonitorCommand(reference, flags))).resolves.toContain(message);
    expect(requested).toEqual([]);
  });
});

describe("testMonitorCommand() beside earlier answers", () => {
  /** @scenario A test sets each verdict beside the stored one */
  it("sets each verdict beside the stored one and opens the first that differs", async () => {
    const row = {
      ...VERDICT,
      traceId: "trace_1",
      previous: { status: "processed", passed: true, score: null, label: null },
      agrees: false,
    };
    platform({
      "/api/v1/monitors/test": {
        window: WINDOW,
        traces: [{ ...VERDICT, traceId: "trace_0", previous: null, agrees: null }, row],
        hasMore: false,
        agreement: { matched: 0, compared: 1 },
        ...SPENT,
      },
    });

    const result = await testMonitorCommand("monitor_1", { days: "14", limitUsd: "0.5" });
    const text = printed(result);

    expect(sent[0]?.body).toEqual({
      monitorId: "monitor_1",
      limitUsd: 0.5,
      window: { days: 14 },
    });
    expect(text).toMatch(/fail +- +- +trace_0/);
    expect(text).toMatch(/fail +pass +no +trace_1/);
    expect(text).toContain("0 of 1 match the stored results");
    expect((result as Result).data.next).toEqual(["langwatch trace get trace_1"]);
  });

  /** @scenario A test whose stored results could not be read shows the verdicts alone */
  it("shows no comparison when the answer has none", async () => {
    platform({ "/api/v1/monitors/test": testAnswer({}) });

    const text = printed(await testMonitorCommand("monitor_1", { limitUsd: "0.5" }));

    expect(text).toContain("trace_1");
    expect(text).not.toContain("Stored");
    expect(text).not.toContain("Agreement:");
  });

  /** @scenario A paid test that failed on the server is not simply retried */
  it.each([
    [500, true],
    [502, true],
    [400, false],
  ])("warns of a second paid run after a %s: %s", async (status, warns) => {
    platform({});
    const reads = global.fetch;
    global.fetch = (async (input: string | URL, init?: RequestInit) =>
      init?.method === "POST"
        ? new Response(JSON.stringify({ code: "internal_error", message: "It broke" }), { status })
        : reads(input, init)) as typeof fetch;
    await applyOutputContext(resolveOutputOptions({ output: "json" }, {}));

    await expect(testMonitorCommand("monitor_1", { limitUsd: "0.5" })).rejects.toThrow(
      ProcessExitError,
    );
    await applyOutputContext(resolveOutputOptions({}, {}));

    const shown = String(vi.mocked(console.log).mock.calls[0]![0]);
    expect(shown.includes("is a new paid run")).toBe(warns);
    expect(shown.includes("Retry the command")).toBe(!warns);
  });

  /** @scenario Test a judge on a dataset */
  it("sends the columns and sets each verdict beside the expected answer", async () => {
    platform({
      "/api/v1/monitors/test/dataset": {
        rows: [{ ...VERDICT, rowId: "row_1", expected: "false", agrees: true }],
        rowCount: 1,
        agreement: { matched: 1, compared: 1 },
        ...SPENT,
      },
    });

    const result = await testMonitorCommand(undefined, {
      dataset: "answers",
      column: ["input=question", "output = answer"],
      expected: "verdict",
      evaluatorId: "evaluator_1",
      limitUsd: "0.5",
    });

    expect(sent[0]).toEqual({
      path: "/api/v1/monitors/test/dataset",
      body: {
        evaluatorId: "evaluator_1",
        datasetId: "answers",
        columns: { input: "question", output: "answer" },
        expectedColumn: "verdict",
        limitUsd: 0.5,
      },
    });
    const text = printed(result);
    expect(text).toMatch(/fail +false +yes +row_1/);
    expect(text).toContain("1 of 1 match the expected answers");
  });

  /** @scenario Trace flags and dataset flags are not mixed */
  it.each([
    [{ column: ["input=question"] }, "--column and --expected need --dataset"],
    [{ dataset: "answers", days: "7" }, "--days chooses traces"],
    [{ dataset: "answers", onlyWhen: VIP }, "--only-when chooses traces"],
    [{ dataset: "answers" }, "--dataset needs --column"],
    [{ dataset: "answers", column: ["question"] }, "--column must be <variable>=<dataset column>"],
  ])("refuses %o", async (flags, message) => {
    platform({});

    await expect(refusalOf(() => testMonitorCommand("monitor_1", flags))).resolves.toContain(
      message,
    );
    expect(requested).toEqual([]);
  });
});
