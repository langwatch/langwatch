/**
 * `evaluator test` against a stand-in for the REST answers.
 * @see specs/evaluators/evaluator-cli.feature
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { EvaluatorsApiService } from "@/client-sdk/services/evaluators";

vi.mock("@/client-sdk/services/evaluators", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, EvaluatorsApiService: vi.fn() };
});

vi.mock("../../../utils/apiKey", () => ({
  resolveCredentials: vi.fn(async () => ({ apiKey: "test-key", source: "env" })),
}));

import { applyOutputContext, resolveOutputOptions } from "../../../utils/output";
import { testEvaluatorCommand } from "../test";
import type { EvaluatorTestFlags } from "../testFlags";

class ProcessExitError extends Error {}

const LATE = { variables: { input: "Where is my order?" }, expected: "true" };
const REFUND = { variables: { input: "Refund me now!" }, expected: "false" };
const row = (rowId: string, agrees: boolean) => ({
  rowId,
  variables: LATE.variables,
  status: "processed",
  passed: true,
  score: null,
  label: null,
  details: null,
  costUsd: 0.0004,
  expected: String(agrees),
  agrees,
});
const ANSWER = {
  rows: [row("1", true), row("2", false)],
  agreement: { matched: 1, compared: 2 },
  limitUsd: 0.5,
  totalCostUsd: 0.0008,
  judgeCalls: 2,
  unknownCostCalls: 0,
  stoppedAtLimit: false,
  hasLateCosts: false,
};

const service = {
  get: vi.fn(async () => ({ id: "evaluator_1", name: "Order late", slug: "order-late" })),
  getAll: vi.fn(async () => []),
  test: vi.fn(async (_body: unknown): Promise<unknown> => ANSWER),
};

let folder: string;

const printed = (result: unknown): string => {
  vi.mocked(console.log).mockClear();
  (result as { table: () => void }).table();
  return vi
    .mocked(console.log)
    .mock.calls.map((call) => call.join(" "))
    .join("\n");
};

beforeEach(() => {
  vi.clearAllMocks();
  folder = mkdtempSync(join(tmpdir(), "evaluator-test-"));
  vi.mocked(EvaluatorsApiService).mockImplementation(function () {
    return service as unknown as EvaluatorsApiService;
  });
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.spyOn(process, "exit").mockImplementation(() => {
    throw new ProcessExitError();
  });
});

afterEach(() => {
  rmSync(folder, { recursive: true });
  vi.restoreAllMocks();
});

describe("testEvaluatorCommand()", () => {
  /** @scenario Test a saved evaluator on rows with the answers I expect */
  it("sends the rows and shows each verdict beside its expected answer, and the cost", async () => {
    const result = await testEvaluatorCommand("order-late", {
      row: [JSON.stringify(LATE), JSON.stringify(REFUND)],
      version: "2",
      limitUsd: "0.5",
    });
    const text = printed(result);

    expect(service.test.mock.calls).toEqual([
      [{ evaluatorId: "evaluator_1", evaluatorVersion: 2, rows: [LATE, REFUND], limitUsd: 0.5 }],
    ]);
    expect(text).toContain("1 of 2 match the expected answers");
    expect(text).toContain("0.0008 USD (2 judge calls, limit 0.5 USD)");
  });

  /** @scenario Test the version named in the reference */
  it.each([
    ["order-late:2", { evaluatorVersion: 2 }],
    ["evaluator_1:production", { evaluatorLabel: "production" }],
  ])("runs the version %s names", async (reference, version) => {
    const result = await testEvaluatorCommand(reference, { row: [JSON.stringify(LATE)] });

    expect(service.test.mock.calls).toEqual([
      [{ evaluatorId: "evaluator_1", ...version, rows: [LATE] }],
    ]);
    expect(printed(result)).toContain("Expected");
  });

  /** @scenario Test an evaluator that is not saved on a file of rows */
  it.each([
    ["a JSON array", JSON.stringify([LATE, REFUND])],
    ["one row a line", `${JSON.stringify(LATE)}\n${JSON.stringify(REFUND)}\n`],
  ])("reads %s", async (_shape, text) => {
    const rowsFile = join(folder, "rows.json");
    writeFileSync(rowsFile, text);

    await testEvaluatorCommand(undefined, {
      type: "langevals/exact_match",
      settings: '{"case_sensitive":true}',
      rowsFile,
    });

    expect(service.test.mock.calls).toEqual([
      [
        {
          evaluator: {
            evaluatorType: "langevals/exact_match",
            settings: { case_sensitive: true },
          },
          rows: [LATE, REFUND],
        },
      ],
    ]);
    expect(service.get).not.toHaveBeenCalled();
  });

  /** @scenario A test of an evaluator that calls no model costs nothing */
  it("shows no cost for a free evaluator, not an unknown one", async () => {
    service.test.mockResolvedValueOnce({
      ...ANSWER,
      rows: [{ ...row("1", true), costUsd: null }],
      limitUsd: null,
      totalCostUsd: 0,
    });

    const text = printed(await testEvaluatorCommand("order-late", { row: [JSON.stringify(LATE)] }));

    expect(text).toContain("0.00 USD (2 judge calls)");
    expect(text).not.toContain("unknown");
  });

  /** @scenario An evaluator test whose cost cannot be read says so */
  it("says the cost is unknown and what caps the run", async () => {
    service.test.mockResolvedValueOnce({ ...ANSWER, totalCostUsd: null, unknownCostCalls: 2 });

    const text = printed(
      await testEvaluatorCommand("order-late", { row: [JSON.stringify(LATE)], limitUsd: "0.5" }),
    );

    expect(text).toContain("unknown (2 judge calls");
    expect(text).toContain("only the number of rows caps them");
  });

  /** @scenario A paid evaluator test that failed on the server is not simply retried */
  it.each([
    [502, true],
    [400, false],
  ])("warns of a second paid run after a %s: %s", async (status, warns) => {
    service.test.mockRejectedValueOnce(
      Object.assign(new Error("It broke"), { httpStatus: status, code: "internal_error" }),
    );
    await applyOutputContext(resolveOutputOptions({ output: "json" }, {}));

    const run = testEvaluatorCommand("order-late", {
      row: [JSON.stringify(LATE)],
      limitUsd: "0.5",
    });
    await expect(run).rejects.toThrow(ProcessExitError);
    await applyOutputContext(resolveOutputOptions({}, {}));

    const shown = vi.mocked(console.log).mock.calls.join(" ");
    expect(shown.includes("is a new paid run")).toBe(warns);
  });

  /** @scenario A wrong flag of an evaluator test is refused before any request */
  it.each<[string | undefined, EvaluatorTestFlags, string]>([
    [undefined, { row: [JSON.stringify(LATE)] }, "Name a saved evaluator, or pass --type"],
    ["order-late", { type: "langevals/llm_boolean" }, "not both"],
    [undefined, { type: "langevals/llm_boolean", label: "production" }, "need a saved evaluator"],
    ["order-late", {}, "Pass --row"],
    ["order-late", { row: ['{"input":"hi"}'] }, "--row must be a JSON object such as"],
    ["order-late", { row: ["nonsense"] }, "--row must be a JSON object such as"],
    ["order-late", { row: [JSON.stringify(LATE)], limitUsd: "0" }, "--limit-usd must be"],
    ["order-late", { rowsFile: "/no/such/file" }, "Could not read the rows file"],
  ])("refuses %s with %o", async (reference, flags, message) => {
    await expect(testEvaluatorCommand(reference, flags)).rejects.toThrow(ProcessExitError);

    const said = [...vi.mocked(console.log).mock.calls, ...vi.mocked(console.error).mock.calls];
    expect(said.flat().join("\n")).toContain(message);
    expect(service.test).not.toHaveBeenCalled();
  });
});
