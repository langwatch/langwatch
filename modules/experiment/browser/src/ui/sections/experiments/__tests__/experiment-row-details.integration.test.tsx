/**
 * @vitest-environment jsdom
 * @see modules/experiment/specs/experiment-list-page.feature
 */
import { ListTable } from "@langwatch/design-system/list-table";
import { Table } from "@langwatch/design-system/primitives";
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { cleanup, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";

const server = vi.hoisted(() => ({
  items: undefined as unknown,
  itemsFetching: false,
}));

vi.mock("../../../../behavior/experiment-api.ts", () => ({
  experimentApi: {
    experiments: {
      getExperimentBatchEvaluationRun: {
        useQuery: () => ({
          isLoading: false,
          isFetching: server.itemsFetching,
          fetchStatus: server.itemsFetching ? "fetching" : "idle",
          isError: false,
          error: null,
          refetch: vi.fn(),
          data: server.items,
        }),
      },
    },
  },
}));

import { ExperimentRowDetails } from "../experiment-row-details.tsx";

afterEach(() => {
  cleanup();
  server.items = undefined;
  server.itemsFetching = false;
});

const run = (updatedAt: number, finishedAt?: number) =>
  ({
    experimentId: "e1",
    runId: "r1",
    workflowVersion: null,
    timestamps: { createdAt: 1, updatedAt, finishedAt },
    summary: { evaluations: {} },
    completeness: { complete: true },
    dataset: [],
    evaluations: [],
    targets: null,
  }) as never;

const runsQuery = (overrides: Record<string, unknown> = {}) => ({
  isLoading: false,
  isError: false,
  error: null,
  data: { runs: [] },
  refetch: vi.fn(),
  busy: false,
  requeue: vi.fn(),
  ...overrides,
});

function show(props: Partial<Parameters<typeof ExperimentRowDetails>[0]>) {
  return renderWithDesignSystem(
    <ListTable width="full">
      <Table.Body>
        <ExperimentRowDetails
          experimentId="e1"
          displayName="Tickets"
          datasetName={undefined}
          projectId="p"
          hasRuns
          runsQuery={runsQuery()}
          runs={[run(5)]}
          fresh
          metric={undefined}
          resultsHref="/p/experiments/tickets"
          editHref={undefined}
          onClose={vi.fn()}
          {...props}
        />
      </Table.Body>
    </ListTable>,
  );
}

describe("given an opened row whose runs are behind the list", () => {
  /** @scenario An open panel offers a retry when the runs stay behind the list */
  it("shows a skeleton while a runs call is on its way", () => {
    show({ fresh: false, runsQuery: runsQuery({ busy: true }) });
    expect(screen.getByText(/loading targets/i)).toBeTruthy();
    expect(screen.queryByText(/try again/i)).toBeNull();
  });

  /** @scenario An open panel offers a retry when the runs stay behind the list */
  it("shows a note with Try again, which asks for the runs again, once nothing is on its way", async () => {
    const requeue = vi.fn();
    show({ fresh: false, runsQuery: runsQuery({ busy: false, requeue }) });
    expect(screen.queryByText(/loading targets/i)).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: /try again/i }));
    expect(requeue).toHaveBeenCalledTimes(1);
  });
});

describe("given an opened row whose runs call failed", () => {
  /** @scenario A row gives its slot back when its call fails or the row goes away */
  it("sends Try again through the slot queue, never straight to the wire", async () => {
    const requeue = vi.fn();
    const refetch = vi.fn();
    show({ runsQuery: runsQuery({ isError: true, error: new Error("boom"), requeue, refetch }) });
    await userEvent.click(screen.getByRole("button", { name: /try again/i }));
    expect(requeue).toHaveBeenCalledTimes(1);
    expect(refetch).not.toHaveBeenCalled();
  });
});

describe("given an opened row whose cached items are older than the list's run", () => {
  /** @scenario An open panel hides items that are behind the run while newer ones load */
  it("shows the skeleton instead of the old table while the items are fetched again", () => {
    server.items = run(3);
    server.itemsFetching = true;
    show({ runs: [run(5, 5)] });
    expect(screen.getByText(/loading targets/i)).toBeTruthy();
  });

  /** @scenario An open panel keeps its items while a live run moves on */
  it("keeps the items of a run that is still going drawn while newer ones load", () => {
    server.items = run(3);
    server.itemsFetching = true;
    show({ runs: [run(5)] });
    expect(screen.queryByText(/loading targets/i)).toBeNull();
  });

  /** @scenario An open panel that sees the run end brings the row up to date */
  it("asks for the runs again once when the items say the run ended", () => {
    const requeue = vi.fn();
    server.items = run(9, 9);
    show({ runs: [run(5)], runsQuery: runsQuery({ requeue }) });
    expect(requeue).toHaveBeenCalledTimes(1);
  });

  /** @scenario An open panel hides items that are behind the run while newer ones load */
  it("shows no skeleton once the items match the run", () => {
    server.items = run(5);
    server.itemsFetching = true;
    show({ runs: [run(5)] });
    expect(screen.queryByText(/loading targets/i)).toBeNull();
  });
});

describe("given an opened row whose items are newer than the list's run", () => {
  /** @scenario An open panel hides items that are behind the run while newer ones load */
  it("keeps the items drawn while a hinted refetch is on the wire", () => {
    server.items = run(9);
    server.itemsFetching = true;
    show({ runs: [run(5)] });
    expect(screen.queryByText(/loading targets/i)).toBeNull();
  });
});

describe("given an opened row of an experiment that has run", () => {
  /** @scenario An open row leads on to its results and its editor */
  it("links to the results and, for an editor, to the workbench", () => {
    show({ editHref: "/p/experiments/workbench/tickets" });
    expect(screen.getByRole("link", { name: "View results of Tickets" })).toHaveAttribute(
      "href",
      "/p/experiments/tickets",
    );
    expect(screen.getByRole("link", { name: "Edit Tickets" })).toHaveAttribute(
      "href",
      "/p/experiments/workbench/tickets",
    );
  });

  /** @scenario An open row leads on to its results and its editor */
  it("offers no editor to a reader, and no results before a first run", () => {
    show({ editHref: undefined, hasRuns: false, runs: [] });
    expect(screen.queryByRole("link", { name: "Edit Tickets" })).toBeNull();
    expect(screen.queryByRole("link", { name: "View results of Tickets" })).toBeNull();
  });
});

describe("given a picked evaluator that the latest run does not report", () => {
  /** @scenario A target stays listed when the picked evaluator is not in the latest run */
  it("still lists every target of the latest run, as not scored", () => {
    server.items = {
      ...(run(5) as object),
      targets: [{ id: "t1", name: "Target one", type: "prompt" }],
      dataset: [{ index: 0, targetId: "t1", entry: {}, cost: null, duration: null, error: null }],
      evaluations: [
        { evaluator: "c", targetId: "t1", status: "processed", index: 0, passed: true },
      ],
    };
    show({
      runs: [run(5)],
      metric: { key: "old", evaluatorId: "old", label: "old check", kind: "passRate" },
    });
    expect(screen.getByText("Target one")).toBeTruthy();
    expect(screen.getByText("Not scored")).toBeTruthy();
    expect(screen.queryByText(/no targets scored yet/i)).toBeNull();
  });
});

describe("given an ended run whose targets cost more than the run did", () => {
  const items = (cost: number) => ({
    ...(run(5, 5) as object),
    targets: [
      { id: "t1", name: "Target one", type: "prompt" },
      { id: "t2", name: "Target two", type: "prompt" },
    ],
    dataset: ["t1", "t2"].map((targetId, index) => ({
      index,
      targetId,
      entry: {},
      cost,
      duration: null,
      error: null,
    })),
    evaluations: [],
  });
  const ranWith = (datasetCost: number) =>
    ({ ...(run(5, 5) as object), summary: { evaluations: {}, datasetCost } }) as never;
  const metric = { key: "c", evaluatorId: "c", label: "correct", kind: "passRate" } as const;

  /** @scenario A run that reused earlier results shows no cost per target */
  it("shows no cost per target and says why", () => {
    server.items = items(0.55);
    show({ runs: [ranWith(0.1)], metric });
    expect(screen.queryAllByText("$0.55")).toHaveLength(0);
    expect(
      screen.getAllByText("This run reused earlier results, so cost per target is not known"),
    ).toHaveLength(2);
  });

  /** @scenario A run that reused earlier results shows no cost per target */
  it("keeps the costs when they add up to the run's own", () => {
    server.items = items(0.55);
    show({ runs: [ranWith(1.1)], metric });
    expect(screen.getAllByText("$0.55")).toHaveLength(2);
  });
});

describe("given a live run, or items that name no target", () => {
  const targets = [
    { id: "t1", name: "Target one", type: "prompt" },
    { id: "t2", name: "Target two", type: "prompt" },
  ];
  const row = (targetId: string | null, index: number, cost: number) => ({
    index,
    targetId,
    entry: {},
    cost,
    duration: null,
    error: null,
  });
  const metric = { key: "c", evaluatorId: "c", label: "correct", kind: "passRate" } as const;
  const listed = (timestamps: object, datasetCost: number) =>
    ({
      ...(run(5) as object),
      timestamps,
      summary: { evaluations: {}, datasetCost },
    }) as never;

  /** @scenario A run that reused earlier results shows no cost per target */
  it("shows no cost per target until a live run has ended, and says so", () => {
    server.items = {
      ...(run(5) as object),
      targets,
      dataset: [row("t1", 0, 0.1)],
      evaluations: [],
    };
    show({ runs: [listed({ createdAt: 1, updatedAt: 5 }, 0.1)], metric });
    expect(screen.queryAllByText("$0.10")).toHaveLength(0);
    expect(screen.getAllByText("Cost per target is shown once the run ends")).toHaveLength(2);
  });

  /** @scenario A run that reused earlier results shows no cost per target */
  it("counts items that name no target when it compares with the run's own cost", () => {
    server.items = {
      ...(run(5, 5) as object),
      targets,
      dataset: [row("t1", 0, 0.1), row("t2", 1, 0.1), row(null, 2, 2)],
      evaluations: [],
    };
    show({ runs: [listed({ createdAt: 1, updatedAt: 5, finishedAt: 5 }, 0.2)], metric });
    expect(screen.queryAllByText("$0.10")).toHaveLength(0);
    expect(
      screen.getAllByText("This run reused earlier results, so cost per target is not known"),
    ).toHaveLength(2);
  });
});
