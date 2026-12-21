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

describe("given the experiments list with experiments to compare", () => {
  const user = () => userEvent.setup({ pointerEventsCheck: 0 });

  /** @scenario Ticking experiments offers a comparison */
  it("offers a comparison once experiments are ticked, and none before", async () => {
    serve([
      { id: "e1", passed: 0.9 },
      { id: "e2", passed: 0.7 },
      { id: "e3", passed: 0.6 },
    ]);
    const actor = user();
    renderWithDesignSystem(<Page />);
    expect(screen.queryByRole("region", { name: "Comparison" })).toBeNull();
    await tick(actor, "e1");
    expect(screen.getByRole("button", { name: "Compare" }).hasAttribute("disabled")).toBe(true);
    await tick(actor, "e2");
    const bar = screen.getByRole("region", { name: "Comparison" });
    expect(within(bar).getByText("2 selected")).toBeTruthy();
    expect(within(bar).getByRole("button", { name: "Compare" }).hasAttribute("disabled")).toBe(
      false,
    );
    await actor.click(within(bar).getByRole("button", { name: "Clear" }));
    expect(screen.queryByRole("region", { name: "Comparison" })).toBeNull();
  });

  /** @scenario The bar stays clear of the Ask Langy launcher */
  it("rests the bar above the launcher's corner", async () => {
    serve([
      { id: "e1", passed: 0.9 },
      { id: "e2", passed: 0.7 },
    ]);
    const actor = user();
    renderWithDesignSystem(<Page />);
    await tick(actor, "e1");
    await tick(actor, "e2");
    const bar = screen.getByRole("region", { name: "Comparison" });
    // The launcher is 20px from the edge and 46px tall.
    expect(Number.parseInt(getComputedStyle(bar).bottom, 10)).toBeGreaterThanOrEqual(66);
  });

  /** @scenario Picking is capped at five experiments */
  it("disables the other boxes once five are ticked and says why", async () => {
    serve(Array.from({ length: 6 }, (_, at) => ({ id: `e${at + 1}`, passed: 0.5 })));
    const actor = user();
    renderWithDesignSystem(<Page />);
    for (const id of ["e1", "e2", "e3", "e4", "e5"]) await tick(actor, id);
    const sixth = screen.getByRole("checkbox", { name: "Select Experiment e6 to compare" });
    expect(sixth.hasAttribute("disabled")).toBe(true);
    expect(screen.getByTitle("Compare up to 5 experiments at once")).toBeTruthy();
    expect(screen.getByText("5 selected")).toBeTruthy();
    expect(screen.getByText("5 is the most you can compare")).toBeTruthy();
    expect(
      screen
        .getByRole("checkbox", { name: "Select Experiment e1 to compare" })
        .hasAttribute("disabled"),
    ).toBe(false);
  });

  /** @scenario A comparison has a column per experiment and rows for what decides */
  it("draws a column per experiment with the primary scorer, cost, latency, items and dataset", async () => {
    serve([
      { id: "e1", passed: 0.9 },
      { id: "e2", passed: 0.7 },
    ]);
    const actor = user();
    renderWithDesignSystem(<Page />);
    await compare(actor, ["e1", "e2"]);
    const table = screen.getByRole("table", { name: "Experiments side by side" });
    expect(within(table).getByRole("columnheader", { name: /Experiment e1/ })).toBeTruthy();
    expect(within(table).getByRole("columnheader", { name: /Experiment e2/ })).toBeTruthy();
    const rowOf = (label: RegExp) =>
      within(table).getByRole("rowheader", { name: label }).closest("tr")!;
    expect(within(rowOf(/correct pass rate/)).getByText("90.0%")).toBeTruthy();
    expect(within(rowOf(/correct pass rate/)).getByText("70.0%")).toBeTruthy();
    expect(within(rowOf(/Cost/)).getAllByText("$0.50")).toHaveLength(2);
    expect(within(rowOf(/Latency/)).getAllByText("900ms")).toHaveLength(2);
    expect(within(rowOf(/Items/)).getAllByText("200")).toHaveLength(2);
    expect(within(rowOf(/Dataset/)).getAllByText("Tickets")).toHaveLength(2);
    expect(screen.getByText("Experiment e1 leads on correct pass rate, 90.0%")).toBeTruthy();
    expect(within(table).getAllByText("Best")).toHaveLength(1);
  });

  /** @scenario Different datasets cannot be compared */
  it("names no best one and says both datasets when they differ", async () => {
    serve([
      { id: "e1", passed: 0.9 },
      { id: "e2", passed: 0.7, dataset: { id: "d2", name: "Refunds" } },
    ]);
    const actor = user();
    renderWithDesignSystem(<Page />);
    await compare(actor, ["e1", "e2"]);
    expect(screen.getByText("These cannot be ranked against each other")).toBeTruthy();
    expect(screen.getByText(/Different datasets: Tickets, Refunds/)).toBeTruthy();
    expect(screen.queryByText("Best")).toBeNull();
  });

  /** @scenario A dataset nobody recorded cannot be confirmed as the same */
  it("says an SDK experiment's dataset is not recorded", async () => {
    serve([
      { id: "e1", passed: 0.9 },
      { id: "e2", passed: 0.7, dataset: null },
    ]);
    const actor = user();
    renderWithDesignSystem(<Page />);
    await compare(actor, ["e1", "e2"]);
    expect(screen.getByText(/Dataset not recorded for Experiment e2/)).toBeTruthy();
    expect(screen.queryByText("Best")).toBeNull();
  });

  /** @scenario A column says when fewer items were scored than run */
  it("says in the column's heading how many items were scored, whatever the other columns have", async () => {
    serve([
      { id: "e1", passed: 0.9, items: 20, decided: 12 },
      { id: "e2", passed: 0.7, items: 20 },
      { id: "e3", passed: 0, items: 20, scored: false },
    ]);
    renderWithDesignSystem(<Page />);
    await compare(user(), ["e1", "e2", "e3"]);
    const table = screen.getByRole("table", { name: "Experiments side by side" });
    expect(within(table).getByText("12 of 20 items scored")).toBeTruthy();
    expect(within(table).getAllByText(/items scored/)).toHaveLength(1);
  });

  /** @scenario A run in which nothing was scored shows no latency */
  it("says nothing was scored and shows no latency for it, but keeps its cost", async () => {
    serve([
      { id: "e1", passed: 0.9, items: 20 },
      { id: "e3", passed: 0, items: 20, scored: false },
    ]);
    renderWithDesignSystem(<Page />);
    await compare(user(), ["e1", "e3"]);
    const table = screen.getByRole("table", { name: "Experiments side by side" });
    expect(within(table).getByText("Nothing was scored")).toBeTruthy();
    expect(within(table).queryByText(/error/i)).toBeNull();
    const latency = within(table)
      .getByRole("rowheader", { name: /Latency/ })
      .closest("tr")!;
    expect(within(latency).getAllByText("900ms")).toHaveLength(1);
    expect(within(latency).getByText("Nothing was scored, so no latency")).toBeTruthy();
    const cost = within(table).getByRole("rowheader", { name: /Cost/ }).closest("tr")!;
    expect(within(cost).getAllByText("$0.50")).toHaveLength(2);
  });

  /** @scenario Different item counts cannot be compared */
  it("says the item counts differ", async () => {
    serve([
      { id: "e1", passed: 0.9, items: 100 },
      { id: "e2", passed: 0.7, items: 120 },
    ]);
    const actor = user();
    renderWithDesignSystem(<Page />);
    await compare(actor, ["e1", "e2"]);
    expect(screen.getByText(/Different item counts: 100, 120/)).toBeTruthy();
  });

  /** @scenario A pick survives a search or another page */
  it("keeps a ticked experiment as a column after a search hides its row", async () => {
    serve([
      { id: "e1", passed: 0.9 },
      { id: "e2", passed: 0.7 },
    ]);
    const actor = user();
    renderWithDesignSystem(<Page />);
    await tick(actor, "e1");
    await actor.type(
      screen.getByRole("searchbox", { name: "Search experiments" }),
      "Experiment e2",
    );
    expect(screen.queryByRole("checkbox", { name: "Select Experiment e1 to compare" })).toBeNull();
    await tick(actor, "e2");
    await actor.click(screen.getByRole("button", { name: "Compare" }));
    const table = screen.getByRole("table", { name: "Experiments side by side" });
    expect(within(table).getByRole("columnheader", { name: /Experiment e1/ })).toBeTruthy();
  });

  /** @scenario The comparison reads the runs once per experiment */
  it("reads each experiment's runs once and no run items", async () => {
    serve([
      { id: "e1", passed: 0.9 },
      { id: "e2", passed: 0.7 },
      { id: "e3", passed: 0.5 },
    ]);
    renderWithDesignSystem(<Page />);
    await compare(user(), ["e1", "e2", "e3"]);
    expect([...server.asked].toSorted()).toEqual(["runs:e1", "runs:e2", "runs:e3"]);
  });

  /** @scenario A workbench experiment with no listed dataset reads its setup */
  it("reads the setup of a workbench experiment and shows its saved dataset", async () => {
    serve([
      { id: "e1", passed: 0.9 },
      { id: "e2", passed: 0.7 },
    ]);
    server.rows = server.rows.map((row, at) =>
      at === 0
        ? { ...(row as object), type: "EVALUATIONS_V3", dataset: undefined, workbenchState: {} }
        : row,
    );
    server.setups["slug-e1"] = {
      activeDatasetId: "local",
      datasets: [{ id: "local", name: "Tickets", type: "saved", datasetId: "d1" }],
    };
    renderWithDesignSystem(<Page />);
    await compare(user(), ["e1", "e2"]);
    expect([...server.asked].toSorted()).toEqual(["runs:e1", "runs:e2", "setup:slug-e1"]);
    const table = screen.getByRole("table", { name: "Experiments side by side" });
    expect(within(table).getAllByText("Tickets")).toHaveLength(2);
    expect(screen.getByText("Experiment e1 leads on correct pass rate, 90.0%")).toBeTruthy();
  });

  /** @scenario Ticking experiments offers a comparison */
  it("does not open the row when its box is ticked", async () => {
    serve([{ id: "e1", passed: 0.9 }]);
    renderWithDesignSystem(<Page />);
    const box = screen.getByRole("checkbox", { name: "Select Experiment e1 to compare" });
    // A person clicks the visible box, which is the label around the input.
    await user().click(box.closest("label") as HTMLElement);
    expect(box).toHaveProperty("checked", true);
    expect(screen.queryByTestId("experiment-details-e1")).toBeNull();
  });

  /** @scenario The comparison can be left and reopened from the keyboard */
  it("goes back to the list with the pick kept and focus on Compare", async () => {
    serve([
      { id: "e1", passed: 0.9 },
      { id: "e2", passed: 0.7 },
    ]);
    const actor = user();
    renderWithDesignSystem(<Page />);
    await compare(actor, ["e1", "e2"]);
    expect(document.activeElement?.textContent).toBe("Compare experiments");
    await actor.keyboard("{Tab}");
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Back to experiments" }),
    );
    await actor.keyboard("{Enter}");
    expect(screen.queryByRole("table", { name: "Experiments side by side" })).toBeNull();
    expect(screen.getByText("2 selected")).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Compare" }));
  });
});
