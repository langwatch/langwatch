/**
 * @vitest-environment jsdom
 * A run goes on at the server when the page's connection breaks: the page opens its stream
 * again by the run's id, and says that the run failed only when the run said so.
 * Spec: modules/experiment/specs/experiment-run-loop.feature
 */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type StreamRequest = {
  endpoint: string;
  payload: Record<string, unknown>;
  onEvent: (event: Record<string, unknown>) => void;
  onError: (error: Error) => void;
};

const boundary = vi.hoisted(() => ({
  /** What each stream the page opens does, in order. */
  streams: [] as ((request: StreamRequest) => void | Promise<void>)[],
  opened: [] as { endpoint: string; payload: Record<string, unknown> }[],
  showErrorToast: vi.fn(),
  toast: vi.fn(),
}));

vi.mock("@langwatch/browser-host/fetch-sse", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  fetchSSE: async (request: StreamRequest) => {
    boundary.opened.push({ endpoint: request.endpoint, payload: request.payload });
    await boundary.streams.shift()?.(request);
  },
}));
vi.mock("@langwatch/browser-host/errors", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  showErrorToast: boundary.showErrorToast,
}));
vi.mock("@langwatch/browser-host/toaster", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  toaster: { create: boundary.toast },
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

import { FetchSSERefusedError } from "@langwatch/browser-host/fetch-sse";

import { useEvaluationsV3Store } from "../use-evaluations-v3-store.ts";
import { useExecuteEvaluation } from "../use-execute-evaluation.ts";

const started = { type: "execution_started", runId: "run-a", total: 2 };
const output = (rowIndex: number) => ({
  type: "target_result",
  rowIndex,
  targetId: "t1",
  output: `answer ${rowIndex}`,
  cost: 0.5,
});
const verdict = (score: number) => ({
  type: "evaluator_result",
  rowIndex: 0,
  targetId: "t1",
  evaluatorId: "e1",
  result: { status: "processed", score },
});
const lost = new TypeError("network error");

const sendAll = (onEvent: StreamRequest["onEvent"], events: Record<string, unknown>[]): void => {
  for (const event of events) onEvent(event);
};

/** Starts a run and lets the page follow it for a minute. */
const runFor = async (streams: typeof boundary.streams, duringMs = 60_000) => {
  boundary.streams = streams;
  const hook = renderHook(() => useExecuteEvaluation());
  let running: Promise<unknown> = Promise.resolve();
  await act(async () => {
    running = hook.result.current.execute();
    await vi.advanceTimersByTimeAsync(0);
  });
  const statusWhileLost = hook.result.current.status;
  await act(async () => {
    await vi.advanceTimersByTimeAsync(duringMs);
    await running;
  });
  return { hook, statusWhileLost };
};

describe("a run whose page lost its connection", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    boundary.opened = [];
    useEvaluationsV3Store.getState().reset();
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    boundary.showErrorToast.mockReset();
    boundary.toast.mockReset();
  });

  /** @scenario "The experiment page keeps following its run when the connection is lost" */
  it("follows the run and shows its results, with each cost counted once", async () => {
    const { hook, statusWhileLost } = await runFor([
      ({ onEvent, onError }) => {
        onEvent(started);
        onEvent(output(0));
        onError(lost);
      },
      ({ onError }) => onError(lost),
      ({ onEvent }) => {
        sendAll(onEvent, [started, output(0), output(1), { type: "done" }]);
      },
    ]);

    expect(statusWhileLost).toBe("running");
    expect(boundary.opened.map(({ endpoint }) => endpoint)).toEqual([
      "/api/experiments/execute",
      "/api/experiments/execute/follow",
      "/api/experiments/execute/follow",
    ]);
    expect(boundary.opened[1]?.payload).toEqual({ projectId: "project_1", runId: "run-a" });
    expect(hook.result.current.status).toBe("completed");
    expect(hook.result.current.totalCost).toBe(1);
    expect(useEvaluationsV3Store.getState().results.targetOutputs.t1).toEqual([
      "answer 0",
      "answer 1",
    ]);
    expect(boundary.showErrorToast).not.toHaveBeenCalled();
    expect(boundary.toast).not.toHaveBeenCalled();
  });

  /** @scenario "A followed run leaves a cell that a newer run filled" */
  it("keeps a newer run's result when the older run sends its own again", async () => {
    await runFor([
      ({ onEvent, onError }) => {
        onEvent(started);
        onEvent(output(0));
        onError(lost);
      },
      ({ onEvent }) => {
        useEvaluationsV3Store
          .getState()
          .setResults({ targetOutputs: { t1: ["answer of the newer run"] } });
        sendAll(onEvent, [started, output(0), output(1), { type: "done" }]);
      },
    ]);

    expect(useEvaluationsV3Store.getState().results.targetOutputs.t1).toEqual([
      "answer of the newer run",
      "answer 1",
    ]);
  });

  /** @scenario "A followed run leaves a cell that a newer run filled" */
  it("keeps a newer run's verdict over one of the older run that was never heard", async () => {
    boundary.streams = [
      ({ onEvent, onError }) => {
        sendAll(onEvent, [started, output(0)]);
        onError(lost);
      },
      ({ onEvent }) => {
        sendAll(onEvent, [{ ...started, runId: "run-b" }, verdict(1), { type: "done" }]);
      },
      ({ onEvent }) => {
        sendAll(onEvent, [started, output(0), verdict(0), output(1), { type: "done" }]);
      },
    ];
    const hook = renderHook(() => useExecuteEvaluation());

    await act(async () => {
      const older = hook.result.current.execute();
      await vi.advanceTimersByTimeAsync(0);
      const newer = hook.result.current.execute();
      await vi.advanceTimersByTimeAsync(60_000);
      await Promise.all([older, newer]);
    });

    const { evaluatorResults, targetOutputs } = useEvaluationsV3Store.getState().results;
    expect(boundary.opened.map(({ payload }) => payload.runId)).toEqual([
      undefined,
      undefined,
      "run-a",
    ]);
    expect(evaluatorResults.t1?.e1?.[0]).toMatchObject({ score: 1 });
    expect(targetOutputs.t1?.[1]).toBe("answer 1");
  });

  /** @scenario "A followed run leaves a cell that a newer run filled" */
  it("keeps a newer run's output over the older run's error for the same cell", async () => {
    const failed = { type: "error", rowIndex: 0, targetId: "t1", message: "lw.unnamed_failure" };
    boundary.streams = [
      ({ onEvent, onError }) => {
        onEvent(started);
        onError(lost);
      },
      ({ onEvent }) => {
        sendAll(onEvent, [{ ...started, runId: "run-b" }, output(0), { type: "done" }]);
      },
      ({ onEvent }) => {
        sendAll(onEvent, [started, failed, output(1), { type: "done" }]);
      },
    ];
    const hook = renderHook(() => useExecuteEvaluation());

    await act(async () => {
      const older = hook.result.current.execute();
      await vi.advanceTimersByTimeAsync(0);
      const newer = hook.result.current.execute();
      await vi.advanceTimersByTimeAsync(60_000);
      await Promise.all([older, newer]);
    });

    const { errors, targetOutputs } = useEvaluationsV3Store.getState().results;
    expect(errors.t1?.[0] ?? null).toBeNull();
    expect(targetOutputs.t1).toEqual(["answer 0", "answer 1"]);
  });

  /** @scenario "A followed run leaves a cell that a newer run filled" */
  it("keeps the results a reload brought, and still fills the cells it brought none for", async () => {
    await runFor([
      ({ onEvent, onError }) => {
        onEvent(started);
        onError(lost);
      },
      ({ onEvent }) => {
        useEvaluationsV3Store.getState().loadState({
          results: {
            targetOutputs: { t1: ["answer of the newer run"] },
            evaluatorResults: { t1: { e1: [verdict(1).result] } },
          },
        });
        sendAll(onEvent, [started, output(0), verdict(0), output(1), { type: "done" }]);
      },
    ]);

    const { evaluatorResults, targetOutputs } = useEvaluationsV3Store.getState().results;
    expect(targetOutputs.t1).toEqual(["answer of the newer run", "answer 1"]);
    expect(evaluatorResults.t1?.e1?.[0]).toMatchObject({ score: 1 });
  });

  /** @scenario "A followed run writes over results that were there before it" */
  it("fills a cell again when a reload brought back what it held before the run", async () => {
    const stored = { results: { targetOutputs: { t1: ["answer of an earlier run"] } } };
    useEvaluationsV3Store.getState().loadState(stored);

    await runFor([
      ({ onEvent, onError }) => {
        onEvent(started);
        onError(lost);
      },
      ({ onEvent }) => {
        useEvaluationsV3Store.getState().loadState(stored);
        sendAll(onEvent, [started, output(0), { type: "done" }]);
      },
    ]);

    expect(useEvaluationsV3Store.getState().results.targetOutputs.t1).toEqual(["answer 0"]);
  });

  /** @scenario "A followed run writes over results that were there before it" */
  it("writes a result again that a reload took off the table, and counts its cost once", async () => {
    const stored = { results: { targetOutputs: { t1: ["answer of an earlier run"] } } };
    useEvaluationsV3Store.getState().loadState(stored);

    const { hook } = await runFor([
      ({ onEvent, onError }) => {
        sendAll(onEvent, [started, output(0)]);
        onError(lost);
      },
      ({ onEvent }) => {
        useEvaluationsV3Store.getState().loadState(stored);
        sendAll(onEvent, [started, output(0), { type: "done" }]);
      },
    ]);

    expect(useEvaluationsV3Store.getState().results.targetOutputs.t1).toEqual(["answer 0"]);
    expect(hook.result.current.totalCost).toBe(0.5);
  });

  /** @scenario "A followed run leaves a cell that a newer run filled" */
  it("keeps a newer run's output that says the same as the one before both runs", async () => {
    const tableOf = (traceId: string) => ({
      results: { targetOutputs: { t1: ["same"] }, targetMetadata: { t1: [{ traceId }] } },
    });
    useEvaluationsV3Store.getState().loadState(tableOf("trace-of-an-earlier-run"));

    await runFor([
      ({ onEvent }) => onEvent(started),
      ({ onEvent }) => {
        useEvaluationsV3Store.getState().loadState(tableOf("trace-of-the-newer-run"));
        sendAll(onEvent, [started, output(0), { type: "done" }]);
      },
    ]);

    expect(useEvaluationsV3Store.getState().results.targetOutputs.t1).toEqual(["same"]);
  });

  /** @scenario "A followed run leaves a cell that a newer run filled" */
  it("keeps a newer verdict that a reload brought while one evaluator was run again", async () => {
    const tableOf = (score: number) => ({
      results: {
        targetOutputs: { t1: ["answer"] },
        evaluatorResults: { t1: { e1: [verdict(score).result] } },
      },
    });
    useEvaluationsV3Store.getState().loadState(tableOf(0.1));
    boundary.streams = [
      ({ onEvent }) => onEvent(started),
      ({ onEvent }) => {
        useEvaluationsV3Store.getState().loadState(tableOf(1));
        sendAll(onEvent, [started, verdict(0), { type: "done" }]);
      },
    ];
    const hook = renderHook(() => useExecuteEvaluation());

    await act(async () => {
      const running = hook.result.current.rerunEvaluator(0, "t1", "e1");
      await vi.advanceTimersByTimeAsync(60_000);
      await running;
    });

    const { evaluatorResults } = useEvaluationsV3Store.getState().results;
    expect(evaluatorResults.t1?.e1?.[0]).toMatchObject({ score: 1 });
  });

  /** @scenario "The experiment page shows an error only when the run failed" */
  it("shows the run's own error once the followed run failed", async () => {
    const { hook, statusWhileLost } = await runFor([
      ({ onEvent }) => onEvent(started),
      ({ onEvent }) => onEvent({ type: "error", message: "lw.unnamed_failure" }),
    ]);

    expect(statusWhileLost).toBe("running");
    expect(hook.result.current.status).toBe("error");
    expect(boundary.showErrorToast).toHaveBeenCalledTimes(1);
  });

  /** @scenario "A connection lost before the run was named does not invite a second run" */
  it("says that the run may have started, and shows no run error", async () => {
    const { hook } = await runFor([({ onError }) => onError(lost)]);

    expect(boundary.opened).toHaveLength(1);
    expect(hook.result.current.status).toBe("idle");
    expect(boundary.showErrorToast).not.toHaveBeenCalled();
    expect(boundary.toast).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Lost the connection while starting the run" }),
    );
  });

  /** @scenario "A run the server does not know is never called a run that did not start" */
  it.each([
    ["nothing but its name", [], "Lost the connection while starting the run"],
    ["a result", [output(0)], "Lost the connection to this run"],
  ])("says that it lost a run it heard %s of", async (_heard, events, title) => {
    const unknown = new FetchSSERefusedError({ message: "Run not found", httpStatus: 404 });
    const { hook } = await runFor([
      ({ onEvent }) => {
        sendAll(onEvent, [started, ...events]);
      },
      ...Array.from(
        { length: 10 },
        () =>
          ({ onError }: StreamRequest) =>
            onError(unknown),
      ),
    ]);

    expect(hook.result.current.status).toBe("idle");
    expect(boundary.toast).toHaveBeenCalledTimes(1);
    expect(boundary.toast).toHaveBeenCalledWith(expect.objectContaining({ title }));
  });

  it("stops trying after five minutes and says that the run goes on", async () => {
    const { hook } = await runFor([({ onEvent }) => onEvent(started)], 6 * 60_000);

    expect(hook.result.current.status).toBe("idle");
    expect(boundary.toast).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Lost the connection to this run" }),
    );
  });

  /** @scenario "A run the page lost is not saved over" */
  it("does not take the run for its own while and after it lost the run", async () => {
    let ownWhileLost: string[] | undefined;
    await runFor(
      [
        ({ onEvent }) => onEvent(started),
        () => {
          ownWhileLost = useEvaluationsV3Store.getState().runsStartedHere;
        },
      ],
      6 * 60_000,
    );

    expect(ownWhileLost).toEqual([]);
    expect(useEvaluationsV3Store.getState().runsStartedHere).toEqual([]);
  });

  /** @scenario "A run the page lost is not saved over" */
  it.each([
    ["the run", "run-a", undefined, { serverVersion: 7, runId: "run-a" }],
    ["a save of this page", undefined, undefined, undefined],
    ["the run, before a newer one,", "run-a", { serverVersion: 8 }, { serverVersion: 8 }],
  ])("asks for a reload once lost when %s wrote its version", async (_who, by, newer, stale) => {
    let whileLost: unknown;
    await runFor(
      [
        ({ onEvent }) => {
          onEvent(started);
          useEvaluationsV3Store.getState().setWorkbenchVersion(7, by);
          useEvaluationsV3Store.getState().setStaleWorkbench(newer);
        },
        () => {
          whileLost = useEvaluationsV3Store.getState().staleWorkbench;
        },
      ],
      6 * 60_000,
    );

    expect(whileLost).toEqual(stale);
    expect(useEvaluationsV3Store.getState().staleWorkbench).toEqual(stale);
  });

  /** @scenario "A run the page heard to its end is its own again" */
  it.each([
    ["this run", "run-a", { workbenchVersion: 7, staleWorkbench: undefined }],
    ["another run", "run-b", { workbenchVersion: 6, staleWorkbench: { serverVersion: 7 } }],
  ])("settles a version that %s wrote while the page was away", async (_who, runId, after) => {
    useEvaluationsV3Store.getState().setWorkbenchVersion(6);
    await runFor([
      ({ onEvent }) => onEvent(started),
      ({ onEvent }) => {
        useEvaluationsV3Store.getState().setStaleWorkbench({ serverVersion: 7, runId });
        sendAll(onEvent, [started, output(0), { type: "done" }]);
      },
    ]);

    expect(useEvaluationsV3Store.getState()).toMatchObject({
      ...after,
      runsStartedHere: ["run-a"],
    });
  });

  /** @scenario "The experiment page keeps following its run when the connection is lost" */
  it("follows again after a stream that broke after minutes without a result", async () => {
    const { hook } = await runFor(
      [
        ({ onEvent, onError }) => {
          onEvent(started);
          onError(lost);
        },
        async ({ onEvent, onError }) => {
          onEvent(started);
          await new Promise((resolve) => setTimeout(resolve, 5 * 60_000));
          onError(lost);
        },
        ({ onEvent }) => {
          sendAll(onEvent, [started, output(0), { type: "done" }]);
        },
      ],
      6 * 60_000,
    );

    expect(hook.result.current.status).toBe("completed");
    expect(boundary.toast).not.toHaveBeenCalled();
  });
});
