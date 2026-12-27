/**
 * @vitest-environment node
 * @see modules/evaluation/specs/exact-checks-on-code-engine.feature
 */
import {
  type FixedProgram,
  type StudioClientEvent,
  WorkflowExecutionFailedError,
  WorkflowExecutionTimedOutError,
  type WorkflowRunAnswer,
} from "@langwatch/workflow-contract";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { WorkflowFixedProgramService } from "../workflow-fixed-program.service.ts";

const logged = vi.hoisted(() => [] as unknown[][]);
vi.mock("@langwatch/observability", async (importOriginal) => {
  const keep = (...args: unknown[]) => void logged.push(args);
  const logger = { debug: keep, info: keep, warn: keep, error: keep };
  return { ...(await importOriginal<object>()), createLogger: () => logger };
});

beforeEach(() => {
  logged.length = 0;
});

const answerOf = (from: string): WorkflowRunAnswer => ({ status: "success", result: { from } });

const PROGRAM: FixedProgram = {
  name: "langevals/basic",
  config: {
    code: "class Code: ...",
    inputs: [{ identifier: "output", type: "str" }],
    outputs: [],
  },
  data: { output: "your refund", token: "not declared" },
  timeoutMs: 10_000,
};

function programs({
  shared,
  signal,
}: {
  /** What the shared engine does; null is a deployment without one. */
  shared: (() => WorkflowRunAnswer) | null;
  signal?: AbortSignal;
}) {
  const asked: string[] = [];
  const events: StudioClientEvent[] = [];
  const engine = (name: string, answer: () => WorkflowRunAnswer) => ({
    execute: async ({ event }: { event: StudioClientEvent }) => {
      asked.push(name);
      events.push(event);
      return answer();
    },
  });
  const service = WorkflowFixedProgramService.create({
    shared: shared ? engine("shared", shared) : undefined,
    project: engine("project", () => answerOf("project")),
    generateId: (kind) => `${kind}-id`,
  });
  const run = async () =>
    service.execute({
      projectId: "project-1",
      program: PROGRAM,
      ...(signal ? { signal } : {}),
    });
  return { run, asked, events };
}

const throwing = (error: Error) => (): never => {
  throw error;
};

describe("given a deployment with a shared engine beside its projects' functions", () => {
  /** @scenario "A guardrail answers while its project's function is being updated" */
  it("asks the shared engine only", async () => {
    const { run, asked } = programs({ shared: () => answerOf("shared") });

    expect(await run()).toEqual(answerOf("shared"));
    expect(asked).toEqual(["shared"]);
  });

  /** @scenario "A guardrail the shared service does not take runs on the project's function" */
  it.each([
    ["is unreachable", "TypeError", throwing(new TypeError("fetch failed"))],
    [
      "answers 503",
      "workflow_execution_failed",
      throwing(new WorkflowExecutionFailedError({ meta: { upstreamStatus: 503 } })),
    ],
    [
      "has every run slot taken",
      "code_runner_busy",
      (): WorkflowRunAnswer => ({
        status: "error",
        error: { type: "code_runner_busy", message: "no free slot" },
      }),
    ],
  ])("asks the project's function when the shared engine %s", async (_case, reason, shared) => {
    const { run, asked } = programs({ shared });

    expect(await run()).toEqual(answerOf("project"));
    expect(asked).toEqual(["shared", "project"]);
    expect(logged).toEqual([[{ projectId: "project-1", reason }, expect.any(String)]]);
  });

  it.each([
    ["ran out of time", new WorkflowExecutionTimedOutError({ timeoutMs: 1 })],
    ["refused the size", new WorkflowExecutionFailedError({ meta: { upstreamStatus: 413 } })],
  ])("does not start again when the shared engine %s", async (_case, error) => {
    const { run, asked } = programs({ shared: throwing(error) });

    await expect(run()).rejects.toBe(error);
    expect(asked).toEqual(["shared"]);
  });

  it("does not start again for a caller that has gone", async () => {
    const gone = new Error("aborted");
    const { run, asked } = programs({ shared: throwing(gone), signal: AbortSignal.abort() });

    await expect(run()).rejects.toBe(gone);
    expect(asked).toEqual(["shared"]);
  });

  it("keeps the program's own failure", async () => {
    const failure: WorkflowRunAnswer = {
      status: "error",
      error: { type: "code_runner_error", message: "error: missing )" },
    };
    const { run, asked } = programs({ shared: () => failure });

    expect(await run()).toEqual(failure);
    expect(asked).toEqual(["shared"]);
  });

  /** @scenario "Customer code never runs on the shared service" */
  it("sends the program, its declared values and its limit, and nothing else", async () => {
    const { run, events } = programs({ shared: () => answerOf("shared") });

    await run();

    const [event] = events;
    if (event?.type !== "execute_flow") throw new Error("expected an execute_flow event");
    const { workflow, inputs } = event.payload;
    expect(workflow).not.toHaveProperty("api_key");
    expect(workflow).not.toHaveProperty("secrets");
    expect(workflow.nodes.map(({ type }) => type)).toEqual(["entry", "code", "end"]);
    expect(workflow.nodes[1]?.data.parameters).toEqual([
      { identifier: "code", type: "code", value: "class Code: ..." },
      { identifier: "timeout_ms", type: "int", value: 10_000 },
    ]);
    expect(inputs).toEqual([{ output: "your refund" }]);
  });
});

describe("given a deployment whose projects already share one engine", () => {
  it("runs the program there", async () => {
    const { run, asked } = programs({ shared: null });

    expect(await run()).toEqual(answerOf("project"));
    expect(asked).toEqual(["project"]);
  });
});
