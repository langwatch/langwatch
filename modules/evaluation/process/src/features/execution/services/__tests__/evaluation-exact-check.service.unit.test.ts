import type { GuardrailCheckDirection } from "@langwatch/evaluation-contract";
/**
 * @vitest-environment node
 * @see modules/evaluation/specs/exact-checks-on-code-engine.feature
 */
import {
  AVAILABLE_EVALUATORS,
  CODE_ENGINE_ERROR_TYPES,
  EXACT_CHECK_ENGINE_UNAVAILABLE,
  type EvaluatorApi,
  type ExactCheckType,
  type NativeEvaluatorExecutionInput,
  type SingleEvaluationResult,
} from "@langwatch/evaluator-contract";
import { createTestLogger } from "@langwatch/test-harness";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import {
  WorkflowExecutionFailedError,
  WorkflowExecutionTimedOutError,
} from "@langwatch/workflow-contract";
import { describe, expect, it } from "vitest";

import { EvaluationExactCheckService } from "../evaluation-exact-check.service.ts";
import type { EvaluationLangevalsRunService } from "../evaluation-langevals-run.service.ts";

const PASSED: SingleEvaluationResult = { status: "processed", passed: true, score: 1 };
const FROM_LANGEVALS: SingleEvaluationResult = { ...PASSED, details: "from langevals" };
const DATA = { input: "a private question", output: "a private answer", expected_output: "x" };
const SETTINGS = { case_sensitive: true };

const unavailable = (details: string): SingleEvaluationResult => ({
  status: "error",
  error_type: EXACT_CHECK_ENGINE_UNAVAILABLE,
  details,
  traceback: [],
});

function exactCheck({
  answer = () => PASSED,
  evaluatorType = "langevals/exact_match",
  data = DATA,
  isGuardrail = false,
  guardrailDirection,
}: {
  answer?: () => SingleEvaluationResult;
  evaluatorType?: ExactCheckType;
  data?: Record<string, unknown>;
  isGuardrail?: boolean;
  guardrailDirection?: GuardrailCheckDirection;
} = {}) {
  const { logger, lines } = createTestLogger();
  const codeRuns: NativeEvaluatorExecutionInput[] = [];
  const langevalsRuns: Parameters<EvaluationLangevalsRunService["run"]>[0][] = [];
  const recorded: { status: string }[] = [];
  const service = EvaluationExactCheckService.create({
    evaluators: createApiFixture<EvaluatorApi>({
      executeNative: async (input) => {
        codeRuns.push(input);
        return answer();
      },
      augmentResult: ({ result }) => result,
    }),
    langevalsRun: {
      run: async (input) => {
        langevalsRuns.push(input);
        return FROM_LANGEVALS;
      },
    },
    telemetry: { record: (line) => recorded.push(line) },
    logger,
  });
  const run = () =>
    service.run({
      evaluatorType,
      evaluator: AVAILABLE_EVALUATORS[evaluatorType]!,
      projectId: "project-1",
      data,
      settings: SETTINGS,
      idempotencyKey: "key-1",
      signal: undefined,
      droppedCategories: [],
      onlineEvaluation: undefined,
      isGuardrail,
      guardrailDirection,
    });
  return { run, codeRuns, langevalsRuns, recorded, lines };
}

describe("given a code engine that runs the program", () => {
  /** @scenario "An exact check runs on the code engine under its stored type" */
  it("gives its verdict, without langevals", async () => {
    const { run, codeRuns, langevalsRuns, recorded } = exactCheck();

    expect(await run()).toEqual(PASSED);
    expect(codeRuns).toEqual([
      {
        evaluatorType: "langevals/exact_match",
        data: DATA,
        exactCheck: {
          projectId: "project-1",
          settings: SETTINGS,
          timeoutMs: 30_000,
          isGuardrail: false,
          isDirectOnly: false,
          signal: undefined,
        },
      },
    ]);
    expect(langevalsRuns).toEqual([]);
    expect(recorded).toMatchObject([{ status: "processed" }]);
  });

  /** @scenario "Values that are not text reach the program as the text langevals reads" */
  it("sends numbers and booleans as their JSON text", async () => {
    const { run, codeRuns } = exactCheck({ data: { output: 42, expected_output: true } });

    await run();

    expect(codeRuns[0]?.data).toEqual({ input: "", output: "42", expected_output: "true" });
  });

  /** @scenario "An exact match with no text to compare is refused" */
  it.each([
    { missing: "output", data: { expected_output: "x" } },
    { missing: "output", data: { output: null, expected_output: "x" } },
    { missing: "expected_output", data: { output: "x" } },
    { missing: "expected_output", data: { output: "x", expected_output: null } },
    { missing: "output", data: {} },
  ])("refuses an exact match of $data, naming $missing", async ({ missing, data }) => {
    const { run, codeRuns, langevalsRuns } = exactCheck({ data });

    await expect(run()).rejects.toMatchObject({
      code: "evaluator_missing_field",
      meta: { field: missing },
    });
    expect([...codeRuns, ...langevalsRuns]).toEqual([]);
  });

  /** @scenario "An exact match with no text to compare is refused" */
  it("compares an empty text, which is a value", async () => {
    const { run, codeRuns } = exactCheck({ data: { output: "", expected_output: "x" } });

    expect(await run()).toEqual(PASSED);
    expect(codeRuns[0]?.data).toEqual({ input: "", output: "", expected_output: "x" });
  });

  /** @scenario "The other checks read a missing text as empty" */
  it.each(["langevals/basic", "langevals/competitor_blocklist"] as const)(
    "runs %s on a trace with no input and no output",
    async (evaluatorType) => {
      const { run, codeRuns } = exactCheck({ evaluatorType, data: { output: null } });

      expect(await run()).toEqual(PASSED);
      expect(codeRuns[0]?.data).toEqual({ input: "", output: "", expected_output: "" });
    },
  );

  /** @scenario "An answer that is empty is skipped by the format check" */
  it.each([undefined, ""])("skips a format check of %j", async (output) => {
    const { run, codeRuns, langevalsRuns } = exactCheck({
      evaluatorType: "langevals/valid_format",
      data: { output },
    });

    expect(await run()).toEqual({ status: "skipped", details: "Output is empty" });
    expect([...codeRuns, ...langevalsRuns]).toEqual([]);
  });
});

describe("given a check of retrieved contexts", () => {
  const contexts = [{ document_id: "doc-1", content: "Returns within 30 days." }, ""];

  /** @scenario "Contexts reach the program as the list of texts langevals reads" */
  it.each(["ragas/context_precision", "ragas/context_recall", "ragas/context_f1"] as const)(
    "sends %s the texts of both lists",
    async (evaluatorType) => {
      const { run, codeRuns, langevalsRuns } = exactCheck({
        evaluatorType,
        data: { contexts, expected_contexts: '["Returns within 30 days."]' },
      });

      await run();

      expect(codeRuns).toMatchObject([
        {
          data: {
            contexts: ["Returns within 30 days."],
            expected_contexts: ["Returns within 30 days."],
          },
        },
      ]);
      expect(langevalsRuns).toEqual([]);
    },
  );

  /** @scenario "Contexts reach the program as the list of texts langevals reads" */
  it("refuses a list that is missing, and compares one that is empty", async () => {
    const evaluatorType = "ragas/context_recall";
    const missing = exactCheck({ evaluatorType, data: { contexts } });
    const empty = exactCheck({ evaluatorType, data: { contexts, expected_contexts: [] } });

    await expect(missing.run()).rejects.toMatchObject({ code: "evaluator_missing_field" });
    expect(missing.codeRuns).toEqual([]);
    await empty.run();
    expect(empty.codeRuns).toMatchObject([{ data: { expected_contexts: [] } }]);
  });
});

describe("given a guardrail", () => {
  /** @scenario "A guardrail runs on the code engine within its own time" */
  it.each(["request", "response", undefined] as const)(
    "runs the program and stops it after 10 seconds, direction %s",
    async (guardrailDirection) => {
      const { run, codeRuns, langevalsRuns } = exactCheck({
        isGuardrail: true,
        guardrailDirection,
      });

      expect(await run()).toEqual(PASSED);
      expect(codeRuns).toMatchObject([
        { exactCheck: { timeoutMs: 10_000, isGuardrail: true, isDirectOnly: false } },
      ]);
      expect(langevalsRuns).toEqual([]);
    },
  );
});

describe("given a guardrail on a streamed chunk", () => {
  const chunk = { isGuardrail: true, guardrailDirection: "stream_chunk" } as const;

  /** @scenario "A streamed chunk is judged in our process, or stays on langevals" */
  it("asks for an answer with no code run, and gives it", async () => {
    const { run, codeRuns, langevalsRuns } = exactCheck(chunk);

    expect(await run()).toEqual(PASSED);
    expect(codeRuns).toMatchObject([{ exactCheck: { isDirectOnly: true } }]);
    expect(langevalsRuns).toEqual([]);
  });

  /** @scenario "A streamed chunk is judged in our process, or stays on langevals" */
  it("asks langevals when the check needs the sandbox", async () => {
    const { run } = exactCheck({ ...chunk, answer: () => unavailable("no_time_for_the_sandbox") });

    expect(await run()).toEqual(FROM_LANGEVALS);
  });
});

describe("given a call langevals answers", () => {
  /** @scenario "A server that cannot run the program uses langevals" */
  it("sends langevals the same data and settings, and logs why without the texts", async () => {
    const { run, langevalsRuns, recorded, lines } = exactCheck({
      answer: () => unavailable("code_blocks_disabled"),
    });

    expect(await run()).toEqual(FROM_LANGEVALS);
    expect(langevalsRuns).toMatchObject([
      { data: DATA, settings: SETTINGS, idempotencyKey: "key-1" },
    ]);
    expect(recorded).toEqual([]);
    expect(JSON.stringify(lines)).toContain("code_blocks_disabled");
    expect(JSON.stringify(lines)).not.toContain("private");
  });

  /** @scenario "Settings the check does not accept go to langevals" */
  it("sends langevals settings the check does not accept", async () => {
    const { run } = exactCheck({ answer: () => unavailable("settings_not_accepted") });

    expect(await run()).toEqual(FROM_LANGEVALS);
  });
});

describe("given a code engine that fails", () => {
  /** @scenario "Another failure of the code engine does not move the check to langevals" */
  it.each([
    ["a timeout", new WorkflowExecutionTimedOutError({ timeoutMs: 9 }), { httpStatus: 502 }],
    ["no connection", new TypeError("fetch failed"), { httpStatus: 503, retryable: true }],
    [
      "an engine that is starting",
      new WorkflowExecutionFailedError({ meta: { upstreamStatus: 503 } }),
      { httpStatus: 503, retryable: true },
    ],
    [
      "an engine with no room for the run",
      new WorkflowExecutionFailedError({ meta: { upstreamStatus: 429 } }),
      { httpStatus: 503, retryable: true, meta: { retryAfterMs: 5_000 } },
    ],
    [
      "a failed request",
      new WorkflowExecutionFailedError({ meta: { upstreamStatus: 500 } }),
      { httpStatus: 502, meta: { httpStatus: 500 } },
    ],
  ])("fails as a langevals failure does on %s", async (_name, error, expected) => {
    const { run, langevalsRuns, recorded } = exactCheck({
      answer: () => {
        throw error;
      },
    });

    await expect(run()).rejects.toMatchObject({ code: "evaluator_execution_error", ...expected });
    expect(langevalsRuns).toEqual([]);
    expect(recorded).toMatchObject([{ status: "error" }]);
  });

  /** @scenario "An exact check that gets no turn in the sandbox is tried again" */
  it("asks for another try when too many code runs are in progress", async () => {
    const { run, langevalsRuns, recorded } = exactCheck({
      answer: () => ({
        status: "error",
        error_type: CODE_ENGINE_ERROR_TYPES.busy,
        details: "Too many code evaluators are running at once.",
        traceback: [],
      }),
    });

    await expect(run()).rejects.toMatchObject({
      code: "evaluator_execution_error",
      httpStatus: 503,
      retryable: true,
      meta: { retryAfterMs: 5_000 },
    });
    expect(langevalsRuns).toEqual([]);
    expect(recorded).toMatchObject([{ status: "error" }]);
  });

  /** @scenario "A text too large for the code engine is skipped" */
  it("refuses a text the engine cannot take, as langevals did", async () => {
    const { run, langevalsRuns, recorded } = exactCheck({
      answer: () => {
        throw new WorkflowExecutionFailedError({ meta: { upstreamStatus: 413 } });
      },
    });

    await expect(run()).rejects.toMatchObject({ code: "evaluator_input_too_large" });
    expect(langevalsRuns).toEqual([]);
    expect(recorded).toMatchObject([{ status: "skipped" }]);
  });
});
