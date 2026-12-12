/**
 * @vitest-environment jsdom
 * @see modules/experiment/specs/experiment-list-page.feature
 */
import * as react from "@tanstack/react-query";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const server = vi.hoisted(() => ({ reads: 0, answer: { items: 20 } }));

vi.mock("../../experiment-api.ts", () => ({
  experimentApi: {
    experiments: {
      getExperimentBatchEvaluationRun: {
        useQuery: (_input: unknown, options: Record<string, unknown>) =>
          react.useQuery({
            ...options,
            queryKey: ["run-items"],
            queryFn: async () => {
              server.reads += 1;
              return {
                ...server.answer,
                timestamps: { updatedAt: server.answer.items, finishedAt: undefined },
              };
            },
          }),
      },
    },
  },
}));

import { useExperimentRunItems } from "../use-experiment-list-runs.ts";

const tick = () => new Promise((resolve) => setTimeout(resolve, 5));
const flush = () => act(async () => void (await tick()));

function Panel({ stamp }: { stamp: string }) {
  const query = useExperimentRunItems({
    projectId: "p",
    experimentId: "e",
    runId: "r",
    stamp,
  });
  return <span data-testid="items">{(query.data as { items?: number } | undefined)?.items}</span>;
}

function List({ stamp }: { stamp: string }) {
  const [open, setOpen] = useState(true);
  return (
    <>
      <button onClick={() => setOpen((current) => !current)}>toggle</button>
      {open && <Panel stamp={stamp} />}
    </>
  );
}

beforeEach(() => {
  server.reads = 0;
  server.answer = { items: 20 };
});
afterEach(cleanup);

describe("given a row opened while its run is going", () => {
  describe("when it is closed, the run finishes, and the row is opened again", () => {
    /** @scenario A finished run replaces the partial numbers of a running one */
    it("reads the items again instead of showing the half-done answer", async () => {
      const client = new QueryClient();
      const wrap = (stamp: string) => (
        <QueryClientProvider client={client}>
          <List stamp={stamp} />
        </QueryClientProvider>
      );
      const view = render(wrap("20::"));
      await flush();
      expect(view.getByTestId("items").textContent).toBe("20");
      expect(server.reads).toBe(1);

      await act(async () => view.getByText("toggle").click());
      server.answer = { items: 50 };
      view.rerender(wrap("50::"));
      await act(async () => view.getByText("toggle").click());
      await flush();
      await flush();

      expect(view.getByTestId("items").textContent).toBe("50");
      expect(server.reads).toBe(2);
    });
  });
});
