/**
 * @vitest-environment jsdom
 * @see modules/experiment/specs/experiment-list-page.feature
 */
import * as react from "@tanstack/react-query";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const server = vi.hoisted(() => ({
  reads: 0,
  answer: { items: 20 } as {
    items: number;
    finished?: boolean;
    complete?: boolean;
    finishedAgoMs?: number;
  },
  /** When set, a read waits for it before it answers. */
  held: undefined as Promise<void> | undefined,
}));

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
              await server.held;
              return {
                items: server.answer.items,
                completeness: { complete: server.answer.complete ?? true },
                timestamps: {
                  updatedAt: server.answer.items,
                  finishedAt: server.answer.finished
                    ? Date.now() - (server.answer.finishedAgoMs ?? 0)
                    : undefined,
                },
              };
            },
          }),
      },
    },
  },
}));

import { useExperimentRunItems } from "../use-experiment-run-items.ts";

const tick = () => new Promise((resolve) => setTimeout(resolve, 5));
const flush = () => act(async () => void (await tick()));

function Panel({ updatedAt, finishedAt }: { updatedAt: number; finishedAt?: number }) {
  const query = useExperimentRunItems({
    projectId: "p",
    experimentId: "e",
    runId: "r",
    timestamps: { updatedAt, finishedAt },
  });
  return (
    <span data-testid="items" data-behind={String(query.itemsBehind)}>
      {(query.data as { items?: number } | undefined)?.items}
    </span>
  );
}

function List({ updatedAt, finishedAt }: { updatedAt: number; finishedAt?: number }) {
  const [open, setOpen] = useState(true);
  return (
    <>
      <button onClick={() => setOpen((current) => !current)}>toggle</button>
      {open && <Panel updatedAt={updatedAt} finishedAt={finishedAt} />}
    </>
  );
}

async function openFresh() {
  const client = new QueryClient();
  const wrap = (updatedAt: number, finishedAt?: number) => (
    <QueryClientProvider client={client}>
      <List updatedAt={updatedAt} finishedAt={finishedAt} />
    </QueryClientProvider>
  );
  const view = render(wrap(20));
  await waitFor(() => expect(view.getByTestId("items").textContent).toBe("20"));
  return { view, wrap };
}

beforeEach(() => {
  server.reads = 0;
  server.answer = { items: 20 };
  server.held = undefined;
});
afterEach(cleanup);

describe("given a row opened while its run is going", () => {
  describe("when it is closed, the run finishes, and the row is opened again", () => {
    /** @scenario A finished run replaces the partial numbers of a running one */
    it("reads the items again instead of showing the half-done answer", async () => {
      const { view, wrap } = await openFresh();
      expect(view.getByTestId("items").textContent).toBe("20");
      expect(server.reads).toBe(1);

      await act(async () => view.getByText("toggle").click());
      server.answer = { items: 50 };
      view.rerender(wrap(50));
      await act(async () => view.getByText("toggle").click());
      await waitFor(() => expect(view.getByTestId("items").textContent).toBe("50"));
      expect(server.reads).toBe(2);
    });

    /** @scenario An open panel hides items that are behind the run while newer ones load */
    it("calls the cached older items behind on the first render of the reopened row", async () => {
      const { view, wrap } = await openFresh();
      expect(view.getByTestId("items").dataset.behind).toBe("false");
      await act(async () => view.getByText("toggle").click());
      view.rerender(wrap(50, 50));
      server.held = new Promise(() => {});
      await act(async () => view.getByText("toggle").click());
      await flush();
      expect(view.getByTestId("items").dataset.behind).toBe("true");
    });
  });
});

describe("given a row whose items are already newer than the list's run", () => {
  /** @scenario An open panel keeps items that are newer than the run and reads them once */
  it("reads the items once and does not read them again", async () => {
    server.answer = { items: 90 };
    const client = new QueryClient();
    const view = render(
      <QueryClientProvider client={client}>
        <List updatedAt={20} />
      </QueryClientProvider>,
    );
    await flush();
    await flush();
    expect(view.getByTestId("items").textContent).toBe("90");
    expect(server.reads).toBe(1);
  });
});

describe("given a run that has finished but whose results are still being stored", () => {
  /** @scenario A finished run whose results are still being stored is not drawn yet */
  it("holds the items back until the read says the run is whole", async () => {
    server.answer = { items: 20, finished: true, complete: false };
    const client = new QueryClient();
    const view = render(
      <QueryClientProvider client={client}>
        <List updatedAt={20} finishedAt={Date.now()} />
      </QueryClientProvider>,
    );
    await flush();
    expect(view.getByTestId("items").dataset.behind).toBe("true");
  });

  /** @scenario A finished run whose results are still being stored is not drawn yet */
  it("draws them once the read is complete", async () => {
    server.answer = { items: 20, finished: true, complete: true };
    const client = new QueryClient();
    const view = render(
      <QueryClientProvider client={client}>
        <List updatedAt={20} finishedAt={Date.now()} />
      </QueryClientProvider>,
    );
    await flush();
    expect(view.getByTestId("items").dataset.behind).toBe("false");
  });

  /** @scenario A finished run whose results are still being stored is not drawn yet */
  it("keeps drawing the partial items of a run that is still going", async () => {
    server.answer = { items: 20, complete: false };
    const client = new QueryClient();
    const view = render(
      <QueryClientProvider client={client}>
        <List updatedAt={20} />
      </QueryClientProvider>,
    );
    await flush();
    expect(view.getByTestId("items").dataset.behind).toBe("false");
  });
});

describe("given a finished run that stays incomplete past five minutes", () => {
  /** @scenario A finished run that never reaches its counts is drawn after five minutes */
  it("draws what is stored instead of waiting for ever", async () => {
    server.answer = { items: 20, finished: true, complete: false, finishedAgoMs: 6 * 60_000 };
    const client = new QueryClient();
    const view = render(
      <QueryClientProvider client={client}>
        <List updatedAt={20} finishedAt={Date.now() - 6 * 60_000} />
      </QueryClientProvider>,
    );
    await flush();
    expect(view.getByTestId("items").dataset.behind).toBe("false");
  });
});
