/**
 * @vitest-environment node
 * @see modules/evaluation/specs/exact-checks-on-code-engine.feature
 */
import { EXACT_CHECK_ENGINE_UNAVAILABLE, type ExactCheckType } from "@langwatch/evaluator-contract";
import { exactCheckProgramOf } from "@langwatch/evaluator-contract/exact-checks";
import {
  type FixedProgram,
  type StudioClientEvent,
  WorkflowEngineNotConfiguredError,
  WorkflowExecutionTimedOutError,
  type WorkflowRunAnswer,
} from "@langwatch/workflow-contract";
import { describe, expect, it } from "vitest";

import { EvaluatorExactCheckService } from "../evaluator-exact-check.service.ts";

const PASSED: WorkflowRunAnswer = { status: "success", result: { passed: true, score: 1 } };
/** A pattern, which only the sandbox judges. */
const RULES = { rules: [{ field: "output", rule: "matches_regex", value: "ref.nd" }] };
const PLAIN_RULES = { rules: [{ field: "output", rule: "contains", value: "refund" }] };

const failed = (type: string, message: string): WorkflowRunAnswer => ({
  status: "error",
  error: { type, message },
});

/** What fetch throws for a host name that does not resolve, or a service that is down. */
const unreachable = (code: "ENOTFOUND" | "ECONNREFUSED") => (): never => {
  const cause = Object.assign(new Error(`connect ${code} acme-nlp`), { code });
  throw new TypeError("fetch failed", { cause });
};

async function check({
  answer = () => PASSED,
  evaluatorType = "langevals/basic",
  settings = RULES,
  isBackground,
  data = { input: "where is it", output: "your refund" },
  isGuardrail = false,
  isDirectOnly = false,
}: {
  answer?: () => WorkflowRunAnswer;
  evaluatorType?: ExactCheckType;
  settings?: Record<string, unknown>;
  isBackground?: boolean;
  data?: Record<string, unknown>;
  isGuardrail?: boolean;
  isDirectOnly?: boolean;
}) {
  const events: StudioClientEvent[] = [];
  const programs: FixedProgram[] = [];
  const background: (boolean | undefined)[] = [];
  const service = EvaluatorExactCheckService.create({
    workflows: {
      executeFixedProgramSync: async ({ program }) => {
        programs.push(program);
        return answer();
      },
    },
    codeExecution: {
      execute: async ({ event, isBackground: asked }) => {
        events.push(event);
        background.push(asked);
        return answer();
      },
    },
    generateId: (kind) => `${kind}-id`,
  });
  const result = await service.execute({
    projectId: "project-1",
    evaluatorType,
    settings,
    timeoutMs: 30_000,
    isBackground,
    isGuardrail,
    isDirectOnly,
    data,
  });
  return { result, events, programs, background };
}

describe("given an exact check with its stored settings", () => {
  describe("when it runs", () => {
    /** @scenario "An exact check runs on the code engine under its stored type" */
    it("runs the program of those settings on the check's own fields", async () => {
      const { result, events } = await check({});

      expect(result).toEqual({ status: "processed", passed: true, score: 1 });
      const [event] = events;
      if (event?.type !== "execute_flow") throw new Error("expected an execute_flow event");
      const program = exactCheckProgramOf({ evaluatorType: "langevals/basic", settings: RULES });
      const code = event.payload.workflow.nodes.find((node) => node.type === "code");
      expect(code?.data.parameters).toContainEqual({
        identifier: "code",
        type: "code",
        value: program.kind === "code" ? program.config.code : undefined,
      });
      expect(event.payload.inputs).toEqual([{ input: "where is it", output: "your refund" }]);
    });

    /** @scenario "A queued online evaluation says that nobody waits for it" */
    it.each([true, undefined])(
      "starts a check with isBackground %s as it was asked",
      async (asked) => {
        expect((await check({ isBackground: asked })).background).toEqual([asked]);
      },
    );

    /** @scenario "Contexts reach the program as the list of texts langevals reads" */
    it("hands a context check its lists as they are", async () => {
      const data = { contexts: ["a", "b".repeat(1_000_001)], expected_contexts: ["a"] };
      const { events } = await check({ evaluatorType: "ragas/context_f1", settings: {}, data });

      const [event] = events;
      if (event?.type !== "execute_flow") throw new Error("expected an execute_flow event");
      expect(event.payload.inputs).toEqual([data]);
    });

    /** @scenario "An exact check carries no key and no project secret into the sandbox" */
    it("asks for no trace, sends no key or secret and stops the code at its limit", async () => {
      const { events } = await check({});

      const [event] = events;
      if (event?.type !== "execute_flow") throw new Error("expected an execute_flow event");
      expect(event.payload).toMatchObject({ do_not_trace: true, run_evaluations: false });
      expect(event.payload.workflow).not.toHaveProperty("api_key");
      expect(event.payload.workflow).not.toHaveProperty("secrets");
      const code = event.payload.workflow.nodes.find((node) => node.type === "code");
      expect(code?.data.parameters).toContainEqual({
        identifier: "timeout_ms",
        type: "int",
        value: 30_000,
      });
    });
  });
});

describe("given a guardrail, which holds a request open", () => {
  /** @scenario "A guardrail answers while its project's function is being updated" */
  it("runs the same keyless program off the project's own function", async () => {
    const guardrail = await check({ isGuardrail: true });
    const program = exactCheckProgramOf({ evaluatorType: "langevals/basic", settings: RULES });

    expect(guardrail.events).toEqual([]);
    expect(guardrail.programs).toEqual([
      {
        name: "langevals/basic",
        config: program.kind === "code" ? program.config : undefined,
        data: { input: "where is it", output: "your refund" },
        timeoutMs: 30_000,
      },
    ]);
    expect(guardrail.result).toEqual({ status: "processed", passed: true, score: 1 });
  });
});

describe("given a check this process can judge itself", () => {
  /** @scenario "A check answered in our process starts no code" */
  it.each([
    { isGuardrail: false },
    { isGuardrail: true },
    { isGuardrail: true, isDirectOnly: true },
  ])("answers basic rules and exact match with no run, for %j", async (call) => {
    const rules = await check({ ...call, settings: PLAIN_RULES });
    const match = await check({
      ...call,
      evaluatorType: "langevals/exact_match",
      settings: {},
      data: { input: "", output: "Paris", expected_output: "Rome" },
    });

    expect(rules).toEqual({
      result: { status: "processed", passed: true, score: 1 },
      events: [],
      programs: [],
      background: [],
    });
    expect(match).toMatchObject({
      result: { status: "processed", passed: false },
      events: [],
      programs: [],
    });
  });

  /** @scenario "A streamed chunk is judged in our process, or gets no verdict" */
  it("starts no code for a chunk whose check needs the sandbox", async () => {
    const { result, events, programs } = await check({ isGuardrail: true, isDirectOnly: true });

    expect([...events, ...programs]).toEqual([]);
    expect(result).toMatchObject({
      error_type: EXACT_CHECK_ENGINE_UNAVAILABLE,
      details: expect.stringContaining("after the model call"),
    });
  });
});

describe("given a server that cannot run the program", () => {
  describe("when an exact check runs", () => {
    /** @scenario "A server that cannot run the program says what it misses" */
    it.each([
      [
        "no NLP service",
        () => {
          throw new WorkflowEngineNotConfiguredError("no engine");
        },
      ],
      ["no NLP service", unreachable("ENOTFOUND")],
      [
        "running code is switched off",
        () => failed("code_runner_error", "code blocks are disabled: the interpreter is readable"),
      ],
      ["no Python to run it", () => failed("code_runner_unavailable", "no code runner configured")],
      [
        "no Python to run it",
        () => failed("code_runner_error", 'exec: "python3": executable file not found in $PATH'),
      ],
      [
        "no Python to run it",
        () => failed("code_runner_error", "fork/exec /opt/python3: no such file or directory"),
      ],
      [
        "no Python to run it",
        () => failed("code_runner_error", "fork/exec /opt/python3: permission denied"),
      ],
      [
        "no library it needs",
        () => failed("code_runner_error", "ModuleNotFoundError: No module named 'sqlglot'"),
      ],
    ])("answers that the engine is unavailable: %s", async (reason, answer) => {
      const { result } = await check({ answer });

      expect(result).toMatchObject({
        status: "error",
        error_type: EXACT_CHECK_ENGINE_UNAVAILABLE,
        details: expect.stringContaining(reason),
      });
    });

    /** @scenario "Settings the check does not accept are an error that says so" */
    it("runs nothing for settings the check does not accept", async () => {
      const { result, events } = await check({ settings: { rules: "refund" } });

      expect(events).toEqual([]);
      expect(result).toMatchObject({
        error_type: EXACT_CHECK_ENGINE_UNAVAILABLE,
        details: expect.stringContaining("correct its settings"),
      });
    });
  });
});

describe("given an NLP service that cannot be reached", () => {
  /** @scenario "An NLP service that is only down fails the run" */
  it("throws while the service is down, so the run is tried again", async () => {
    await expect(check({ answer: unreachable("ECONNREFUSED") })).rejects.toThrow("fetch failed");
  });

  /** @scenario "An NLP service that is only down fails the run" */
  it("throws a name that does not resolve only for a queued run", async () => {
    const answer = unreachable("ENOTFOUND");

    await expect(check({ answer, isBackground: true })).rejects.toThrow("fetch failed");
    expect((await check({ answer, isGuardrail: true })).result).toMatchObject({
      error_type: EXACT_CHECK_ENGINE_UNAVAILABLE,
    });
  });
});

describe("given a run that fails in another way", () => {
  /** @scenario "Code that raises is an error with Python's message" */
  it("answers Python's own message", async () => {
    const message = "error: missing ), unterminated subpattern at position 0";
    const { result } = await check({ answer: () => failed("code_runner_error", message) });

    expect(result).toMatchObject({ status: "error", details: message });
    expect(result).not.toMatchObject({ error_type: EXACT_CHECK_ENGINE_UNAVAILABLE });
  });

  /** @scenario "A failure of the code engine fails the evaluation" */
  it.each([
    "fork/exec /opt/python3: resource temporarily unavailable",
    "fork/exec /opt/python3: cannot allocate memory",
  ])("keeps an overloaded sandbox a failed run: %s", async (message) => {
    const { result } = await check({ answer: () => failed("code_runner_error", message) });

    expect(result).toMatchObject({ status: "error", details: message });
    expect(result).not.toMatchObject({ error_type: EXACT_CHECK_ENGINE_UNAVAILABLE });
  });

  /** @scenario "An exact check that gets no turn in the sandbox is tried again" */
  it("answers that the sandbox was busy, not that it is unavailable", async () => {
    const { result } = await check({ answer: () => failed("code_runner_busy", "no free slot") });

    expect(result).toMatchObject({ status: "error", error_type: "CodeRunnerBusy" });
  });

  /** @scenario "A failure of the code engine fails the evaluation" */
  it("lets an engine that did not answer in time throw", async () => {
    const answer = () => {
      throw new WorkflowExecutionTimedOutError({ timeoutMs: 1 });
    };

    await expect(check({ answer })).rejects.toMatchObject({ code: "workflow_execution_timed_out" });
  });
});
