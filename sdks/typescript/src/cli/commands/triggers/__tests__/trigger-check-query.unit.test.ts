/**
 * `trigger check-query` against a stand-in for the REST answers.
 * @see modules/automation/specs/trigger-match-preview.feature
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../../utils/apiKey", () => ({
  resolveCredentials: vi.fn(async () => ({ apiKey: "test-key", source: "env" })),
}));

const { failed } = vi.hoisted(() => ({ failed: vi.fn() }));
vi.mock("ora", () => ({
  default: () => ({ start: vi.fn().mockReturnThis(), succeed: vi.fn(), fail: failed }),
}));

import { checkTriggerQueryCommand } from "../checkQuery";

class ProcessExitError extends Error {}

const QUERY = "SELECT TraceId FROM evaluations WHERE EvaluatorId = 'monitor_1' AND Passed = 0";
const CHECKED = {
  valid: true,
  kind: "AUTOMATION",
  subject: "evaluations",
  selections: [{ text: "TraceId", alias: null }],
  matches: {
    from: "2026-12-19T00:00:00Z",
    to: "2026-12-26T00:00:00Z",
    traceIds: ["t1"],
    hasMore: true,
  },
  matchesUnavailable: null,
};

let sent: { url: string; body: unknown }[];

const answering = (body: unknown) => {
  global.fetch = (async (input: string | URL, init?: RequestInit) => {
    sent.push({ url: String(input), body: JSON.parse(init?.body as string) as unknown });
    return new Response(JSON.stringify(body), { status: 200 });
  }) as typeof fetch;
};

const said = (): string =>
  [console.log, console.error, failed]
    .flatMap((print) => vi.mocked(print).mock.calls.flat())
    .join("\n");

beforeEach(() => {
  sent = [];
  failed.mockClear();
  vi.stubEnv("LANGWATCH_API_KEY", "test-key");
  vi.stubEnv("LANGWATCH_ENDPOINT", "http://localhost:5560");
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.spyOn(process, "exit").mockImplementation(() => {
    throw new ProcessExitError();
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("checkTriggerQueryCommand()", () => {
  /** @scenario "The CLI checks an automation's query before it is saved" */
  it("lists the newest traces the query matched", async () => {
    answering(CHECKED);

    const result = await checkTriggerQueryCommand({ query: QUERY, monitorId: "monitor_1" });
    result?.table();

    expect(sent).toEqual([
      {
        url: "http://localhost:5560/api/v1/triggers/check-query",
        body: { query: QUERY, monitorId: "monitor_1" },
      },
    ]);
    expect(result?.data).toEqual({ query: QUERY, ...CHECKED });
    expect(said()).toContain("The newest 1 it matched in the last 7 days, of more:");
    expect(said()).toContain("t1");
  });

  it("says why an alert's query lists no traces", async () => {
    answering({ ...CHECKED, kind: "ALERT", matches: null, matchesUnavailable: "value" });

    const result = await checkTriggerQueryCommand({ query: QUERY });
    result?.table();

    expect(said()).toContain("It reads one value, so it is an alert");
  });

  /** @scenario "A key that may not read what the query reads is told so" */
  it("names the permissions the key lacks", async () => {
    answering({ ...CHECKED, matches: null, matchesUnavailable: "permission" });

    const result = await checkTriggerQueryCommand({ query: QUERY });
    result?.table();

    expect(said()).toContain("needs analytics:view, and evaluations:view");
  });

  /** @scenario "The CLI fails the check of a query a save would refuse" */
  it("fails with the issues", async () => {
    answering({ valid: false, issues: [{ code: "monitor_mismatch", message: "Name monitor_1." }] });

    await expect(checkTriggerQueryCommand({ query: QUERY })).rejects.toThrow(ProcessExitError);

    expect(said()).toContain("Name monitor_1.");
  });

  it("asks for a query before any request", async () => {
    answering(CHECKED);

    await expect(checkTriggerQueryCommand({})).rejects.toThrow(ProcessExitError);

    expect(said()).toContain("Pass --query or --query-file");
    expect(sent).toEqual([]);
  });
});
