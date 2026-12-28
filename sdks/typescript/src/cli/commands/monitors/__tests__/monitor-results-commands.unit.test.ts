/**
 * The commands that read an online evaluation's results, against a stand-in for the REST answers.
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
import { monitorBatchesCommand } from "../batches";
import { listMonitorsCommand } from "../list";
import { monitorResultsCommand } from "../results";
import { monitorTopicsCommand } from "../topics";

class ProcessExitError extends Error {}

const MONITOR = {
  id: "monitor_1",
  name: "Request solved",
  slug: "request-solved",
  checkType: "langevals/llm_boolean",
  enabled: true,
  executionMode: "ON_MESSAGE",
  sample: 1,
  level: "trace",
};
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
const WINDOW = { start: 1_766_100_000_000, end: 1_766_700_000_000, timeZone: "UTC" };
const RESULTS = {
  monitorId: "monitor_1",
  window: { ...WINDOW, granularity: "day" },
  metric: "pass_rate",
  totals: TOTALS,
  series: [],
  versions: [
    { version: 1, firstRunAt: 1, lastRunAt: 2, totals: { ...TOTALS, runs: 4, passRate: 0.25 } },
    { version: 2, firstRunAt: 3, lastRunAt: 4, totals: { ...TOTALS, runs: 6, passRate: 0.8 } },
  ],
  failureReasons: [{ status: "error", message: "The model timed out.", count: 2 }],
};
const FAILED = {
  evaluationId: "evaluation_1",
  traceId: "trace_1",
  traceName: "Reschedule",
  durationMs: 900,
  conversationId: null,
  occurredAt: WINDOW.start,
  status: "processed",
  passed: false,
  score: null,
  label: null,
  details: "Never confirmed the new date.",
};

let sent: URL[];

const platform = (routes: Record<string, unknown>) => {
  const answers: Record<string, unknown> = {
    "/api/v1/monitors": [MONITOR],
    "/api/v1/monitors/monitor_1": MONITOR,
    ...routes,
  };
  global.fetch = (async (input: string | URL) => {
    const url = new URL(String(input));
    sent.push(url);
    const body = answers[url.pathname];
    return new Response(JSON.stringify(body ?? { code: "not_found" }), {
      status: body === undefined ? 404 : 200,
    });
  }) as typeof fetch;
};

type Result = { data: Record<string, unknown>; table: () => void };

/** What the command prints for a person, as one text without colours. */
const printed = (result: unknown): string => {
  vi.mocked(console.log).mockClear();
  (result as Result).table();
  const lines = vi.mocked(console.log).mock.calls.map((call) => call.join(" "));
  // eslint-disable-next-line no-control-regex
  return lines.join("\n").replaceAll(/\u001b\[\d+m/g, "");
};

const lastRequest = (): URL => sent.at(-1)!;

beforeEach(() => {
  sent = [];
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.spyOn(process, "exit").mockImplementation(() => {
    throw new ProcessExitError();
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("monitorResultsCommand()", () => {
  /** @scenario Read what an online evaluation answered */
  it("shows the last 7 days and names the command that lists the failures", async () => {
    platform({ "/api/v1/monitors/monitor_1/results": RESULTS });

    const result = await monitorResultsCommand("Request solved");
    const text = printed(result);

    expect(lastRequest().searchParams.get("days")).toBe("7");
    expect(text).toContain("60% passed (6 of 10)");
    expect(text).toContain("10 judged, 2 errors, 1 skipped");
    expect(text).toContain("0.42 USD");
    expect(text).toMatch(/v2: +80% passed/);
    expect(text).toContain("2x The model timed out.");
    expect((result as Result).data).toMatchObject({
      monitor: { id: "monitor_1", name: "Request solved" },
      totals: TOTALS,
      next: ["langwatch monitor results monitor_1 --failed"],
    });
  });

  /** @scenario List the results that failed */
  it("asks for the failed results only and names their traces", async () => {
    platform({ "/api/v1/monitors/monitor_1/results/latest": { results: [FAILED] } });

    const result = await monitorResultsCommand("monitor_1", { failed: true, days: "30" });
    const text = printed(result);

    expect(lastRequest().search).toBe("?days=30&failed=true");
    expect(text).toContain("fail");
    expect(text).toContain("trace_1");
    expect(text).toContain("Never confirmed the new date.");
    expect((result as Result).data.next).toEqual(["langwatch trace get trace_1"]);
  });

  /** @scenario Stored text cannot control the terminal */
  it("replaces control characters in the table and keeps the JSON as stored", async () => {
    const stored = { ...FAILED, label: "rude\u001b[2K", details: "Never\rconfirmed\u001b[1A it." };
    platform({
      "/api/v1/monitors/monitor_1/results/latest": { results: [stored] },
      "/api/v1/monitors/monitor_1/results": {
        ...RESULTS,
        failureReasons: [{ status: "error", message: "Timed\u001b[2K out.", count: 2 }],
      },
    });

    const latest = await monitorResultsCommand("monitor_1", { latest: true });
    const text = printed(latest) + printed(await monitorResultsCommand("monitor_1"));

    expect(text).toContain("Never confirmed\uFFFD[1A it.");
    expect(text).toContain("Timed\uFFFD[2K out.");
    expect(text).not.toContain("\r");
    expect(text).not.toContain("\u001b");
    expect((latest as Result).data.results).toEqual([stored]);
  });

  /** @scenario Read results with a key that hides content and cost */
  it("says what the key hides", async () => {
    const { failureReasons: _reasons, ...rest } = RESULTS;
    platform({
      "/api/v1/monitors/monitor_1/results": {
        ...rest,
        totals: { ...TOTALS, costUsd: null },
        contentHidden: true,
        costHidden: true,
      },
    });

    const text = printed(await monitorResultsCommand("monitor_1"));

    expect(text).toContain("10 judged");
    expect(text).toContain("this API key lacks cost:view");
    expect(text).toContain("hides captured content from this API key");
  });

  /** @scenario A results flag out of range is refused before any request */
  it.each([{ days: "500" }, { days: "two" }, { limit: "51" }])("refuses %o", async (options) => {
    platform({});
    await applyOutputContext(resolveOutputOptions({ output: "json" }, {}));

    await expect(monitorResultsCommand("monitor_1", options)).rejects.toThrow(ProcessExitError);

    const doc = JSON.parse(String(vi.mocked(console.log).mock.calls[0]![0])) as {
      error: { code: string; message: string };
    };
    await applyOutputContext(resolveOutputOptions({}, {}));
    expect(doc.error.code).toBe("validation_error");
    expect(doc.error.message).toContain("must be a whole number from 1 to");
    expect(sent).toEqual([]);
  });
});

describe("listMonitorsCommand()", () => {
  /** @scenario List monitors with their results */
  it("adds each monitor's last 7 days", async () => {
    const summary = { monitorId: "monitor_1", metric: "pass_rate", totals: TOTALS };
    platform({
      "/api/v1/monitors/results/summary": { window: WINDOW, evaluations: [summary] },
    });

    const result = await listMonitorsCommand({ results: true });

    expect((result as unknown as { data: unknown[] }).data).toEqual([
      { ...MONITOR, results: summary },
    ]);
    expect(printed(result)).toContain("60% passed (6 of 10)");
  });

  /** @scenario The listing's JSON says which results are hidden from the key */
  it("names the hidden cost and text in each row's results", async () => {
    const totals = { ...TOTALS, costUsd: null };
    const summary = { monitorId: "monitor_1", metric: "pass_rate", totals };
    platform({
      "/api/v1/monitors/results/summary": {
        window: WINDOW,
        evaluations: [summary],
        costHidden: true,
        contentHidden: true,
      },
    });

    const result = await listMonitorsCommand({ results: true });

    expect((result as unknown as { data: unknown[] }).data).toEqual([
      { ...MONITOR, results: { ...summary, costHidden: true, contentHidden: true } },
    ]);
    expect(printed(result)).toContain("hidden");
  });
});

describe("monitorBatchesCommand()", () => {
  /** @scenario List the batches of a batch evaluation */
  it("shows each period with how many items were judged", async () => {
    const batch = {
      periodStart: WINDOW.start,
      periodEnd: WINDOW.end,
      status: "judged",
      matched: 40,
      sent: 40,
      judged: 38,
      capped: 0,
      skipped: 1,
      failed: 1,
      error: null,
      startedAt: WINDOW.end,
      finishedAt: WINDOW.end,
    };
    platform({
      "/api/v1/monitors/monitor_1/batches": { monitorId: "monitor_1", batches: [batch] },
    });

    const result = await monitorBatchesCommand("monitor_1", { limit: "5" });

    expect(lastRequest().search).toBe("?limit=5");
    expect(printed(result)).toContain("38 of 40");
    expect((result as Result).data.batches).toEqual([batch]);
    expect((result as Result).data).not.toHaveProperty("contentHidden");
  });

  /** @scenario List the batches with a key that hides content */
  it("says the error text is hidden", async () => {
    const batch = { periodStart: WINDOW.start, periodEnd: WINDOW.end, status: "failed" };
    const counts = { matched: 4, sent: 1, judged: 0, capped: 0, skipped: 0, failed: 0 };
    platform({
      "/api/v1/monitors/monitor_1/batches": {
        monitorId: "monitor_1",
        batches: [{ ...batch, ...counts, error: null }],
        contentHidden: true,
      },
    });

    const result = await monitorBatchesCommand("monitor_1");

    expect(printed(result)).toContain("hides captured content from this API key");
    expect((result as Result).data.contentHidden).toBe(true);
  });

  /** @scenario List the batches of an evaluation that has none */
  it("says a trace-level evaluation has no batches", async () => {
    platform({ "/api/v1/monitors/monitor_1/batches": { monitorId: "monitor_1", batches: [] } });

    expect(printed(await monitorBatchesCommand("monitor_1"))).toContain(
      "runs at trace level, so it has no batches",
    );
  });
});

describe("monitorTopicsCommand()", () => {
  /** @scenario Read the topics of a topic evaluation */
  it("shows each topic's items, share and how many passed the other evaluation", async () => {
    platform({
      "/api/v1/monitors/monitor_1/topics": {
        monitorId: "monitor_1",
        totalItems: 20,
        conversationItems: 20,
        topics: [
          {
            name: "Refunds",
            items: 15,
            share: 0.75,
            resolved: { share: 0.4, passed: 4, judged: 10 },
          },
          { name: "Other", items: 5, share: 0.25, resolved: null },
        ],
        outcome: { monitorId: "monitor_2", name: "Solved", sharedItems: 10 },
        outcomes: [],
      },
    });

    const text = printed(await monitorTopicsCommand("monitor_1", { outcome: "monitor_2" }));

    expect(lastRequest().search).toBe("?days=7&outcomeMonitorId=monitor_2");
    expect(text).toContain("Refunds");
    expect(text).toContain("75%");
    expect(text).toContain("40% (4 of 10)");
    expect(text).toContain("Solved (monitor_2)");
  });

  /** @scenario Read the topics of a topic evaluation */
  it("keeps the period it read in the next command", async () => {
    platform({
      "/api/v1/monitors/monitor_1/topics": {
        monitorId: "monitor_1",
        totalItems: 1,
        conversationItems: 1,
        topics: [{ name: "Refunds", items: 1, share: 1, resolved: null }],
        outcome: null,
        outcomes: [],
      },
    });

    const result = await monitorTopicsCommand("monitor_1", { days: "30" });

    expect((result as Result).data.next).toEqual([
      "langwatch monitor results monitor_1 --latest --days 30",
    ]);
  });

  /** @scenario An outcome that judged none of the items is refused */
  it("names the evaluations that can be used instead", async () => {
    const solved = { monitorId: "monitor_2", name: "Solved\u001b[2J", sharedItems: 10 };
    platform({
      "/api/v1/monitors/monitor_1/topics": {
        monitorId: "monitor_1",
        totalItems: 1,
        conversationItems: 1,
        topics: [{ name: "Refunds", items: 1, share: 1, resolved: null }],
        outcome: solved,
        outcomes: [solved],
      },
    });
    await applyOutputContext(resolveOutputOptions({ output: "json" }, {}));

    await expect(monitorTopicsCommand("monitor_1", { outcome: "Solvd\u001b[2J" })).rejects.toThrow(
      ProcessExitError,
    );

    const printedJson = vi.mocked(console.log).mock.calls.map((line) => String(line[0]));
    await applyOutputContext(resolveOutputOptions({}, {}));
    expect(printedJson.join("\n")).toContain("validation_error");
    expect(printedJson.join("\n")).toContain("monitor_2 (Solved\uFFFD[2J)");
    expect(printedJson.join("\n")).toContain("Solvd\uFFFD[2J");
  });

  /** @scenario No topics in the period suggests a longer one, once */
  it.each([
    ["7", "langwatch monitor topics monitor_1 --days 30"],
    ["30", "langwatch monitor get monitor_1"],
    ["90", "langwatch monitor get monitor_1"],
  ])("after %s days without topics says to run %s", async (days, command) => {
    platform({
      "/api/v1/monitors/monitor_1/topics": {
        monitorId: "monitor_1",
        totalItems: 0,
        conversationItems: 0,
        topics: [],
        outcome: null,
        outcomes: [],
      },
    });

    const result = await monitorTopicsCommand("monitor_1", { days });

    expect((result as Result).data.next).toEqual([command]);
  });
});
