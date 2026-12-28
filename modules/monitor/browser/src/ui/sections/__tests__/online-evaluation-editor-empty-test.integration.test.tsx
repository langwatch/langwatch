/**
 * @vitest-environment jsdom
 *
 * Test it when its list is empty: what would fill it, and the click that does.
 * @see modules/monitor/specs/online-evaluation-editor-how-to-judge.feature
 */
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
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

type Holds = Readonly<{
  query: string;
  isOlder: boolean;
  isFiltered: boolean;
  /** Two picked dates. */
  isPicked: boolean;
}>;

/** A project whose listings hold one trace where `holds` says so. */
async function openNew(holds: (listing: Holds) => boolean, { level }: { level?: string } = {}) {
  store.listedFor = ({ query, window }) => {
    const isOlder = (window as { days?: number } | undefined)?.days === 90;
    const isPicked = "from" in ((window as object | undefined) ?? {});
    const isFiltered = String(query).includes("WHERE");
    return holds({ query: String(query), isOlder, isFiltered, isPicked }) ? [LISTED] : [];
  };
  renderWithMonitorHost(
    <NewOnlineEvaluationScreen />,
    new FakeMonitorHost({ grants: GRANTS, editorEnabled: true }),
  );
  if (level) {
    await userEvent.click(screen.getByText("Variables", { selector: "span" }));
    await userEvent.click(within(screen.getByTestId("level-picker")).getByText(level));
  }
  await screen.findByTestId("test-empty");
}

/** Picks five days of August 2025, before the last 90 days. */
async function pickOldDates() {
  await userEvent.click(screen.getByTestId("test-range"));
  const start = await screen.findByLabelText("Start date");
  fireEvent.change(start, { target: { value: "2025-08-01T00:00" } });
  fireEvent.change(screen.getByLabelText("End date"), { target: { value: "2025-08-05T00:00" } });
  await waitFor(() =>
    expect(wrote("preview").some(({ window }) => "from" in ((window as object) ?? {}))).toBe(true),
  );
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
    await userEvent.click(
      screen.getByRole("button", { name: "Remove the live application filter" }),
    );
    expect(await screen.findByTestId("test-rows")).toBeInTheDocument();
    await waitFor(() => expect(lastListing()).toMatchObject({ window: { days: 7 } }));
    expect(String(lastListing()?.query)).not.toContain("WHERE");
  });

  /** @scenario "An empty Test it list says what would fill it" */
  it("offers both when only older traces outside the live application match", async () => {
    await openNew(({ isOlder, isFiltered }) => isOlder && !isFiltered);
    const name = "Remove that filter and show the last 90 days";
    await userEvent.click(await screen.findByRole("button", { name }));
    expect(await screen.findByTestId("test-rows")).toBeInTheDocument();
  });

  /** @scenario "An empty Test it list says what would fill it" */
  it("offers older conversations though the range's traces carry no conversation id", async () => {
    await openNew(({ query, isOlder }) => isOlder || !query.includes("FROM conversations"), {
      level: "Conversation",
    });
    expect(await screen.findByText(/Older conversations do\./)).toBeInTheDocument();
    expect(screen.queryByText(/Your traces have no conversation id/)).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Show the last 90 days" }));
    expect(await screen.findByTestId("test-rows")).toBeInTheDocument();
  });

  /** @scenario "An empty Test it list says what would fill it" */
  it("offers the last 90 days for picked dates the project no longer keeps", async () => {
    store.cutToDays = 30;
    await openNew(({ isOlder }) => isOlder);
    expect(screen.queryByTestId("test-widen")).toBeNull();
    await pickOldDates();
    expect(await screen.findByText(/Other traces of the last 90 days do\./)).toBeInTheDocument();
  });

  /** @scenario "An empty Test it list says what would fill it" */
  it("reads the picked dates before it says that traces have no conversation id", async () => {
    await openNew(
      ({ query, isFiltered, isPicked }) =>
        !query.includes("FROM conversations") || (isPicked && !isFiltered),
      { level: "Conversation" },
    );
    expect(await screen.findByText(/Your traces have no conversation id/)).toBeInTheDocument();
    await pickOldDates();
    const name = "Remove the live application filter";
    expect(await screen.findByRole("button", { name })).toBeInTheDocument();
    expect(screen.queryByText(/Your traces have no conversation id/)).toBeNull();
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
