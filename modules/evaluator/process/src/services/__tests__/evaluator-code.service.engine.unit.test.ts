/**
 * @vitest-environment node
 * @see modules/evaluation/specs/online-evaluation-code-engine.feature
 * @see modules/evaluation/specs/evaluator-test-on-rows.feature
 * @see modules/evaluation/specs/exact-checks-on-code-engine.feature
 */
import {
  EXACT_CHECK_ENGINE_UNAVAILABLE,
  type Evaluator,
  type SingleEvaluationResult,
} from "@langwatch/evaluator-contract";
import { exactCheckProgramOf } from "@langwatch/evaluator-contract/exact-checks";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type {
  StudioClientEvent,
  WorkflowApi,
  WorkflowRunAnswer,
} from "@langwatch/workflow-contract";
import { describe, expect, it } from "vitest";

import { MemoryEvaluatorRepository } from "../../repositories/memory/memory.evaluator.repository.ts";
import { EvaluatorCodeService } from "../evaluator-code.service.ts";

const PROJECT_ID = "project-1";
const EVALUATOR_ID = "evaluator-1";
const ENGINE_RUN = { timeoutMs: 30_000 };

const evaluator: Evaluator = {
  id: EVALUATOR_ID,
  projectId: PROJECT_ID,
  name: "Answer matches",
  slug: "answer-matches",
  type: "code",
  config: {
    code: "class Code:\n    def __call__(self, answer: str, expected: str):\n        ...\n",
    inputs: [
      { identifier: "answer", type: "str" },
      { identifier: "expected", type: "str" },
    ],
    outputs: [{ identifier: "passed", type: "bool" }],
  },
  workflowId: null,
  copiedFromEvaluatorId: null,
  archivedAt: null,
  createdAt: new Date(),
  updatedAt: new Date(),
};

function buildService(answer: WorkflowRunAnswer = { status: "success", result: { passed: true } }) {
  const started: StudioClientEvent[] = [];
  const service = EvaluatorCodeService.create({
    repository: MemoryEvaluatorRepository.create({ unversioned: [evaluator] }),
    workflows: createApiFixture<WorkflowApi>({ enrichStudioEvent: async ({ event }) => event }),
    codeExecution: {
      execute: async ({ event }) => {
        started.push(event);
        return answer;
      },
    },
    generateId: () => "fixed-id",
  });
  return { service, started };
}

const BOTH = { answer: "Paris", expected: "Paris" };

async function runEngine({
  answer,
  data = BOTH,
}: {
  answer?: WorkflowRunAnswer;
  data?: Record<string, unknown>;
}): Promise<{ result: SingleEvaluationResult; started: StudioClientEvent[] }> {
  const { service, started } = buildService(answer);
  const result = await service.execute({
    projectId: PROJECT_ID,
    evaluatorId: EVALUATOR_ID,
    data,
    engineRun: ENGINE_RUN,
  });
  return { result, started };
}

function payloadOf(event: StudioClientEvent | undefined) {
  if (event?.type !== "execute_flow") throw new Error("expected an execute_flow event");
  return event.payload;
}

function errorTypeOf(result: SingleEvaluationResult): string | undefined {
  return result.status === "error" ? result.error_type : undefined;
}

describe("Feature: An online evaluation runs inline code as its code engine", () => {
  describe("given a code engine run whose code reads answer and expected", () => {
    describe("when the evaluation supplies both", () => {
      /** @scenario Every variable the code reads reaches it by name */
      it("runs the code with answer and expected as its inputs", async () => {
        const { started } = await runEngine({});

        expect(payloadOf(started[0]).inputs).toEqual([{ answer: "Paris", expected: "Paris" }]);
      });

      /** @scenario The code engine asks the sandbox to stop the code after its time limit */
      it("carries the time limit on the code node as timeout_ms", async () => {
        const { started } = await runEngine({});

        const code = payloadOf(started[0]).workflow.nodes.find((node) => node.type === "code");
        expect(code?.data.parameters).toContainEqual({
          identifier: "timeout_ms",
          type: "int",
          value: 30_000,
        });
      });
    });

    describe("when the evaluation supplies only answer", () => {
      /** @scenario A variable the evaluation does not supply fails the run before the code starts */
      it("starts no code and records CodeVariableMissing naming expected", async () => {
        const { result, started } = await runEngine({ data: { answer: "Paris" } });

        expect(started).toHaveLength(0);
        expect(errorTypeOf(result)).toBe("CodeVariableMissing");
        expect(result.details).toContain('"expected"');
        expect(result.details).not.toContain('"answer"');
      });
    });

    describe("when the evaluation maps expected but the trace has no value at its source", () => {
      /** @scenario A variable mapped to a source the trace lacks fails the run before the code starts */
      it("starts no code and records CodeVariableMissing naming expected", async () => {
        const { result, started } = await runEngine({
          data: { answer: "Paris", expected: undefined },
        });

        expect(started).toHaveLength(0);
        expect(errorTypeOf(result)).toBe("CodeVariableMissing");
        expect(result.details).toContain('"expected"');
      });
    });

    describe("when the evaluation supplies expected as empty text, 0 or None", () => {
      /** @scenario Empty text, 0 and None are values the code receives */
      it.each([
        ["", ""],
        [0, "0"],
        [null, ""],
      ])("runs the code with expected %j as the text %j", async (expected, text) => {
        const { result, started } = await runEngine({ data: { answer: "Paris", expected } });

        expect(result.status).toBe("processed");
        expect(payloadOf(started[0]).inputs).toEqual([{ answer: "Paris", expected: text }]);
      });
    });
  });

  describe("given code no evaluator holds yet", () => {
    const unsaved = {
      code: "class Code:\n    def __call__(self, answer: str, expected: str):\n        return True\n",
      inputs: [
        { identifier: "answer", type: "str" },
        { identifier: "expected", type: "str" },
      ],
      outputs: [{ identifier: "passed", type: "bool" }],
    };
    const runUnsaved = async (data: Record<string, unknown>) => {
      const { service, started } = buildService();
      const result = await service.execute({
        projectId: PROJECT_ID,
        evaluatorId: "",
        unsaved,
        data,
        engineRun: ENGINE_RUN,
      });
      return { result, started };
    };

    /** @scenario "Code runs before it is saved" */
    it("runs it in the sandbox with the engine's time limit", async () => {
      const { result, started } = await runUnsaved(BOTH);

      expect(result).toMatchObject({ status: "processed", passed: true });
      const code = payloadOf(started[0]).workflow.nodes.find((node) => node.type === "code");
      expect(code?.data.parameters).toEqual([
        { identifier: "code", type: "code", value: unsaved.code },
        { identifier: "timeout_ms", type: "int", value: 30_000 },
      ]);
    });

    /** @scenario "Unsaved code missing a variable fails the row before the code starts" */
    it("starts no code when a variable is missing", async () => {
      const { result, started } = await runUnsaved({ answer: "Paris" });

      expect(started).toHaveLength(0);
      expect(errorTypeOf(result)).toBe("CodeVariableMissing");
      expect(result.details).toContain('"expected"');
    });
  });

  describe("given code that is the untouched exact match program", () => {
    const program = exactCheckProgramOf({ evaluatorType: "langevals/exact_match", settings: {} });
    if (program.kind !== "code") throw new Error("the settings were refused");
    const { config } = program;
    const runOf = async (code: string) => {
      const { service, started } = buildService();
      const result = await service.execute({
        projectId: PROJECT_ID,
        evaluatorId: "",
        unsaved: { ...config, code },
        data: { output: "Paris", expected_output: "Rome" },
        engineRun: ENGINE_RUN,
      });
      return { result, started };
    };

    /** @scenario "A check answered in our process starts no code" */
    it("answers with no run", async () => {
      const { result, started } = await runOf(config.code);

      expect(result).toMatchObject({ status: "processed", passed: false, score: 0 });
      expect(started).toEqual([]);
    });

    /** @scenario "A check with changed code runs in the sandbox" */
    it("runs the code once a line of it is changed", async () => {
      const { result, started } = await runOf(config.code + "\n# mine\n");

      expect(result).toMatchObject({ status: "processed", passed: true });
      expect(started).toHaveLength(1);
    });
  });

  describe("given code that is the untouched program of a context check", () => {
    const program = exactCheckProgramOf({ evaluatorType: "ragas/context_recall", settings: {} });
    if (program.kind !== "code") throw new Error("the settings were refused");
    const unsaved = program.config;

    /** @scenario "A check answered in our process starts no code" */
    it("answers from the lists it is given, with no run", async () => {
      const { service, started } = buildService();
      const data = { contexts: ["Paris"], expected_contexts: ["Paris", "Rome"] };
      const run = { projectId: PROJECT_ID, evaluatorId: "", unsaved, data };

      expect(await service.execute(run)).toMatchObject({ status: "processed", score: 0.5 });
      expect(started).toEqual([]);
    });

    /** @scenario "Contexts that take long to compare run in the sandbox" */
    it("hands lists that take long to compare to the sandbox as JSON text", async () => {
      const { service, started } = buildService();
      const contexts = Array.from({ length: 400 }, () => "a");
      const data = { contexts, expected_contexts: contexts };
      await service.execute({ projectId: PROJECT_ID, evaluatorId: "", unsaved, data });

      const text = JSON.stringify(contexts);
      expect(payloadOf(started[0]).inputs).toEqual([{ contexts: text, expected_contexts: text }]);
    });
  });

  describe("given a code evaluator run without the code engine's checks", () => {
    /** @scenario Outside the code engine a missing variable still reads as empty text */
    it("runs the code with expected as empty text and no time limit of its own", async () => {
      const { service, started } = buildService();

      await service.execute({
        projectId: PROJECT_ID,
        evaluatorId: EVALUATOR_ID,
        data: { answer: "Paris" },
      });

      const payload = payloadOf(started[0]);
      expect(payload.inputs).toEqual([{ answer: "Paris", expected: "" }]);
      const code = payload.workflow.nodes.find((node) => node.type === "code");
      expect(code?.data.parameters?.map(({ identifier }) => identifier)).toEqual(["code"]);
    });

    /** @scenario Outside the code engine returned fields are still coerced */
    it("coerces a string passed and score", async () => {
      const { service } = buildService({
        status: "success",
        result: { passed: "true", score: "0.5" },
      });

      const result = await service.execute({
        projectId: PROJECT_ID,
        evaluatorId: EVALUATOR_ID,
        data: BOTH,
      });

      expect(result).toMatchObject({ status: "processed", passed: true, score: 0.5 });
    });
  });

  describe("given a code engine run whose code fails", () => {
    /** @scenario Code stopped at its time limit records a timeout */
    it("records CodeTimeout when the sandbox stopped it", async () => {
      const { result } = await runEngine({
        answer: {
          status: "error",
          error: {
            type: "code_block_timeout",
            message: "the code block ran past its time limit and was stopped",
          },
        },
      });

      expect(errorTypeOf(result)).toBe("CodeTimeout");
      expect(result.details).toBe(
        "The code timed out and was stopped. The limit is 30 s, or the engine's own limit where that is shorter.",
      );
    });

    /** @scenario Code that does not compile records a syntax error */
    it("records CodeSyntaxError with Python's message and line", async () => {
      const message = "SyntaxError: invalid syntax (<code-block>, line 3)";
      const { result } = await runEngine({
        answer: { status: "error", error: { type: "code_runner_error", message } },
      });

      expect(errorTypeOf(result)).toBe("CodeSyntaxError");
      expect(result.details).toBe(message);
    });

    /** @scenario Code that raises records the exception */
    it("records CodeRaised with the exception's message and traceback", async () => {
      const { result } = await runEngine({
        answer: {
          status: "error",
          error: {
            type: "code_runner_error",
            message: "ValueError: no answer",
            traceback: "Traceback (most recent call last): ...",
          },
        },
      });

      expect(result).toEqual({
        status: "error",
        error_type: "CodeRaised",
        details: "ValueError: no answer",
        traceback: ["Traceback (most recent call last): ..."],
      });
    });

    /** @scenario A SyntaxError raised while the code runs records the exception */
    it("records CodeRaised for a SyntaxError that names another file", async () => {
      const message = "SyntaxError: invalid syntax (<unknown>, line 1)";
      const { result } = await runEngine({
        answer: { status: "error", error: { type: "code_runner_error", message } },
      });

      expect(errorTypeOf(result)).toBe("CodeRaised");
      expect(result.details).toBe(message);
    });

    /** @scenario "Code that got no turn in the sandbox answers that it was busy" */
    it("answers CodeRunnerBusy, with and without the code engine's checks", async () => {
      const busy: WorkflowRunAnswer = {
        status: "error",
        error: { type: "code_runner_busy", message: "too many code blocks" },
      };
      const { result } = await runEngine({ answer: busy });
      const { service } = buildService(busy);
      const unchecked = await service.execute({
        projectId: PROJECT_ID,
        evaluatorId: EVALUATOR_ID,
        data: BOTH,
      });

      expect(errorTypeOf(result)).toBe("CodeRunnerBusy");
      expect(unchecked).toEqual(result);
    });

    /** @scenario A server that runs no code says so in plain words */
    it.each([
      "code blocks are disabled: this LangWatch server cannot run code, ask your administrator",
      "code blocks are disabled: process 12 holds SOME_VARIABLE",
    ])("says running code is switched off for %j", async (message) => {
      const { result } = await runEngine({
        answer: { status: "error", error: { type: "code_runner_error", message, traceback: "t" } },
      });

      expect(result).toEqual({
        status: "error",
        error_type: EXACT_CHECK_ENGINE_UNAVAILABLE,
        details:
          "This check runs as code, and running code is switched off on this LangWatch server.",
        traceback: [],
      });
    });

    /** @scenario A failure of the engine itself is not blamed on the code */
    it("records CodeEngineFailed with the sandbox's message", async () => {
      const message = "the code block returned no result";
      const { result } = await runEngine({
        answer: { status: "error", error: { type: "code_runner_error", message } },
      });

      expect(errorTypeOf(result)).toBe("CodeEngineFailed");
      expect(result.details).toBe(message);
    });

    /** @scenario "A code evaluator or a workflow this server cannot run says what is missing" */
    it("names the missing Python where the server has no code runner", async () => {
      const message = "ValueError: the code runner is not configured";
      const { result } = await runEngine({
        answer: { status: "error", error: { type: "code_runner_unavailable", message } },
      });

      expect(errorTypeOf(result)).toBe(EXACT_CHECK_ENGINE_UNAVAILABLE);
      expect(result.details).toContain("no Python to run it");
    });
  });

  describe("given a code engine run whose code returns a result", () => {
    /** @scenario A result whose fields have their types is recorded as returned */
    it("records passed, score and details as returned", async () => {
      const { result } = await runEngine({
        answer: {
          status: "success",
          result: { passed: true, score: 0.8, details: "exact match", label: null },
        },
      });

      expect(result).toEqual({
        status: "processed",
        passed: true,
        score: 0.8,
        details: "exact match",
      });
    });

    /** @scenario A passed that is not True or False fails the run */
    it("records CodeResultInvalid naming passed and no verdict", async () => {
      const { result } = await runEngine({
        answer: { status: "success", result: { passed: "yes", score: 1 } },
      });

      expect(errorTypeOf(result)).toBe("CodeResultInvalid");
      expect(result.details).toContain("passed");
      expect(result).not.toHaveProperty("passed");
    });

    /** @scenario A score that is not a number fails the run */
    it.each([["high"], [true]])("records CodeResultInvalid for score %s", async (score) => {
      const { result } = await runEngine({ answer: { status: "success", result: { score } } });

      expect(errorTypeOf(result)).toBe("CodeResultInvalid");
      expect(result.details).toContain("score");
    });

    /** @scenario A result with none of passed, score or label fails the run */
    it.each([[{ details: "looked fine" }], [{}]])(
      "records CodeResultInvalid for %j",
      async (returned) => {
        const { result } = await runEngine({ answer: { status: "success", result: returned } });

        expect(errorTypeOf(result)).toBe("CodeResultInvalid");
      },
    );
  });
});
