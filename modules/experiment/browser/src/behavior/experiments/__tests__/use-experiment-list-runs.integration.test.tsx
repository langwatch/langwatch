/**
 * @vitest-environment jsdom
 * @see modules/experiment/specs/experiment-list-page.feature
 */
import * as react from "@tanstack/react-query";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { useState, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Call = { id: string; settled: boolean; resolve: () => void; reject: () => void };
const server = vi.hoisted(() => ({ calls: [] as unknown[], peak: 0 }));
const calls = () => server.calls as Call[];

vi.mock("../../experiment-api.ts", () => {
  const keyOf = (experimentId: string) => ["runs", experimentId];
  return {
    experimentApi: {
      useUtils: () => {
        const client = react.useQueryClient();
        return {
          experiments: {
            getExperimentBatchEvaluationRuns: {
              invalidate: (
                { experimentId }: { experimentId: string },
                _filters?: unknown,
                options?: { cancelRefetch?: boolean },
              ) => client.invalidateQueries({ queryKey: keyOf(experimentId) }, options),
              // on a query already in flight this returns that call
              fetch: ({ experimentId }: { experimentId: string }) =>
                client.fetchQuery({ queryKey: keyOf(experimentId) }),
            },
          },
        };
      },
      experiments: {
        getExperimentBatchEvaluationRuns: {
          useQuery: (
            { experimentId }: { experimentId: string },
            options: Record<string, unknown>,
          ) =>
            react.useQuery({
              ...options,
              queryKey: keyOf(experimentId),
              queryFn: () =>
                new Promise((resolve, reject) => {
                  const call: Call = {
                    id: experimentId,
                    settled: false,
                    resolve: () => {
                      call.settled = true;
                      resolve({ runs: [] });
                    },
                    reject: () => {
                      call.settled = true;
                      reject(new Error("boom"));
                    },
                  };
                  server.calls.push(call);
                  server.peak = Math.max(server.peak, inFlight().length);
                }),
            }),
        },
      },
    },
  };
});

import { createRunSlotQueue } from "../run-slot-queue.ts";
import { useExperimentListRuns } from "../use-experiment-list-runs.ts";

const inFlight = () => calls().filter((call) => !call.settled);
const ids = (list: Call[]) => list.map((call) => call.id).toSorted();
/** A freed slot reaches the next row over several timers and renders, so its call is awaited. */
const eventually = (assertion: () => void) => waitFor(assertion, { timeout: 4_000 });
/** Waits until exactly these rows' calls are in flight. */
const expectInFlight = (expected: string[]) =>
  eventually(() => expect(ids(inFlight())).toEqual(expected));

/** One list row's hook, the way the row component calls it. */
function Row({
  id,
  slots,
  urgent = false,
  onRequeue,
}: {
  id: string;
  urgent?: boolean;
  slots: ReturnType<typeof createRunSlotQueue>;
  onRequeue?: (requeue: () => void) => void;
}) {
  const runs = useExperimentListRuns({
    projectId: "p",
    experimentId: id,
    enabled: true,
    urgent,
    slots,
  });
  onRequeue?.(runs.requeue);
  return null;
}

function setup({ ids: rowIds, cached = false }: { ids: string[]; cached?: boolean }) {
  const client = new QueryClient();
  const slots = createRunSlotQueue(4);
  if (cached) {
    // answers from six minutes ago: past the five minutes the hook keeps them fresh
    for (const id of rowIds) {
      client.setQueryData(["runs", id], { runs: [] }, { updatedAt: Date.now() - 6 * 60_000 });
    }
  }
  const wrap = (children: ReactNode) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return { client, slots, wrap };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 5));
const flush = () => act(async () => void (await tick()));
/** Runs `change`, then one tick; what follows from it later is awaited with `eventually`. */
const afterwards = (change: () => void) =>
  act(async () => {
    change();
    await tick();
  });

/** Answers every row's call, one at a time, with the other slots full while rows still wait. */
async function answerAll({ rows }: { rows: number }) {
  for (let left = rows; left > 0; left--) {
    await eventually(() => expect(inFlight()).toHaveLength(Math.min(4, left)));
    await afterwards(() => inFlight()[0]!.resolve());
  }
}

beforeEach(() => {
  server.calls = [];
  server.peak = 0;
});
afterEach(() => {
  cleanup();
  if (server.peak > 4)
    throw new Error(`${server.peak} calls were in flight at once; the limit is 4`);
});

describe("given a list whose rows call useExperimentListRuns", () => {
  describe("when the rows come back with answers cached past the cache time", () => {
    /** @scenario A remounted row with an old cached answer keeps its slot while it refetches */
    it("has at most four calls in flight, and the rest follow as each ends", async () => {
      const rowIds = Array.from({ length: 10 }, (_, index) => `e${index + 1}`);
      const { slots, wrap } = setup({ ids: rowIds, cached: true });
      render(wrap(rowIds.map((id) => <Row key={id} id={id} slots={slots} />)));
      await flush();
      await expectInFlight(["e1", "e2", "e3", "e4"]);
      await answerAll({ rows: 10 });
      expect(ids(calls())).toEqual(rowIds.toSorted());
    });
  });

  describe("when a row is opened while four calls are in flight", () => {
    /** @scenario An opened row waits in the same four slots, at the head of the line */
    it("keeps at most four calls in flight and serves the opened row next", async () => {
      const rowIds = ["e1", "e2", "e3", "e4", "e5", "e6"];
      const { slots, wrap } = setup({ ids: rowIds });
      function List() {
        const [opened, setOpened] = useState(false);
        return (
          <>
            <button onClick={() => setOpened(true)}>open</button>
            {rowIds.map((id) => (
              <Row key={id} id={id} slots={slots} urgent={opened && id === "e6"} />
            ))}
          </>
        );
      }
      const view = render(wrap(<List />));
      await flush();
      await afterwards(() => view.getByText("open").click());
      await expectInFlight(["e1", "e2", "e3", "e4"]);
      await afterwards(() => inFlight()[0]!.resolve());
      await expectInFlight(["e2", "e3", "e4", "e6"]);
    });
  });

  describe("when a row whose call is in flight is opened, closed or requeued", () => {
    /** @scenario An opened row waits in the same four slots, at the head of the line */
    it("keeps its slot, so no fifth call starts", async () => {
      const rowIds = ["e1", "e2", "e3", "e4", "e5"];
      const { slots, wrap } = setup({ ids: rowIds });
      function List() {
        const [opened, setOpened] = useState(false);
        return (
          <>
            <button onClick={() => setOpened((current) => !current)}>toggle</button>
            {rowIds.map((id) => (
              <Row key={id} id={id} slots={slots} urgent={opened && id === "e1"} />
            ))}
          </>
        );
      }
      const view = render(wrap(<List />));
      await flush();
      await afterwards(() => view.getByText("toggle").click());
      await expectInFlight(["e1", "e2", "e3", "e4"]);
      await afterwards(() => view.getByText("toggle").click());
      await expectInFlight(["e1", "e2", "e3", "e4"]);
    });
  });

  describe("when a row whose call is in flight is requeued with four slots busy", () => {
    for (const cached of [true, false]) {
      /** @scenario An opened row waits in the same four slots, at the head of the line */
      it(`starts no fifth call, then reads again once it ends (cached: ${cached})`, async () => {
        const rowIds = ["e1", "e2", "e3", "e4", "e5"];
        const { slots, wrap } = setup({ ids: rowIds, cached });
        const requeues: Record<string, () => void> = {};
        render(
          wrap(
            rowIds.map((id) => (
              <Row key={id} id={id} slots={slots} onRequeue={(fn) => (requeues[id] = fn)} />
            )),
          ),
        );
        await flush();
        await afterwards(() => requeues.e1!());
        await expectInFlight(["e1", "e2", "e3", "e4"]);
        await afterwards(() => inFlight()[0]!.resolve());
        await eventually(() => expect(calls().filter((call) => call.id === "e1")).toHaveLength(2));
      });
    }
  });

  describe("when a call fails", () => {
    /** @scenario A row gives its slot back when its call fails or the row goes away */
    it("gives the slot to the next row", async () => {
      const rowIds = ["e1", "e2", "e3", "e4", "e5"];
      const { slots, wrap } = setup({ ids: rowIds });
      render(wrap(rowIds.map((id) => <Row key={id} id={id} slots={slots} />)));
      await flush();
      await expectInFlight(["e1", "e2", "e3", "e4"]);
      await afterwards(() =>
        calls()
          .find((call) => call.id === "e1")!
          .reject(),
      );
      await expectInFlight(["e2", "e3", "e4", "e5"]);
    });
  });

  describe("when a row goes away while its call is in flight", () => {
    /** @scenario A row gives its slot back when its call fails or the row goes away */
    it("keeps the slot until the call ends, then gives it to the next row", async () => {
      const rowIds = ["e1", "e2", "e3", "e4", "e5"];
      const { slots, wrap } = setup({ ids: rowIds });
      function List() {
        const [shown, setShown] = useState(rowIds);
        return (
          <>
            <button onClick={() => setShown(shown.filter((id) => id !== "e1"))}>drop</button>
            {shown.map((id) => (
              <Row key={id} id={id} slots={slots} />
            ))}
          </>
        );
      }
      const view = render(wrap(<List />));
      await flush();
      await expectInFlight(["e1", "e2", "e3", "e4"]);
      await afterwards(() => view.getByText("drop").click());
      await expectInFlight(["e1", "e2", "e3", "e4"]);
      await afterwards(() =>
        calls()
          .find((call) => call.id === "e1")!
          .resolve(),
      );
      await expectInFlight(["e2", "e3", "e4", "e5"]);
    });
  });

  describe("when a row that is still waiting for a slot goes away", () => {
    /** @scenario A row gives its slot back when its call fails or the row goes away */
    it("leaves the line at once", async () => {
      const rowIds = ["e1", "e2", "e3", "e4", "e5", "e6"];
      const { slots, wrap } = setup({ ids: rowIds });
      function List() {
        const [shown, setShown] = useState(rowIds);
        return (
          <>
            <button onClick={() => setShown(shown.filter((id) => id !== "e5"))}>drop</button>
            {shown.map((id) => (
              <Row key={id} id={id} slots={slots} />
            ))}
          </>
        );
      }
      const view = render(wrap(<List />));
      await flush();
      await afterwards(() => view.getByText("drop").click());
      await eventually(() => expect(slots.queued("e5")).toBe(false));
      await afterwards(() =>
        calls()
          .find((call) => call.id === "e1")!
          .resolve(),
      );
      await expectInFlight(["e2", "e3", "e4", "e6"]);
    });
  });

  describe("when cached runs have fallen behind the list", () => {
    /** @scenario A closed row whose runs fell behind goes back through the slots */
    it("fetches again through the slots, four at a time", async () => {
      const rowIds = ["e1", "e2", "e3", "e4", "e5"];
      const { slots, wrap } = setup({ ids: rowIds });
      const requeues = new Map<string, () => void>();
      render(
        wrap(
          rowIds.map((id) => (
            <Row key={id} id={id} slots={slots} onRequeue={(fn) => requeues.set(id, fn)} />
          )),
        ),
      );
      await flush();
      await answerAll({ rows: 5 });
      await eventually(() => expect(rowIds.some((id) => slots.granted(id))).toBe(false));
      calls().length = 0;
      await afterwards(() => {
        for (const requeue of requeues.values()) requeue();
      });
      await expectInFlight(["e1", "e2", "e3", "e4"]);
      await afterwards(() => inFlight()[0]!.resolve());
      await expectInFlight(["e2", "e3", "e4", "e5"]);
      expect(ids(calls())).toEqual(rowIds);
    });
  });
});
