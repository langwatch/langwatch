/**
 * The comparison's reads through the real tRPC links and React Query: several runs reads at once,
 * a failed one shown as failed while the others are ready, and Retry reading it again.
 * @vitest-environment jsdom
 * @see modules/experiment/specs/experiment-compare-page.feature
 */
import { createUiQueryClient } from "@langwatch/browser/query-client";
import {
  answeringUiTransport,
  UiProcedureRefusal,
  type UiProcedureCall,
} from "@langwatch/browser/testing-transport";
import type { ExperimentRun } from "@langwatch/experiment-contract";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it } from "vitest";

import { rowOf, runOf } from "../../../model/experiments/__tests__/compare-fixtures.ts";
import { experimentApi } from "../../experiment-api.ts";
import { useCompareColumns } from "../use-compare-columns.ts";

const projectId = "project_1";
const dataset = { id: "dataset_1", name: "Tickets" };

type Runs = Record<string, ExperimentRun[]>;

/**
 * The runs procedure on the wire. A failing id is refused as the server would. Each read waits
 * until every pick has asked, so reads that were not in flight together never settle.
 */
function runsServer(runsById: Runs) {
  const failing = new Set<string>();
  const asked: string[] = [];
  let inFlight = 0;
  let peak = 0;
  let waiting: (() => void)[] = [];
  const answer = async ({ path, input }: UiProcedureCall): Promise<unknown> => {
    if (path !== "experiments.getExperimentBatchEvaluationRuns") {
      throw new Error(`unexpected ${path}`);
    }
    const { experimentId } = input as { experimentId: string };
    asked.push(experimentId);
    inFlight += 1;
    peak = Math.max(peak, inFlight);
    const firstRound = asked.length <= Object.keys(runsById).length;
    if (firstRound) {
      await new Promise<void>((resolve) => {
        waiting.push(resolve);
        if (waiting.length === Object.keys(runsById).length) {
          for (const release of waiting) release();
          waiting = [];
        }
      });
    }
    inFlight -= 1;
    if (failing.has(experimentId)) throw new UiProcedureRefusal("INTERNAL_SERVER_ERROR", 500);
    return { runs: runsById[experimentId] ?? [] };
  };
  return { answer, failing, asked, peak: () => peak };
}

function mount({ server, runs }: { server: ReturnType<typeof runsServer>; runs: Runs }) {
  const queryClient = createUiQueryClient({ onMutationError: () => void 0 });
  const client = answeringUiTransport(server.answer);
  const wrapper = ({ children }: { children: ReactNode }) => (
    <experimentApi.Provider client={client} queryClient={queryClient}>
      {children}
    </experimentApi.Provider>
  );
  const ids = Object.keys(runs);
  const experiments = ids.map((id) => ({ ...rowOf({ id, runs: runs[id]!, dataset }), projectId }));
  const listedIds = new Set(ids);
  return renderHook(() => useCompareColumns({ projectId, experiments, listedIds }), { wrapper });
}

const statesOf = (columns: { state: string }[]) => columns.map((column) => column.state);

describe("useCompareColumns over the real transport", () => {
  /** @scenario The comparison's reads run through the real query layer */
  it("reads every pick at once, fails one column alone, and retries only that one", async () => {
    const runs: Runs = {
      e1: [runOf({ evaluators: { c: { name: "correct", passed: 0.9 } } })],
      e2: [runOf({ evaluators: { c: { name: "correct", passed: 0.7 } } })],
      e3: [runOf({ evaluators: { c: { name: "correct", passed: 0.6 } } })],
    };
    const server = runsServer(runs);
    server.failing.add("e2");
    const { result } = mount({ server, runs });

    expect(statesOf(result.current.columns)).toEqual(["loading", "loading", "loading"]);
    await waitFor(() =>
      expect(statesOf(result.current.columns)).toEqual(["ready", "failed", "ready"]),
    );
    expect(server.peak()).toBe(3);
    expect(server.asked.toSorted()).toEqual(["e1", "e2", "e3"]);
    expect(result.current.columns[0]!.scores["passRate:correct"]?.value).toBe(90);

    server.failing.delete("e2");
    act(() => result.current.retry("e2"));
    await waitFor(() =>
      expect(statesOf(result.current.columns)).toEqual(["ready", "ready", "ready"]),
    );
    expect(server.asked.filter((id) => id === "e2")).toHaveLength(2);
    expect(server.asked.filter((id) => id === "e1")).toHaveLength(1);
  });
});
