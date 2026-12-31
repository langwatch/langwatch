/**
 * @vitest-environment jsdom
 *
 * The editor's tour: a member's first new evaluation, walked, left, and kept from Langy.
 * @see modules/monitor/specs/online-evaluation-editor-tour.feature
 */
import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { FakeMonitorHost, renderWithMonitorHost } from "../../../testing.tsx";
import EditOnlineEvaluationScreen from "../edit-online-evaluation.screen.tsx";
import NewOnlineEvaluationScreen from "../new-online-evaluation.screen.tsx";
import { resetStore, store, wrote } from "./online-evaluation-editor-api.fixture.ts";
import { JUDGE, saved } from "./online-evaluation-editor-moved.fixture.ts";

type Handler = Readonly<{ run: (payload: unknown) => unknown }>;
const page = vi.hoisted(() => ({ handlers: {} as Record<string, unknown> }));

vi.mock("@langwatch/langy-client", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useRegisterLangyActions: (handlers: Record<string, unknown>) => {
    page.handlers = handlers;
  },
}));
vi.mock("@langwatch/gateway-client", () => ({
  gatewayClient: { gatewayGuardrails: { list: { useQuery: () => ({ data: [] }) } } },
}));
vi.mock("../../../behavior/monitor-api.ts", async () =>
  (await import("./online-evaluation-editor-api.fixture.ts")).monitorApiModule(),
);

const grants = new Set(["evaluations:view", "evaluations:manage", "analytics:view", "cost:view"]);
const user = () => userEvent.setup({ pointerEventsCheck: 0 });
const press = (name: string) => user().click(screen.getByRole("button", { name }));
const REMEMBERED = [{ tour: "online_evaluation_editor" }];

function openNew(query: Record<string, string> = {}) {
  return renderWithMonitorHost(
    <NewOnlineEvaluationScreen />,
    new FakeMonitorHost({ grants, editorEnabled: true, query }),
  );
}

beforeEach(() => {
  resetStore();
  store.closedTours = [];
  Element.prototype.scrollIntoView = vi.fn();
});

describe("the online evaluation editor's tour", () => {
  /** @scenario "The tour walks a new evaluation's four parts once" */
  it("lights each part in turn and is remembered once done", async () => {
    openNew();
    const tour = await screen.findByTestId("spotlight-tour");
    for (const words of ["Pick what to evaluate", "how to judge it", "how often it runs"]) {
      expect(tour).toHaveTextContent(words);
      await press("Next");
    }
    expect(tour).toHaveTextContent("Try it here");
    expect(tour).toHaveTextContent("4 of 4");
    expect(wrote("user.dismissTour")).toEqual([]);
    await press("Done");
    expect(screen.queryByTestId("spotlight-tour")).toBeNull();
    expect(wrote("user.dismissTour")).toEqual(REMEMBERED);
  });

  /** @scenario "The tour is left at any step and stays away" */
  it("ends on Skip, and does not open for a member who ended it", async () => {
    const first = openNew();
    await screen.findByTestId("spotlight-tour");
    await press("Skip");
    expect(screen.queryByTestId("spotlight-tour")).toBeNull();
    expect(wrote("user.dismissTour")).toEqual(REMEMBERED);
    first.unmount();

    store.closedTours = ["online_evaluation_editor"];
    openNew();
    expect(await screen.findByTestId("test-it")).toBeInTheDocument();
    expect(screen.queryByTestId("spotlight-tour")).toBeNull();
  });

  /** @scenario "The tour stays away from saved evaluations and from Langy" */
  it("does not open on a saved evaluation or on what Langy proposed", async () => {
    store.saved = saved({ ...JUDGE, mappings: null });
    const edit = renderWithMonitorHost(
      <EditOnlineEvaluationScreen />,
      new FakeMonitorHost({ params: { monitorId: "monitor_1" }, grants, editorEnabled: true }),
    );
    expect(await screen.findByTestId("test-it")).toBeInTheDocument();
    expect(screen.queryByTestId("spotlight-tour")).toBeNull();
    edit.unmount();

    openNew({ proposal: "proposal_1" });
    expect(await screen.findByTestId("test-it")).toBeInTheDocument();
    expect(screen.queryByTestId("spotlight-tour")).toBeNull();
  });

  /** @scenario "The tour stays away from saved evaluations and from Langy" */
  it("leaves the page once Langy reads the draft, and is not remembered as closed", async () => {
    openNew();
    await screen.findByTestId("spotlight-tour");
    await act(async () => {
      void (page.handlers["monitor.getState"] as Handler).run({});
    });
    await waitFor(() => expect(screen.queryByTestId("spotlight-tour")).toBeNull());
    expect(wrote("user.dismissTour")).toEqual([]);
  });
});
