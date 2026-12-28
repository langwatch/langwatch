/**
 * @vitest-environment jsdom
 *
 * Test it when its list is empty: what would fill it, and the click that does.
 * @see modules/monitor/specs/online-evaluation-editor-how-to-judge.feature
 */
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { FakeMonitorHost, renderWithMonitorHost } from "../../../testing.tsx";
import NewOnlineEvaluationScreen from "../new-online-evaluation.screen.tsx";
import { resetStore, store, wrote } from "./online-evaluation-editor-api.fixture.ts";
import { LISTED } from "./online-evaluation-editor-moved.fixture.ts";

vi.mock("../../../behavior/monitor-api.ts", async () =>
  (await import("./online-evaluation-editor-api.fixture.ts")).monitorApiModule(),
);

const GRANTS = new Set(["evaluations:view", "evaluations:manage", "analytics:view", "cost:view"]);

type Holds = Readonly<{ isOlder: boolean; isFiltered: boolean }>;

/** A project whose listings hold one trace where `holds` says so. */
async function openNew(holds: (listing: Holds) => boolean) {
  store.listedFor = ({ query, window }) => {
    const isOlder = (window as { days?: number } | undefined)?.days === 90;
    const isFiltered = String(query).includes("WHERE");
    return holds({ isOlder, isFiltered }) ? [LISTED] : [];
  };
  renderWithMonitorHost(
    <NewOnlineEvaluationScreen />,
    new FakeMonitorHost({ grants: GRANTS, editorEnabled: true }),
  );
  await screen.findByTestId("test-empty");
}

const lastListing = () => wrote("preview").at(-1);

beforeEach(resetStore);

describe("given a new evaluation whose Test it list is empty", () => {
  /** @scenario "An empty Test it list says what would fill it" */
  it("offers the last 90 days when older traces match", async () => {
    await openNew(({ isOlder }) => isOlder);
    expect(await screen.findByText(/Older traces do\./)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Show the last 90 days" }));
    expect(await screen.findByTestId("test-rows")).toBeInTheDocument();
    expect(String(lastListing()?.query)).toContain("WHERE");
  });

  /** @scenario "An empty Test it list says what would fill it" */
  it("offers every trace when only those outside the live application match", async () => {
    await openNew(({ isFiltered }) => !isFiltered);
    const said = /It reads only traces from your live application\./;
    expect(await screen.findByText(said)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Include all traces" }));
    expect(await screen.findByTestId("test-rows")).toBeInTheDocument();
    await waitFor(() => expect(lastListing()).toMatchObject({ window: { days: 7 } }));
    expect(String(lastListing()?.query)).not.toContain("WHERE");
  });

  /** @scenario "An empty Test it list says what would fill it" */
  it("offers both when only older traces outside the live application match", async () => {
    await openNew(({ isOlder, isFiltered }) => isOlder && !isFiltered);
    const name = "Include all traces of the last 90 days";
    await userEvent.click(await screen.findByRole("button", { name }));
    expect(await screen.findByTestId("test-rows")).toBeInTheDocument();
  });

  /** @scenario "An empty Test it list says what would fill it" */
  it("offers nothing when no listing holds a trace", async () => {
    await openNew(() => false);
    expect(screen.getByTestId("test-empty")).toHaveTextContent(
      "No trace in this window matches the query.",
    );
    expect(screen.queryByTestId("test-widen")).toBeNull();
  });
});
