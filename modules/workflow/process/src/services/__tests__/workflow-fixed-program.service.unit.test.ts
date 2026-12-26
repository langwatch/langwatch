/**
 * @vitest-environment node
 * @see modules/evaluation/specs/exact-checks-on-code-engine.feature
 */
import {
  parseStudioWorkflow,
  type StudioClientEvent,
  WorkflowExecutionFailedError,
  WorkflowExecutionTimedOutError,
  type WorkflowRunAnswer,
} from "@langwatch/workflow-contract";
import { describe, expect, it } from "vitest";

import { WorkflowFixedProgramService } from "../workflow-fixed-program.service.ts";

const answerOf = (from: string): WorkflowRunAnswer => ({ status: "success", result: { from } });

const eventWith = (extra: object): StudioClientEvent => ({
  type: "execute_flow",
  payload: {
    trace_id: "trace-1",
    workflow: {
      ...parseStudioWorkflow({
        workflow_id: "program-1",
        spec_version: "1.4",
        name: "langevals/basic",
        icon: "x",
        description: "x",
        version: "1.0",
        nodes: [],
        edges: [],
        state: {},
      }),
      ...extra,
    },
  },
});

function programs({
  shared,
  signal,
  event = eventWith({}),
}: {
  /** What the shared engine does; null is a deployment without one. */
  shared: (() => WorkflowRunAnswer) | null;
  signal?: AbortSignal;
  event?: StudioClientEvent;
}) {
  const asked: string[] = [];
  const engine = (name: string, answer: () => WorkflowRunAnswer) => ({
    execute: async () => {
      asked.push(name);
      return answer();
    },
  });
  const service = WorkflowFixedProgramService.create({
    shared: shared ? engine("shared", shared) : undefined,
    project: engine("project", () => answerOf("project")),
  });
  const run = async () =>
    service.execute({
      projectId: "project-1",
      event,
      origin: "evaluation",
      ...(signal ? { signal } : {}),
    });
  return { run, asked };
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
    ["is unreachable", throwing(new TypeError("fetch failed"))],
    ["answers 503", throwing(new WorkflowExecutionFailedError({ meta: { upstreamStatus: 503 } }))],
    [
      "has every run slot taken",
      (): WorkflowRunAnswer => ({
        status: "error",
        error: { type: "code_runner_busy", message: "no free slot" },
      }),
    ],
  ])("asks the project's function when the shared engine %s", async (_case, shared) => {
    const { run, asked } = programs({ shared });

    expect(await run()).toEqual(answerOf("project"));
    expect(asked).toEqual(["shared", "project"]);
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
  it.each([
    ["a project key", eventWith({ api_key: "run-key" })],
    ["project secrets", eventWith({ secrets: { TOKEN: "x" } })],
    ["no program at all", { type: "is_alive", payload: {} } satisfies StudioClientEvent],
  ])("refuses an event with %s", async (_case, event) => {
    const { run, asked } = programs({ shared: () => answerOf("shared"), event });

    await expect(run()).rejects.toThrow("Only a program LangWatch wrote");
    expect(asked).toEqual([]);
  });
});

describe("given a deployment whose projects already share one engine", () => {
  it("runs the program there", async () => {
    const { run, asked } = programs({ shared: null });

    expect(await run()).toEqual(answerOf("project"));
    expect(asked).toEqual(["project"]);
  });
});
