import { renderWithDesignSystem } from "@langwatch/design-system/testing";
/**
 * @vitest-environment jsdom
 * @see modules/experiment/specs/experiment-compare-page.feature
 */
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import ExperimentsPage from "../experiments.screen.tsx";
import {
  compare,
  publishWorkflowHost,
  queryClient,
  resetServer,
  serve,
  server,
  tick,
} from "./compare-screen-double.tsx";

vi.mock("@langwatch/browser-host/use-router", async () =>
  (await import("./compare-screen-double.tsx")).routerDouble(),
);
vi.mock("@langwatch/browser-host/use-organization-team-project", async () =>
  (await import("./compare-screen-double.tsx")).projectDouble(),
);
vi.mock("../../../../behavior/experiment-api.ts", async () =>
  (await import("./compare-screen-double.tsx")).apiDouble(),
);

/** Re-rendered with the test's rerender: the compiler must not hold its element. */
const Page = () => {
  "use no memo";
  return (
    <QueryClientProvider client={queryClient}>
      <ExperimentsPage />
    </QueryClientProvider>
  );
};

beforeEach(() => {
  queryClient.clear();
  resetServer();
  publishWorkflowHost();
});
afterEach(cleanup);

describe("given a comparison whose picks, projects or reads change", () => {
  const user = () => userEvent.setup({ pointerEventsCheck: 0 });

  /** @scenario Picks belong to their project */
  it("keeps picks per project and closes the comparison when the project changes", async () => {
    serve([
      { id: "e1", passed: 0.9 },
      { id: "e2", passed: 0.7 },
    ]);
    const actor = user();
    const view = renderWithDesignSystem(<Page />);
    await compare(actor, ["e1", "e2"]);
    expect(screen.getByRole("table", { name: "Experiments side by side" })).toBeTruthy();
    server.asked = new Set();
    server.askedIn = new Set();
    server.project = { id: "project_2", slug: "other" };
    view.rerender(<Page />);
    expect(screen.queryByRole("table", { name: "Experiments side by side" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Comparison" })).toBeNull();
    expect(server.askedIn.has("project_1")).toBe(false);
    server.project = { id: "project_1", slug: "proj" };
    view.rerender(<Page />);
    expect(screen.getByText("2 selected")).toBeTruthy();
    expect(screen.queryByRole("table", { name: "Experiments side by side" })).toBeNull();
  });

  /** @scenario A deleted experiment leaves the picks */
  it("takes a deleted experiment out of the picks, whichever page it was ticked on", async () => {
    serve([
      { id: "e1", passed: 0.9 },
      { id: "e2", passed: 0.7 },
      { id: "e3", passed: 0.6 },
    ]);
    const actor = user();
    const view = renderWithDesignSystem(<Page />);
    await tick(actor, "e1");
    await tick(actor, "e2");
    await tick(actor, "e3");
    await actor.click(screen.getByRole("button", { name: "Actions for Experiment e2" }));
    await actor.click(screen.getByRole("menuitem", { name: /Delete/ }));
    await actor.click(screen.getByRole("button", { name: "Delete" }));
    view.rerender(<Page />);
    expect(screen.getByText("2 selected")).toBeTruthy();
    await actor.click(screen.getByRole("button", { name: "Compare" }));
    const table = screen.getByRole("table", { name: "Experiments side by side" });
    expect(within(table).queryByRole("columnheader", { name: /Experiment e2/ })).toBeNull();
    expect(within(table).getByRole("columnheader", { name: /Experiment e1/ })).toBeTruthy();
    expect(within(table).getByRole("columnheader", { name: /Experiment e3/ })).toBeTruthy();
  });

  /** @scenario A workbench experiment with no listed dataset reads its setup */
  it("draws no verdict while a setup is still on its way", async () => {
    serve([
      { id: "e1", passed: 0.9 },
      { id: "e2", passed: 0.7 },
    ]);
    server.rows = server.rows.map((row, at) =>
      at === 0
        ? { ...(row as object), type: "EVALUATIONS_V3", dataset: undefined, workbenchState: {} }
        : row,
    );
    server.heldSetups.add("slug-e1");
    renderWithDesignSystem(<Page />);
    await compare(user(), ["e1", "e2"]);
    expect(screen.queryByText(/not recorded/)).toBeNull();
    expect(screen.queryByText("Best")).toBeNull();
    expect(screen.queryByText(/leads on/)).toBeNull();
    expect(screen.queryByText("Nothing to compare yet")).toBeNull();
  });

  /** @scenario A failed read is shown as failed, never as empty */
  it("marks the column whose runs failed and still shows the others", async () => {
    serve([
      { id: "e1", passed: 0.9 },
      { id: "e2", passed: 0.7 },
      { id: "e3", passed: 0.6 },
    ]);
    server.failing.add("e2");
    renderWithDesignSystem(<Page />);
    await compare(user(), ["e1", "e2", "e3"]);
    expect(screen.getByText("Could not load its runs")).toBeTruthy();
    const table = screen.getByRole("table", { name: "Experiments side by side" });
    expect(within(table).getByText("90.0%")).toBeTruthy();
    expect(within(table).queryByText("70.0%")).toBeNull();
  });

  /** @scenario When every runs read fails the notice says so */
  it("says the runs could not be loaded when every runs read fails", async () => {
    serve([
      { id: "e1", passed: 0.9 },
      { id: "e2", passed: 0.7 },
    ]);
    server.failing.add("e1");
    server.failing.add("e2");
    renderWithDesignSystem(<Page />);
    await compare(user(), ["e1", "e2"]);
    expect(screen.getByText("Could not load enough to compare")).toBeTruthy();
    expect(
      screen.getByText("Could not load the runs of Experiment e1 and Experiment e2."),
    ).toBeTruthy();
    expect(screen.queryByText("Nothing to compare yet")).toBeNull();
    expect(screen.queryByText(/Pick at least two experiments/)).toBeNull();
  });

  /** @scenario Cells of a column not read yet say why they are empty */
  it("reads out a failed column as failed and a loading one as loading, never as not recorded", async () => {
    serve([
      { id: "e1", passed: 0.9 },
      { id: "e2", passed: 0.7 },
      { id: "e3", passed: 0.6 },
    ]);
    server.rows = server.rows.map((row, at) =>
      at === 1
        ? { ...(row as object), type: "EVALUATIONS_V3", dataset: undefined, workbenchState: {} }
        : row,
    );
    server.failing.add("e1");
    server.heldSetups.add("slug-e2");
    renderWithDesignSystem(<Page />);
    await compare(user(), ["e1", "e2", "e3"]);
    const table = screen.getByRole("table", { name: "Experiments side by side" });
    const cellsOf = (column: number) =>
      within(table)
        .getAllByRole("row")
        .slice(1)
        .map((row) => within(row).getAllByRole("cell")[column]!.textContent);
    // One cell per row: the score, cost, latency, items and dataset.
    expect(new Set(cellsOf(0))).toEqual(new Set(["—Failed to load"]));
    expect(new Set(cellsOf(1))).toEqual(new Set(["—Loading"]));
    expect(within(table).queryByText("Not recorded")).toBeNull();
  });

  /** @scenario No Best badge while a column is loading */
  it("crowns nobody while a third experiment is still loading, and keeps the numbers", async () => {
    serve([
      { id: "e1", passed: 0.9 },
      { id: "e2", passed: 0.7 },
      { id: "e3", passed: 0.99 },
    ]);
    server.rows = server.rows.map((row, at) =>
      at === 2
        ? { ...(row as object), type: "EVALUATIONS_V3", dataset: undefined, workbenchState: {} }
        : row,
    );
    server.heldSetups.add("slug-e3");
    renderWithDesignSystem(<Page />);
    await compare(user(), ["e1", "e2", "e3"]);
    const table = screen.getByRole("table", { name: "Experiments side by side" });
    expect(within(table).getByText("90.0%")).toBeTruthy();
    expect(within(table).getByText("70.0%")).toBeTruthy();
    expect(within(table).queryByText("Best")).toBeNull();
  });

  /** @scenario No Best badge from runs the list cached */
  it("crowns nobody from cached runs until they are read again", async () => {
    serve([
      { id: "e1", passed: 0.9 },
      { id: "e2", passed: 0.7 },
    ]);
    server.cachedRuns.add("e2");
    renderWithDesignSystem(<Page />);
    await compare(user(), ["e1", "e2"]);
    const table = screen.getByRole("table", { name: "Experiments side by side" });
    expect(within(table).queryByText("Best")).toBeNull();
    expect(within(table).queryByText("70.0%")).toBeNull();
  });

  /** @scenario A failed read can be retried in its column */
  it("retries a failed runs read from its column", async () => {
    serve([
      { id: "e1", passed: 0.9 },
      { id: "e2", passed: 0.7 },
    ]);
    server.failing.add("e2");
    const actor = user();
    renderWithDesignSystem(<Page />);
    await compare(actor, ["e1", "e2"]);
    await actor.click(screen.getByRole("button", { name: "Retry" }));
    const table = screen.getByRole("table", { name: "Experiments side by side" });
    expect(within(table).getByText("70.0%")).toBeTruthy();
    expect(screen.queryByText("Could not load its runs")).toBeNull();
  });

  /** @scenario A failed setup read is a failure, not an unrecorded dataset */
  it("shows a failed setup read as a failure with Retry, not as an unrecorded dataset", async () => {
    serve([
      { id: "e1", passed: 0.9 },
      { id: "e2", passed: 0.7 },
    ]);
    server.rows = server.rows.map((row, at) =>
      at === 0
        ? { ...(row as object), type: "EVALUATIONS_V3", dataset: undefined, workbenchState: {} }
        : row,
    );
    server.failingSetups.add("slug-e1");
    const actor = user();
    renderWithDesignSystem(<Page />);
    await compare(actor, ["e1", "e2"]);
    expect(screen.getByText("Could not load its setup")).toBeTruthy();
    expect(screen.queryByText(/not recorded/)).toBeNull();
    server.setups["slug-e1"] = {
      activeDatasetId: "local",
      datasets: [{ id: "local", name: "Tickets", type: "saved", datasetId: "d1" }],
    };
    await actor.click(screen.getByRole("button", { name: "Retry" }));
    expect(screen.queryByText("Could not load its setup")).toBeNull();
    expect(screen.getByText(/Experiment e1 leads/)).toBeTruthy();
  });

  /** @scenario A pick made before the first run shows its run */
  it("shows the run of an experiment that was ticked before it ran", async () => {
    serve([
      { id: "e1", passed: 0.9 },
      { id: "e2", passed: 0.7 },
    ]);
    const ranLater = server.rows[0] as { runsSummary: unknown; name: string };
    const withRuns = { ...ranLater };
    server.rows[0] = { ...ranLater, runsSummary: { count: 0, primaryMetric: null, latestRun: {} } };
    const actor = user();
    const view = renderWithDesignSystem(<Page />);
    await tick(actor, "e1");
    await tick(actor, "e2");
    server.rows[0] = { ...withRuns, name: "Experiment e1" };
    view.rerender(<Page />);
    await actor.click(screen.getByRole("button", { name: "Compare" }));
    const table = screen.getByRole("table", { name: "Experiments side by side" });
    expect(within(table).getByText("90.0%")).toBeTruthy();
    expect(screen.queryByText("No runs yet")).toBeNull();
  });

  /** @scenario A pick the list shows with no runs is not read */
  it("does not read the runs of an experiment the list shows with none", async () => {
    serve([
      { id: "e1", passed: 0.9 },
      { id: "e2", passed: 0.7 },
    ]);
    const first = server.rows[0] as object;
    server.rows[0] = { ...first, runsSummary: { count: 0, primaryMetric: null, latestRun: {} } };
    const actor = user();
    renderWithDesignSystem(<Page />);
    await compare(actor, ["e1", "e2"]);
    expect(server.enabledRuns.get("e1")).toBe(false);
    expect(server.enabledRuns.get("e2")).toBe(true);
    expect(screen.getAllByText("No runs yet").length).toBeGreaterThan(0);
  });

  /** @scenario A pick the list no longer shows is still read */
  it("reads the runs of a pick with no runs when the list cannot refresh it", async () => {
    serve([
      { id: "e1", passed: 0.9 },
      { id: "e2", passed: 0.7 },
    ]);
    const first = server.rows[0] as object;
    server.rows[0] = { ...first, runsSummary: { count: 0, primaryMetric: null, latestRun: {} } };
    const actor = user();
    const view = renderWithDesignSystem(<Page />);
    await tick(actor, "e1");
    await tick(actor, "e2");
    server.rows = server.rows.slice(1);
    view.rerender(<Page />);
    await actor.click(screen.getByRole("button", { name: "Compare" }));
    expect(server.enabledRuns.get("e1")).toBe(true);
    const table = screen.getByRole("table", { name: "Experiments side by side" });
    expect(within(table).getByText("90.0%")).toBeTruthy();
  });

  /** @scenario A failed re-read is never ranked from the cached runs */
  it("shows a failed re-read as failed, with Retry, and ranks nothing from the cached copy", async () => {
    serve([
      { id: "e1", passed: 0.9 },
      { id: "e2", passed: 0.7 },
      { id: "e3", passed: 0.6 },
    ]);
    server.failingHeld.add("e2");
    const actor = user();
    renderWithDesignSystem(<Page />);
    await compare(actor, ["e1", "e2", "e3"]);
    expect(screen.getByText("Could not load its runs")).toBeTruthy();
    const table = screen.getByRole("table", { name: "Experiments side by side" });
    expect(within(table).queryByText("70.0%")).toBeNull();
    await actor.click(screen.getByRole("button", { name: "Retry" }));
    expect(screen.queryByText("Could not load its runs")).toBeNull();
    expect(within(table).getByText("70.0%")).toBeTruthy();
  });
});
