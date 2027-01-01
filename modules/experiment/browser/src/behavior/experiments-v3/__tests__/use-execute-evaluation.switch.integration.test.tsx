/**
 * @vitest-environment jsdom
 * A run keeps going on the server when another experiment is opened, but its events no
 * longer touch the editor, which now holds the other experiment.
 * @see specs/experiments-v3/experiment-replicate.feature
 */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const stream = vi.hoisted(() => ({
  emit: undefined as undefined | ((event: Record<string, unknown>) => void),
  finish: undefined as undefined | (() => void),
}));

vi.mock("@langwatch/browser-host/fetch-sse", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  fetchSSE: ({ onEvent }: { onEvent: (event: Record<string, unknown>) => void }) =>
    new Promise<void>((resolve) => {
      stream.emit = onEvent;
      stream.finish = resolve;
    }),
}));
vi.mock("@langwatch/browser-host/lent", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useLentHooks: () => undefined,
}));
vi.mock("@langwatch/browser-host/use-organization-team-project", () => ({
  useOrganizationTeamProject: () => ({ project: { id: "project_1", slug: "proj" } }),
}));
vi.mock("@langwatch/experiment-contract", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  buildExecutionRequest: () => ({ request: { projectId: "project_1" }, executionCells: [] }),
}));

import { useEvaluationsV3Store } from "../use-evaluations-v3-store.ts";
import { useExecuteEvaluation } from "../use-execute-evaluation.ts";

const store = () => useEvaluationsV3Store.getState();
const open = (id: string) => {
  store().reset();
  store().setExperimentId(id);
};
const startRunOnA = async () => {
  open("exp-a");
  const hook = renderHook(() => useExecuteEvaluation());
  let running: Promise<unknown> = Promise.resolve();
  await act(async () => {
    running = hook.result.current.execute();
  });
  return { hook, running };
};
const output = (output: string) => ({
  type: "target_result",
  rowIndex: 0,
  targetId: "t1",
  output,
});

describe("a run that was started on another experiment", () => {
  beforeEach(() => {
    stream.emit = undefined;
    stream.finish = undefined;
    store().reset();
  });
  afterEach(() => cleanup());

  /** @scenario "A run started on one experiment does not write into the next" */
  it("leaves the other experiment's results and runs untouched", async () => {
    const { hook, running } = await startRunOnA();
    act(() => stream.emit!({ type: "execution_started", runId: "run-a", total: 2 }));
    act(() => stream.emit!(output("a-first")));
    expect(store().results.targetOutputs.t1?.[0]).toBe("a-first");
    expect(store().runsStartedHere).toEqual(["run-a"]);

    act(() => open("exp-b"));
    act(() => stream.emit!({ type: "progress", completed: 1, total: 2 }));
    act(() => stream.emit!(output("a-second")));
    act(() => stream.emit!({ type: "execution_started", runId: "run-a-2", total: 2 }));
    act(() => stream.emit!({ type: "done" }));
    await act(async () => {
      stream.finish!();
      await running;
    });

    expect(store().experimentId).toBe("exp-b");
    expect(store().results.targetOutputs.t1).toBeUndefined();
    expect(store().results.runId).toBeUndefined();
    expect(store().results.status).toBe("idle");
    expect(store().runsStartedHere).toBeUndefined();
    expect(hook.result.current.status).not.toBe("running");
  });

  /** @scenario "A run started on one experiment does not write into the next" */
  it("leaves its own experiment alone once that one is opened again", async () => {
    const { running } = await startRunOnA();
    act(() => stream.emit!({ type: "execution_started", runId: "run-a", total: 1 }));
    act(() => open("exp-b"));
    act(() => open("exp-a"));
    act(() => stream.emit!(output("from the older run")));
    act(() => stream.emit!({ type: "done" }));
    await act(async () => {
      stream.finish!();
      await running;
    });

    expect(store().experimentId).toBe("exp-a");
    expect(store().results.targetOutputs.t1).toBeUndefined();
    expect(store().results.status).toBe("idle");
  });

  /** @scenario "A run started on one experiment does not write into the next" */
  it("still tells the caller the run id, so the run is not lost", async () => {
    open("exp-a");
    const hook = renderHook(() => useExecuteEvaluation());
    const heard = vi.fn();
    await act(async () => {
      void hook.result.current.execute(undefined, { onRunStarted: heard });
    });
    act(() => open("exp-b"));
    act(() => stream.emit!({ type: "execution_started", runId: "run-a", total: 1 }));
    expect(heard).toHaveBeenCalledWith("run-a");
  });

  /** @scenario "A run started on one experiment does not write into the next" */
  it("keeps writing into the experiment it was started on", async () => {
    const { running } = await startRunOnA();
    act(() => stream.emit!({ type: "execution_started", runId: "run-a", total: 1 }));
    act(() => stream.emit!(output("a-first")));
    act(() => stream.emit!({ type: "done" }));
    await act(async () => {
      stream.finish!();
      await running;
    });
    expect(store().results.targetOutputs.t1?.[0]).toBe("a-first");
    expect(store().results.status).toBe("success");
  });
});
