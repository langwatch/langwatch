/**
 * @vitest-environment jsdom
 * The Automations tab with release_online_evaluations_editor on: one list with subject chips,
 * conditions in plain words, status and filters; off, the list it was.
 */
import { cleanup, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

const triggers = vi.hoisted(() => ({ rows: [] as Record<string, unknown>[] }));

vi.mock("../../../behavior/automation-api.ts", () => {
  const emptyQuery = { data: undefined, isLoading: false, isFetching: false, error: null };
  const node = (): unknown =>
    new Proxy(
      {},
      {
        get(_target, property) {
          if (property === "useQuery") return () => emptyQuery;
          if (property === "useMutation") return () => ({ mutate: () => {}, isPending: false });
          if (property === "invalidate") return () => {};
          return node();
        },
      },
    );
  const api = new Proxy(
    {},
    {
      get(_target, property) {
        if (property === "useUtils") return () => node();
        if (property === "automation") {
          return new Proxy(
            {},
            {
              get(_t, procedure) {
                if (procedure === "getTriggers") {
                  return { useQuery: () => ({ data: triggers.rows, isLoading: false }) };
                }
                return node();
              },
            },
          );
        }
        return node();
      },
    },
  );
  const slackApi = {
    slackIntegration: { list: { useQuery: () => ({ data: undefined, isLoading: false }) } },
  };
  return { api, automationApi: api, slackApi };
});

vi.mock("../../../features/authoring/ui/sections/automation-drawer.tsx", () => ({
  AutomationDrawer: () => <div>the editor</div>,
}));

vi.mock("../../../features/authoring/ui/sections/view-automation-drawer.tsx", () => ({
  ViewAutomationDrawer: () => <div>the panel</div>,
}));

import { fakeAutomationHost, renderWithAutomationHost } from "../../../testing.tsx";
import AutomationsPage from "../automations-screen.tsx";
import { withPeerReads } from "./peer-reads.fixture.tsx";

// The real dataset client, answered by withPeerReads, in place of the setup file's empty list.
vi.unmock("@langwatch/dataset-client");

const BASE = {
  triggerKind: "AUTOMATION",
  filters: {},
  filterQuery: null,
  active: true,
  pausedReason: null,
  alertType: null,
  customGraphId: null,
  traceDebounceMs: 5000,
  checks: [],
  lastRunAt: null,
};

const TRACE_TRIGGER = {
  ...BASE,
  id: "tr_1",
  name: "Costly traces",
  action: "SEND_EMAIL",
  actionParams: { members: ["ada@acme.com"] },
  notificationCadence: "immediate",
  query: "SELECT TraceId FROM traces WHERE TotalCost > 1",
  matchPlan: {
    version: 1,
    subject: "traces",
    shape: "rows",
    conditions: [],
    traceFilter: null,
    evaluationRow: [],
    needsClickHouse: false,
    usesPeriod: false,
  },
  monitorId: null,
};

const FOLLOW_UP = {
  ...BASE,
  id: "tr_2",
  name: "Refund check: alert on fail",
  action: "SEND_SLACK_MESSAGE",
  actionParams: { slackIntegrationId: "slack-1" },
  notificationCadence: "15min_digest",
  query: "SELECT TraceId FROM evaluations WHERE EvaluatorId = 'monitor_1' AND Passed = 0",
  matchPlan: null,
  monitorId: "monitor_1",
};

function openList({ flagOn }: { flagOn: boolean }) {
  const host = fakeAutomationHost({
    permissions: ["triggers:manage"],
    enabledFlags: flagOn ? ["release_online_evaluations_editor"] : [],
  });
  renderWithAutomationHost(
    withPeerReads({
      reads: { monitors: [{ id: "monitor_1", name: "Refund check" }] },
      element: <AutomationsPage section="automations" />,
    }),
    { host },
  );
  return host;
}

function rowOf(name: string): HTMLElement {
  const row = screen.getByText(name).closest("[data-trigger-id]");
  if (!(row instanceof HTMLElement)) throw new Error(`no row for ${name}`);
  return row;
}

afterEach(() => {
  cleanup();
  triggers.rows = [];
});

describe("given release_online_evaluations_editor is on", () => {
  /** @scenario "The list shows name, subject, condition, action, status and last fired" */
  it("shows the subject chip, the condition in words, the action and its status", () => {
    triggers.rows = [FOLLOW_UP];
    openList({ flagOn: true });

    const row = rowOf("Refund check: alert on fail");
    expect(row).toHaveTextContent("Refund check");
    expect(within(row).getByTestId("automation-condition")).toHaveTextContent(
      "every fail, grouped every 15 min",
    );
    expect(row).toHaveTextContent("Active");
    expect(screen.getByRole("columnheader", { name: /Last fired/ })).toBeInTheDocument();
  });

  /** @scenario "A stored condition that can never match is flagged in the list and the view" */
  it("flags a stored condition that can never match beside the condition words", () => {
    triggers.rows = [
      {
        ...TRACE_TRIGGER,
        id: "tr_legacy",
        name: "Flag errored evaluations",
        query: null,
        matchPlan: null,
        filters: { "evaluations.state": { monitor_1: ["Error_Message"] } },
      },
      FOLLOW_UP,
    ];
    openList({ flagOn: true });

    expect(rowOf("Flag errored evaluations")).toHaveTextContent("never matches: Error_Message");
    expect(rowOf("Refund check: alert on fail")).not.toHaveTextContent("never matches");
  });

  /** @scenario "A trigger of a paused evaluation reads as paused with it" */
  it("reads a paused evaluation's follow-up action as paused with it", () => {
    triggers.rows = [{ ...FOLLOW_UP, pausedWithEvaluation: true }];
    openList({ flagOn: true });

    expect(rowOf("Refund check: alert on fail")).toHaveTextContent("Paused with the evaluation");
  });

  /** @scenario "The list says why the privacy settings paused an automation" */
  it.each([true, false])("says why privacy settings paused it, flag on: %s", async (flagOn) => {
    triggers.rows = [{ ...TRACE_TRIGGER, active: false, pausedReason: "query_refused:output" }];
    openList({ flagOn });

    // The flag-on list also writes "Paused" in the status column; only the badge is focusable.
    const badge = within(rowOf("Costly traces"))
      .getAllByText("Paused")
      .find((element) => element.tabIndex === 0);
    await userEvent.hover(badge!);

    expect(
      (
        await screen.findAllByText(
          "Paused: this query reads trace output, which your privacy settings hide from automations. Change the query or the privacy rule, then switch it back on.",
        )
      ).length,
    ).toBeGreaterThan(0);
  });

  /** @scenario "OH06 The owner reads that an automation is held" */
  it.each([true, false])("reads a held automation as held, flag on: %s", (flagOn) => {
    triggers.rows = [{ ...TRACE_TRIGGER, heldForOwner: true }];
    openList({ flagOn });

    expect(rowOf("Costly traces")).toHaveTextContent("Held");
    expect(rowOf("Costly traces")).not.toHaveTextContent("Active");
  });

  /** @scenario "The list filters by subject and by action" */
  it("filters by subject, then by action", async () => {
    triggers.rows = [TRACE_TRIGGER, FOLLOW_UP];
    openList({ flagOn: true });

    await screen.findByRole("option", { name: "Refund check" });
    await userEvent.selectOptions(
      screen.getByRole("combobox", { name: "Subject" }),
      "Refund check",
    );
    expect(screen.queryByText("Costly traces")).not.toBeInTheDocument();
    expect(screen.getByText("Refund check: alert on fail")).toBeInTheDocument();

    await userEvent.selectOptions(
      screen.getByRole("combobox", { name: "Subject" }),
      "Every subject",
    );
    const action = screen.getByRole("combobox", { name: "Action" });
    const email = within(action)
      .getAllByRole("option")
      .find((option) => option.getAttribute("value") === "SEND_EMAIL");
    await userEvent.selectOptions(action, email ?? "SEND_EMAIL");
    expect(screen.getByText("Costly traces")).toBeInTheDocument();
    expect(screen.queryByText("Refund check: alert on fail")).not.toBeInTheDocument();
  });

  it("opens a statement trigger in the statement editor", async () => {
    triggers.rows = [TRACE_TRIGGER];
    const host = openList({ flagOn: true });

    await userEvent.click(screen.getByText("Costly traces"));

    expect(host.recording.drawerOpens.at(-1)).toEqual({
      drawer: "automationStatement",
      params: { automationId: "tr_1" },
    });
  });
});

describe("given release_online_evaluations_editor is off", () => {
  /** @scenario "With the flag off the Automations tab is the list it was" */
  it("shows the Watches column and no subject filter", () => {
    triggers.rows = [TRACE_TRIGGER];
    openList({ flagOn: false });

    expect(screen.getByRole("columnheader", { name: "Watches" })).toBeInTheDocument();
    expect(screen.queryByRole("combobox", { name: "Subject" })).not.toBeInTheDocument();
  });
});
