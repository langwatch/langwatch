/**
 * @vitest-environment jsdom
 * The one-statement automation editor: Simple and Query over one statement, the When row of
 * a value statement, the estimate, Save and Send a test.
 */
import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Callbacks = { onSuccess?: (value: unknown) => void; onError?: (error: unknown) => void };

const reads = vi.hoisted(() => ({
  trigger: undefined as Record<string, unknown> | null | undefined,
  nextFiring: undefined as Record<string, unknown> | undefined,
  matchesPerDay: 40,
  previewError: undefined as unknown,
  upsert: vi.fn(),
  testFire: vi.fn(),
}));

function planOf({ subject, shape }: { subject: string; shape: string }) {
  return {
    version: 1,
    subject,
    shape,
    conditions: [],
    traceFilter: null,
    evaluationRow: [],
    needsClickHouse: false,
    usesPeriod: shape === "value",
    value: shape === "value" ? { groupBy: [], counts: false } : null,
  };
}

function describeOf(query: string) {
  if (/\bspans\b/.test(query)) {
    return {
      valid: false,
      issues: [{ code: "unsupported_view", message: "A trigger cannot read spans." }],
    };
  }
  const shape = /AS value/.test(query) ? "value" : "rows";
  const subject = /FROM evaluations/.test(query) ? "evaluations" : "traces";
  return { valid: true, plan: planOf({ subject, shape }), selections: [] };
}

vi.mock("../../../behavior/automation-api.ts", () => {
  const idle = { data: undefined, isFetching: false, isError: false, refetch: vi.fn() };
  const utils = {
    automation: {
      getTriggers: { invalidate: vi.fn() },
      getTriggerById: { invalidate: vi.fn() },
    },
    client: {
      automation: {
        previewMatchedEmail: { mutate: async () => ({ subject: "Email", html: "<p>Email</p>" }) },
      },
    },
  };
  const api = {
    automation: {
      getTriggerById: {
        useQuery: (_input: unknown, options: { enabled: boolean }) =>
          options.enabled ? { ...idle, data: reads.trigger } : idle,
      },
      getNextFiring: { useQuery: () => ({ ...idle, data: reads.nextFiring }) },
      describeQuery: {
        useQuery: (input: { query: string }, options: { enabled: boolean }) =>
          options.enabled ? { ...idle, data: describeOf(input.query) } : idle,
      },
      previewQueryMatches: {
        useQuery: (_input: unknown, options: { enabled: boolean }) =>
          options.enabled ? { ...idle, error: reads.previewError } : idle,
      },
      upsert: { useMutation: () => ({ mutate: reads.upsert, isPending: false }) },
      testFireTemplate: { useMutation: () => ({ mutate: reads.testFire, isPending: false }) },
    },
    traces: { list: { useQuery: () => idle } },
    evaluations: {
      estimateOnlineEvaluationCost: {
        useQuery: (_input: unknown, options: { enabled: boolean }) =>
          options.enabled
            ? { ...idle, data: { valid: true, matched: { perDay: reads.matchesPerDay } } }
            : idle,
      },
    },
    useUtils: () => utils,
  };
  const slackApi = {
    slackIntegration: {
      list: {
        useQuery: () => ({
          data: { connections: [{ id: "slack-1", name: "#ops", kind: "INCOMING_WEBHOOK" }] },
        }),
      },
    },
  };
  return { api, automationApi: api, slackApi };
});

// The real dataset client, answered by withPeerReads, in place of the setup file's empty list.
vi.unmock("@langwatch/dataset-client");

vi.mock("../../../features/authoring/ui/sections/automation-drawer.tsx", () => ({
  AutomationDrawer: () => <span>the old automation editor</span>,
}));

vi.mock("../../../features/authoring/ui/sections/view-automation-drawer.tsx", () => ({
  ViewAutomationDrawer: ({ automationId }: { automationId: string }) => (
    <span>read-only {automationId}</span>
  ),
}));

import { fakeAutomationHost, renderWithAutomationHost } from "../../../testing.tsx";
import {
  AutomationStatementDrawer,
  RegisteredAutomationEditorDrawer,
  RegisteredAutomationStatementDrawer,
} from "../automation-statement-drawer.tsx";
import { withPeerReads } from "./peer-reads.fixture.tsx";

const DATASETS = [{ id: "ds-1", name: "Fails" }];

const VALUE_QUERY =
  "SELECT countIf(Status = 'error') / count() AS value FROM traces WHERE StartedAt >= {dashboard_context_period_start:DateTime64}";

const MONITORS = [{ id: "monitor_1", name: "Bad output check" }];

function renderDrawer({
  automationId,
  permissions = [],
}: { automationId?: string; permissions?: string[] } = {}) {
  const host = fakeAutomationHost({ permissions });
  const onClose = vi.fn();
  renderWithAutomationHost(
    withPeerReads({
      reads: { datasets: DATASETS, monitors: MONITORS },
      element: <AutomationStatementDrawer automationId={automationId} onClose={onClose} />,
    }),
    { host },
  );
  return { host, onClose };
}

async function writeQuery(text: string) {
  await userEvent.click(screen.getByRole("radio", { name: "Query" }));
  const editor = screen.getByRole("textbox", { name: "LangWatchQL query" });
  await userEvent.clear(editor);
  await userEvent.type(editor, text);
}

describe("AutomationStatementDrawer", () => {
  beforeEach(() => {
    reads.trigger = undefined;
    reads.matchesPerDay = 40;
    reads.previewError = undefined;
    reads.upsert.mockReset();
    reads.testFire.mockReset();
  });
  afterEach(cleanup);

  describe("when the member creates a trigger", () => {
    /** @scenario "The editor shows Simple and Query over one statement" */
    it("draws what the Query tab says in Simple once it parses", async () => {
      renderDrawer();
      expect(screen.getByRole("radio", { name: "Query" })).toBeChecked();

      await writeQuery("SELECT TraceId FROM traces WHERE TotalCost > 1");
      await userEvent.click(screen.getByRole("radio", { name: "Simple" }));

      await waitFor(() =>
        expect(screen.getByTestId("statement-words")).toHaveTextContent(
          "Watches traces, and fires on every matching trace, grouped every 15 min.",
        ),
      );
    });

    /** @scenario "A statement the parse refuses shows the issue and cannot be saved" */
    it("shows the parse's issue and refuses Save", async () => {
      renderDrawer();
      await userEvent.type(screen.getByRole("textbox", { name: "Name" }), "Span check");
      await writeQuery("SELECT SpanId FROM spans");

      await waitFor(() =>
        expect(screen.getByText("A trigger cannot read spans.")).toBeInTheDocument(),
      );
      await userEvent.click(screen.getByRole("button", { name: "Save" }));

      expect(screen.getByTestId("statement-save-issue")).toHaveTextContent(
        "Fix the query to save.",
      );
      expect(reads.upsert).not.toHaveBeenCalled();
    });

    /** @scenario "The estimate says about how many traces match a day" */
    it("says about how many traces match a day", async () => {
      renderDrawer();
      await writeQuery("SELECT TraceId FROM traces WHERE TotalCost > 1");

      await waitFor(() =>
        expect(screen.getByTestId("statement-estimate")).toHaveTextContent(
          "Matches about 40 a day.",
        ),
      );
      expect(screen.queryByTestId("statement-value-advice")).not.toBeInTheDocument();
    });

    /** @scenario "Above about 100 matches a day the editor proposes a value alert" */
    it("proposes a value alert when rows match about 3,000 a day", async () => {
      reads.matchesPerDay = 3000;
      renderDrawer();
      await writeQuery("SELECT TraceId FROM traces WHERE TotalCost > 1");

      await waitFor(() =>
        expect(screen.getByTestId("statement-estimate")).toHaveTextContent(
          "Matches about 3,000 a day.",
        ),
      );
      expect(screen.getByTestId("statement-value-advice")).toHaveTextContent(
        "To alert on a rate instead, use a query such as:",
      );
      expect(screen.getByTestId("statement-value-advice")).toHaveTextContent(
        "SELECT countIf(ContainsErrorStatus) / count() AS value FROM traces " +
          "WHERE OccurredAt >= {dashboard_context_period_start:DateTime64(3)}",
      );
    });

    /** @scenario "A saved automation with many matches is told to alert from a separate one" */
    it("suggests a separate automation while a saved one is edited", async () => {
      reads.matchesPerDay = 3000;
      reads.trigger = {
        id: "trigger-3",
        name: "Big spenders",
        action: "SEND_EMAIL",
        query: "SELECT TraceId FROM traces WHERE TotalCost > 1",
        monitorId: null,
        actionParams: { members: ["ops@acme.com"] },
        notificationCadence: "immediate",
      };
      renderDrawer({ automationId: "trigger-3" });

      await waitFor(() =>
        expect(screen.getByTestId("statement-value-advice")).toHaveTextContent(
          "To alert on a rate, create a separate automation with a query such as:",
        ),
      );
    });
  });

  describe("given the match preview fails", () => {
    /** @scenario "A failed preview says why and offers a retry" */
    it("says why and still saves the automation", async () => {
      reads.previewError = { data: { code: "query_timeout" } };
      renderDrawer({ permissions: ["traces:view"] });
      await userEvent.type(screen.getByRole("textbox", { name: "Name" }), "Big spenders");
      await writeQuery("SELECT TraceId FROM traces WHERE TotalCost > 1");
      await userEvent.type(screen.getByRole("textbox", { name: "Email addresses" }), "a@acme.com");

      await waitFor(() =>
        expect(screen.getByRole("alert")).toHaveTextContent("Couldn't look for matching traces."),
      );
      expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
      await userEvent.click(screen.getByRole("button", { name: "Save" }));

      expect(reads.upsert).toHaveBeenCalledOnce();
    });
  });

  describe("given a saved value alert", () => {
    beforeEach(() => {
      reads.trigger = {
        id: "trigger-9",
        name: "Error rate",
        action: "SEND_EMAIL",
        query: VALUE_QUERY,
        monitorId: null,
        actionParams: {
          members: ["ops@acme.com"],
          operator: "gt",
          threshold: 0.2,
          timePeriod: 60,
        },
        notificationCadence: "immediate",
      };
    });

    /** @scenario "A value statement adds a When row" */
    it("offers the threshold, window, minimum results and cooldown", async () => {
      renderDrawer({ automationId: "trigger-9" });

      await waitFor(() => expect(screen.getByTestId("value-rule")).toBeInTheDocument());
      expect(screen.getByRole("textbox", { name: "Threshold" })).toHaveValue("0.2");
      expect(screen.getByRole("combobox", { name: "over" })).toHaveValue("60");
      expect(screen.getByRole("textbox", { name: "Minimum results" })).toHaveValue("20");
      expect(screen.getByRole("textbox", { name: "Cooldown minutes" })).toHaveValue("60");
    });

    /** @scenario "Saving writes the statement and the value rule" */
    it("saves the query with its value rule", async () => {
      renderDrawer({ automationId: "trigger-9" });
      await waitFor(() => expect(screen.getByTestId("value-rule")).toBeInTheDocument());

      await userEvent.click(screen.getByRole("button", { name: "Save" }));

      expect(reads.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          triggerId: "trigger-9",
          query: VALUE_QUERY,
          action: "SEND_EMAIL",
          valueAlert: {
            operator: "gt",
            threshold: 0.2,
            timePeriod: 60,
            minResults: 20,
            cooldownMinutes: 60,
          },
        }),
        expect.anything(),
      );
    });

    /** @scenario "A refused save keeps the editor open with the server's reason" */
    it("stays open and hands the server's refusal to the host", async () => {
      const refusal = { data: { code: "value_alert_project_limit" } };
      reads.upsert.mockImplementation((_input: unknown, callbacks: Callbacks) =>
        callbacks.onError?.(refusal),
      );
      const { host, onClose } = renderDrawer({ automationId: "trigger-9" });
      await waitFor(() => expect(screen.getByTestId("value-rule")).toBeInTheDocument());

      await userEvent.click(screen.getByRole("button", { name: "Save" }));

      expect(onClose).not.toHaveBeenCalled();
      expect(host.recording.failures).toEqual([
        { error: refusal, fallbackTitle: "Couldn't save automation" },
      ]);
    });

    /** @scenario "The value rule fields show what will be saved" */
    it("shows the minimum the rule saves once the field is left", async () => {
      renderDrawer({ automationId: "trigger-9" });
      await waitFor(() => expect(screen.getByTestId("value-rule")).toBeInTheDocument());
      const minimum = screen.getByRole("textbox", { name: "Minimum results" });
      await userEvent.clear(minimum);
      await userEvent.type(minimum, "-5");
      await userEvent.tab();

      expect(minimum).toHaveValue("0");
      await userEvent.click(screen.getByRole("button", { name: "Save" }));
      expect(reads.upsert).toHaveBeenCalledWith(
        expect.objectContaining({ valueAlert: expect.objectContaining({ minResults: 0 }) }),
        expect.anything(),
      );
    });

    /** @scenario "Editing an automation keeps its message templates" */
    it("saves the stored templates back with a renamed automation", async () => {
      const templates = {
        slackTemplateType: null,
        slackTemplate: null,
        emailSubjectTemplate: "Error rate at {{value}}",
        emailBodyTemplate: null,
      };
      reads.trigger = { ...reads.trigger, templates };
      renderDrawer({ automationId: "trigger-9" });
      await waitFor(() => expect(screen.getByTestId("value-rule")).toBeInTheDocument());
      await userEvent.type(screen.getByRole("textbox", { name: "Name" }), " (renamed)");
      await userEvent.click(screen.getByRole("button", { name: "Save" }));

      expect(reads.upsert).toHaveBeenCalledWith(
        expect.objectContaining({ name: "Error rate (renamed)", templates }),
        expect.anything(),
      );
    });

    /** @scenario "Editing an automation keeps its severity" */
    it("saves the stored severity back with a renamed automation", async () => {
      reads.trigger = { ...reads.trigger, alertType: "CRITICAL" };
      renderDrawer({ automationId: "trigger-9" });
      await waitFor(() => expect(screen.getByTestId("value-rule")).toBeInTheDocument());
      await userEvent.type(screen.getByRole("textbox", { name: "Name" }), " (renamed)");
      await userEvent.click(screen.getByRole("button", { name: "Save" }));

      expect(reads.upsert).toHaveBeenCalledWith(
        expect.objectContaining({ name: "Error rate (renamed)", alertType: "CRITICAL" }),
        expect.anything(),
      );
    });

    /** @scenario "Send a test sends the trigger's message to its destination" */
    it("sends a test email for that trigger", async () => {
      renderDrawer({ automationId: "trigger-9" });
      await waitFor(() => expect(screen.getByTestId("value-rule")).toBeInTheDocument());

      await userEvent.click(screen.getByRole("button", { name: "Send a test" }));

      expect(reads.testFire).toHaveBeenCalledWith(
        expect.objectContaining({ channel: "email", automationId: "trigger-9" }),
        expect.anything(),
      );
    });
  });

  describe("given a follow-up action of an evaluation", () => {
    /** @scenario "A follow-up action opened in the editor names its evaluation in Simple" */
    it("names the evaluation and reads every fail", async () => {
      reads.trigger = {
        id: "trigger-hook",
        name: "Bad output check: alert on fail",
        action: "SEND_WEBHOOK",
        query: "SELECT TraceId FROM evaluations WHERE EvaluatorId = 'monitor_1' AND Passed = 0",
        monitorId: "monitor_1",
        actionParams: { url: "https://hooks.example.com/fail" },
        notificationCadence: "immediate",
      };
      renderDrawer({ automationId: "trigger-hook" });

      await waitFor(() =>
        expect(screen.getByTestId("statement-words")).toHaveTextContent(
          "Watches the results of Bad output check, and fires on every fail.",
        ),
      );
    });
  });

  describe("given a statement the editor has no control for", () => {
    /** @scenario "A label automation opens read-only, not as an email" */
    it("opens a label automation read-only", async () => {
      reads.trigger = {
        id: "trigger-label",
        name: "Label fails",
        action: "ADD_LABEL",
        query: "SELECT TraceId FROM evaluations WHERE EvaluatorId = 'monitor_1' AND Passed = 0",
        monitorId: "monitor_1",
        actionParams: { label: "needs-review", removeOnPass: true },
        notificationCadence: "immediate",
      };
      renderDrawer({ automationId: "trigger-label" });

      expect(await screen.findByText("read-only trigger-label")).toBeInTheDocument();
      expect(screen.queryByRole("radio", { name: "Simple" })).not.toBeInTheDocument();
    });
  });

  describe("when a rows statement with a dataset becomes a value statement", () => {
    /** @scenario "Turning the statement into a value statement drops a picked dataset" */
    it("reads Send a message and saves no dataset", async () => {
      renderDrawer();
      await writeQuery("SELECT TraceId FROM traces WHERE TotalCost > 1");
      await userEvent.selectOptions(screen.getByRole("combobox", { name: "Action" }), "dataset");
      await screen.findByRole("option", { name: "Fails" });
      await userEvent.selectOptions(screen.getByRole("combobox", { name: "Add to" }), "ds-1");
      await writeQuery("SELECT count() AS value FROM traces");
      await userEvent.click(screen.getByRole("radio", { name: "Simple" }));

      await waitFor(() => expect(screen.getByTestId("value-rule")).toBeInTheDocument());
      expect(screen.getByRole("combobox", { name: "Action" })).toHaveValue("message");
      await userEvent.type(screen.getByRole("textbox", { name: "Name" }), "Error rate");
      await userEvent.type(screen.getByRole("textbox", { name: "Email addresses" }), "a@acme.com");
      await userEvent.click(screen.getByRole("button", { name: "Save" }));
      expect(reads.upsert).toHaveBeenCalledWith(
        expect.objectContaining({ action: "SEND_EMAIL", valueAlert: expect.anything() }),
        expect.anything(),
      );
    });
  });
});

describe("RegisteredAutomationStatementDrawer", () => {
  afterEach(cleanup);

  /** @scenario "With the flag off a link to the statement editor opens the old editor" */
  it("opens the old automation editor while the flag is off", () => {
    const drawer = <RegisteredAutomationStatementDrawer onClose={vi.fn()} />;
    renderWithAutomationHost(withPeerReads({ reads: {}, element: drawer }), {
      host: fakeAutomationHost({ enabledFlags: [] }),
    });

    expect(screen.getByText("the old automation editor")).toBeInTheDocument();
    expect(screen.queryByRole("radio", { name: "Simple" })).not.toBeInTheDocument();
  });

  it("opens the statement editor while the flag is on", () => {
    const drawer = <RegisteredAutomationStatementDrawer onClose={vi.fn()} />;
    renderWithAutomationHost(withPeerReads({ reads: {}, element: drawer }), {
      host: fakeAutomationHost({ enabledFlags: ["release_online_evaluations_editor"] }),
    });

    expect(screen.getByRole("radio", { name: "Simple" })).toBeInTheDocument();
  });

  describe("when a link opens the editor of an automation", () => {
    const QUERY_TRIGGER = {
      id: "tr_1",
      name: "Refund promises",
      active: true,
      action: "SEND_EMAIL",
      actionParams: { members: ["ada@acme.com"] },
      notificationCadence: "immediate",
      monitorId: null,
      query: "SELECT TraceId FROM traces WHERE TotalCost > 1",
    };
    const openLink = (enabledFlags: string[]) =>
      renderWithAutomationHost(
        withPeerReads({
          reads: {},
          element: <RegisteredAutomationEditorDrawer automationId="tr_1" onClose={vi.fn()} />,
        }),
        { host: fakeAutomationHost({ enabledFlags }) },
      );

    /** @scenario "A link to an automation written as a query opens its query" */
    it("opens the statement editor for a query, and the old editor for the rest", () => {
      reads.trigger = QUERY_TRIGGER;
      openLink(["release_online_evaluations_editor"]);
      expect(screen.getByRole("textbox", { name: "Name" })).toHaveValue("Refund promises");
      expect(screen.getByRole("radio", { name: "Query" })).toBeInTheDocument();
      cleanup();

      openLink([]);
      expect(screen.getByText("the old automation editor")).toBeInTheDocument();
      cleanup();

      reads.trigger = { ...QUERY_TRIGGER, query: null };
      openLink(["release_online_evaluations_editor"]);
      expect(screen.getByText("the old automation editor")).toBeInTheDocument();
    });

    /** @scenario "A link waits to know which editor it opens" */
    it("shows a loading drawer, not the old editor, until the flag and the automation are read", () => {
      reads.trigger = undefined;
      const host = fakeAutomationHost({ enabledFlags: ["release_online_evaluations_editor"] });
      const isEnabled = vi.spyOn(host, "isQueryEditorEnabled").mockReturnValue(undefined);
      const drawer = () =>
        withPeerReads({
          reads: {},
          element: <RegisteredAutomationEditorDrawer automationId="tr_1" onClose={vi.fn()} />,
        });
      const expectLoading = () => {
        expect(screen.getByRole("dialog", { name: "Edit automation" })).toBeInTheDocument();
        expect(screen.queryByText("the old automation editor")).not.toBeInTheDocument();
        expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
      };

      renderWithAutomationHost(drawer(), { host });
      expectLoading();
      cleanup();

      isEnabled.mockReturnValue(true);
      renderWithAutomationHost(drawer(), { host });
      expectLoading();
    });

    /** @scenario "A link to a deleted automation says it is gone" */
    it("says the automation no longer exists once its read answers nothing", () => {
      reads.trigger = null;
      openLink(["release_online_evaluations_editor"]);

      expect(screen.getByText("This automation no longer exists.")).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /try again|retry/i })).not.toBeInTheDocument();
      expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
      expect(screen.queryByText("the old automation editor")).not.toBeInTheDocument();
    });

    /** @scenario "The statement editor says from when a paused automation stopped" */
    it("says when a paused automation stopped and how to switch it back on", () => {
      reads.trigger = { ...QUERY_TRIGGER, active: false, pausedReason: "query_refused:output" };
      reads.nextFiring = {
        kind: "paused",
        subject: "automation",
        pausedReason: "query_refused:output",
        pausedAt: "2026-12-24T09:00:00.000Z",
      };
      openLink(["release_online_evaluations_editor"]);

      expect(screen.getByText("Nothing: it stopped on")).toBeInTheDocument();
      expect(
        screen.getByText(/this query reads trace output.*switch it back on/),
      ).toHaveTextContent("Traces from then on were not acted on.");
    });
  });
});
