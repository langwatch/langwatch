import type { StudioServerEvent } from "@langwatch/workflow-contract";
/**
 * @vitest-environment jsdom
 */
import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { create } from "zustand";

import { store, type WorkflowStore } from "../../../../behavior/workflow-store.ts";

const { toastCreate } = vi.hoisted(() => ({ toastCreate: vi.fn() }));

vi.mock("@langwatch/browser-host/toaster", () => ({
  toaster: { create: toastCreate },
}));

// Mock logger
vi.mock("@langwatch/observability/browser", () => ({
  createLogger: () => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  }),
}));

import { useHandleServerMessage } from "../use-post-event.tsx";

/** The toast `alertOnError` raised, or undefined if it never fired. */
function lastToast() {
  return toastCreate.mock.calls.at(-1)?.[0] as
    | {
        id?: string;
        title?: string;
        description?: string;
        type?: string;
        /** The failure itself, handed over whole for the application to explain. */
        error?: unknown;
      }
    | undefined;
}

/** The trace id the reported failure carried, wherever it carried it. */
function reportedTraceId(toast: ReturnType<typeof lastToast>): string | undefined {
  const error = toast?.error as { traceId?: string; trace?: { traceId?: string } } | undefined;
  return error?.traceId ?? error?.trace?.traceId;
}

function handleErroredExecution(
  executionState: Record<string, unknown>,
): ReturnType<typeof lastToast> {
  const { result } = renderHook(() =>
    useHandleServerMessage({
      workflowStore: createMockStore(),
      alertOnComponent: vi.fn(),
    }),
  );

  result.current({
    type: "execution_state_change",
    payload: { execution_state: { status: "error", ...executionState } },
  } as StudioServerEvent);

  return lastToast();
}

function createMockStore(overrides: Partial<WorkflowStore> = {}): WorkflowStore {
  return {
    ...create<WorkflowStore>()(store).getState(),
    setSocketStatus: vi.fn(),
    getWorkflow: vi.fn().mockReturnValue({
      state: { execution: {} },
      nodes: [],
      edges: [],
    }),
    setComponentExecutionState: vi.fn(),
    setWorkflowExecutionState: vi.fn(),
    setEvaluationState: vi.fn(),
    setOptimizationState: vi.fn(),
    checkIfUnreachableErrorMessage: vi.fn(),
    stopWorkflowIfRunning: vi.fn(),
    setOpenResultsPanelRequest: vi.fn(),
    setSelectedNode: vi.fn(),
    setPropertiesExpanded: vi.fn(),
    ...overrides,
  };
}

describe("useHandleServerMessage", () => {
  beforeEach(() => {
    toastCreate.mockClear();
  });

  describe("when component_state_change completes", () => {
    it("does not auto-select the node (avoids jumping during multi-node workflows)", () => {
      const store = createMockStore();
      const alertOnComponent = vi.fn();

      const { result } = renderHook(() =>
        useHandleServerMessage({
          workflowStore: store,
          alertOnComponent,
        }),
      );

      const event: StudioServerEvent = {
        type: "component_state_change",
        payload: {
          component_id: "node-1",
          execution_state: { status: "success" },
        },
      };

      result.current(event);

      expect(store.setSelectedNode).not.toHaveBeenCalled();
      expect(store.setPropertiesExpanded).not.toHaveBeenCalled();
    });
  });

  describe("when execution_state_change completes with until_node_id", () => {
    it("auto-selects the target node and expands properties", () => {
      const store = createMockStore({
        getWorkflow: vi.fn().mockReturnValue({
          state: {
            execution: { until_node_id: "llm-node-1" },
          },
          nodes: [],
          edges: [],
        }),
      });
      const alertOnComponent = vi.fn();

      const { result } = renderHook(() =>
        useHandleServerMessage({
          workflowStore: store,
          alertOnComponent,
        }),
      );

      const event: StudioServerEvent = {
        type: "execution_state_change",
        payload: {
          execution_state: { status: "success" },
        },
      };

      result.current(event);

      expect(store.setSelectedNode).toHaveBeenCalledWith("llm-node-1");
      expect(store.setPropertiesExpanded).toHaveBeenCalledWith(true);
    });

    it("does not auto-select when there is no until_node_id (full workflow run)", () => {
      const store = createMockStore();
      const alertOnComponent = vi.fn();

      const { result } = renderHook(() =>
        useHandleServerMessage({
          workflowStore: store,
          alertOnComponent,
        }),
      );

      const event: StudioServerEvent = {
        type: "execution_state_change",
        payload: {
          execution_state: { status: "success" },
        },
      };

      result.current(event);

      expect(store.setSelectedNode).not.toHaveBeenCalled();
      expect(store.setPropertiesExpanded).not.toHaveBeenCalled();
    });
  });

  describe("given run-until-here ends in error", () => {
    describe("when one upstream node carries the error", () => {
      /** @scenario An errored run opens the node that failed */
      it("selects the failing node instead of the run target", () => {
        const store = createMockStore({
          getWorkflow: vi.fn().mockReturnValue({
            state: { execution: { until_node_id: "end-node" } },
            nodes: [
              { id: "end-node", data: {} },
              {
                id: "llm-node",
                data: {
                  execution_state: {
                    status: "error",
                    error: "Invalid messages",
                  },
                },
              },
            ],
            edges: [],
          }),
        });

        const { result } = renderHook(() =>
          useHandleServerMessage({
            workflowStore: store,
            alertOnComponent: vi.fn(),
          }),
        );

        result.current({
          type: "execution_state_change",
          payload: {
            execution_state: { status: "error", error: "Invalid messages" },
          },
        } as StudioServerEvent);

        expect(store.setSelectedNode).toHaveBeenCalledWith("llm-node");
        expect(store.setSelectedNode).not.toHaveBeenCalledWith("end-node");
        expect(store.setPropertiesExpanded).toHaveBeenCalledWith(true);
      });
    });

    describe("when no single node carries the error", () => {
      it("falls back to the run target", () => {
        const store = createMockStore({
          getWorkflow: vi.fn().mockReturnValue({
            state: { execution: { until_node_id: "end-node" } },
            nodes: [{ id: "end-node", data: {} }],
            edges: [],
          }),
        });

        const { result } = renderHook(() =>
          useHandleServerMessage({
            workflowStore: store,
            alertOnComponent: vi.fn(),
          }),
        );

        result.current({
          type: "execution_state_change",
          payload: { execution_state: { status: "error", error: "boom" } },
        } as StudioServerEvent);

        expect(store.setSelectedNode).toHaveBeenCalledWith("end-node");
      });
    });
  });
});

describe("given the heartbeat stream", () => {
  beforeEach(() => {
    toastCreate.mockClear();
  });

  describe("when the engine answers is_alive with an error", () => {
    /** @scenario The heartbeat never reports a run */
    it("raises no run toast, stops nothing, and only moves the connection status", () => {
      const store = createMockStore();
      const { result } = renderHook(() =>
        useHandleServerMessage({ workflowStore: store, alertOnComponent: vi.fn() }),
      );

      result.current(
        { type: "error", payload: { message: "runtime is unreachable" } },
        { isHeartbeat: true },
      );

      expect(toastCreate).not.toHaveBeenCalled();
      expect(store.stopWorkflowIfRunning).not.toHaveBeenCalled();
      const moveStatus = vi.mocked(store.setSocketStatus).mock.calls[0]?.[0];
      expect(typeof moveStatus === "function" ? moveStatus("connected") : moveStatus).toBe(
        "connecting-python",
      );
    });
  });

  describe("when a whole-workflow run fails with a coded error frame", () => {
    /** @scenario "A Studio run that meets a starting runner tells the person to try again" */
    it("toasts the code, so the registered sentence shows instead of the generic one", () => {
      const store = createMockStore();
      const { result } = renderHook(() =>
        useHandleServerMessage({ workflowStore: store, alertOnComponent: vi.fn() }),
      );

      result.current({
        type: "error",
        payload: { message: "still starting", error_type: "workflow_runner_starting" },
      });

      const toast = toastCreate.mock.calls.at(-1)?.[0] as { error?: { code?: string } };
      expect(toast?.error?.code).toBe("workflow_runner_starting");
    });
  });

  describe("when the engine answers is_alive", () => {
    it("marks the studio connected", () => {
      const store = createMockStore();
      const { result } = renderHook(() =>
        useHandleServerMessage({ workflowStore: store, alertOnComponent: vi.fn() }),
      );

      result.current({ type: "is_alive_response" }, { isHeartbeat: true });

      expect(store.setSocketStatus).toHaveBeenCalledWith("connected");
    });
  });
});

/**
 * `alertOnError` decides what a failed run SAYS. Every branch of it — the
 * words, where they come from, whether the toast is red, and whether a second
 * failure replaces the first — is only observable through the toaster.
 */
describe("alertOnError", () => {
  beforeEach(() => {
    toastCreate.mockClear();
  });

  describe("given a coded failure", () => {
    it("uses the registry's copy, not the engine's message", () => {
      const toast = handleErroredExecution({
        error_type: "invalid_dataset",
        error: 'dataset: column "expected_output" missing at /tmp/lw-run-9/rows.jsonl',
      });

      expect(toast?.type).toBe("error");
      expect(toast?.title).not.toContain("expected_output");
      expect(toast?.title).not.toContain("/tmp/");
      // The failure travels whole so the application can explain it — and what
      // travels is the CODE, never the engine's own sentence.
      expect(JSON.stringify(toast)).not.toContain("/tmp/");
      expect((toast?.error as { code?: string } | undefined)?.code).toBe("invalid_dataset");
    });
  });

  describe("given an uncoded failure", () => {
    /**
     * ADR-045 §3: an unhandled failure's raw detail is logged with the trace
     * id, never presented.
     */
    it("names the action instead of quoting the engine", () => {
      const toast = handleErroredExecution({
        error: "Timeout",
      });

      expect(toast?.type).toBe("error");
      expect(toast?.title).toBe("This run didn't finish");
      expect(toast?.description ?? "").not.toContain("Timeout");
    });

    it("keeps a wall of Go out of the toast entirely", () => {
      const wall = "goroutine stack ".repeat(40);
      const toast = handleErroredExecution({ error: wall });

      expect(toast?.description ?? "").not.toContain("goroutine");
      expect(toast?.title).not.toContain("goroutine");
    });

    /**
     * The trace id is the one thing on an uncoded frame that may be shown, and it is the whole
     * of what a customer can hand support.
     */
    it("carries the trace id over, and nothing else off the frame", () => {
      const traced = handleErroredExecution({
        error: "Timeout",
        trace_id: "4bf92f3577b34da6a3ce929d0e0e4736",
      });
      expect(reportedTraceId(traced)).toBe("4bf92f3577b34da6a3ce929d0e0e4736");
      expect(JSON.stringify(traced)).not.toContain("Timeout");

      const untraced = handleErroredExecution({ error: "Timeout" });
      expect(reportedTraceId(untraced)).toBeUndefined();
    });
  });

  describe("when two uncoded failures arrive", () => {
    /**
     * The dedupe id is keyed on what the toast SAYS, and two failures we could not name say
     * the same thing — so they are one toast, not two identical ones stacked.
     */
    it("shows one toast, not two identical ones", () => {
      handleErroredExecution({ error: "Timeout" });
      const first = lastToast()?.id;
      handleErroredExecution({ error: "Connection reset" });
      const second = lastToast()?.id;

      expect(first).toBeDefined();
      expect(first).toBe(second);
    });

    it("keeps a named failure on its own toast", () => {
      handleErroredExecution({ error: "Timeout" });
      const unnamed = lastToast()?.id;
      handleErroredExecution({
        error_type: "invalid_dataset",
        error: "dataset: column missing",
      });
      const named = lastToast()?.id;

      expect(named).not.toBe(unnamed);
    });
  });

  describe("when the run was deliberately cancelled", () => {
    /**
     * The engine emits `context_canceled`, which matches neither of the words
     * the prose fallback looks for — so pressing Stop used to raise a red
     * "something went wrong".
     */
    it("does not toast the cancel as an error", () => {
      const toast = handleErroredExecution({
        error_type: "context_canceled",
        error: "context canceled",
      });

      expect(toast?.type).toBe("info");
      expect(toast?.title).toBe("Stopped");
    });

    it("still recognises a stop announced only in prose", () => {
      const toast = handleErroredExecution({
        error: "Execution was stopped by the user",
      });

      expect(toast?.type).toBe("info");
      expect(toast?.title).toBe("Stopped");
    });
  });
});
