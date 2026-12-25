/**
 * @vitest-environment jsdom
 * What an unsaved statement matches and the message it would send, over the real client.
 * Spec: modules/automation/specs/trigger-match-preview.feature
 */
import {
  automationApiPreviewMatchedEmailInputSchema,
  renderLiquid,
  type TriggerMatchPlan,
  type TriggerMatchPreview,
} from "@langwatch/automation-contract";
import { createUiQueryClient } from "@langwatch/browser/query-client";
import { answeringUiTransport, type UiProcedureCall } from "@langwatch/browser/testing-transport";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentProps } from "react";
import { afterEach, describe, expect, it } from "vitest";

import { automationApi, type AutomationPreviewTrace } from "../../../behavior/automation-api.ts";
import { DEFAULT_VALUE_RULE } from "../../../model/statement-trigger-draft.ts";
import { fakeAutomationHost, renderWithAutomationHost } from "../../../testing.tsx";
import { StatementMatchPreview } from "../statement-match-preview.tsx";

const NOW = Date.now();
const QUERY = "SELECT TraceId FROM traces WHERE TotalCost > 1";
const EMAIL = { action: "SEND_EMAIL", members: ["ops@acme.com"] } as const;
const SLACK_WEBHOOK = {
  action: "SEND_SLACK_MESSAGE",
  slackIntegrationId: "slack-1",
  slackChannelId: "",
} as const;
const WEBHOOK = { action: "SEND_WEBHOOK", url: "https://hooks.acme.com/in" } as const;

function planOf(shape: "rows" | "value"): TriggerMatchPlan {
  return {
    version: 1,
    subject: "traces",
    shape,
    conditions: [],
    traceFilter: null,
    evaluationRow: [],
    needsClickHouse: false,
    usesPeriod: shape === "value",
  };
}

function traceOf(id: string, more: Partial<AutomationPreviewTrace> = {}): AutomationPreviewTrace {
  return {
    traceId: id,
    name: id.slice(0, 8),
    traceName: `Support ${id}`,
    timestamp: NOW - 5 * 60_000,
    durationMs: 900,
    status: "ok",
    input: `Question ${id}`,
    output: `Answer ${id}`,
    ...more,
  };
}

const HIDDEN = {
  input: null,
  output: null,
  inputRedacted: true,
  outputRedacted: true,
  inputVisibleTo: "Admins",
  outputVisibleTo: "Admins",
};

const matched = (traceIds: string[], hasMore = false): TriggerMatchPreview => ({
  status: "ready",
  window: { from: NOW - 7 * 86_400_000, to: NOW },
  traceIds,
  hasMore,
  hidesText: false,
});

type Answers = {
  matches?: TriggerMatchPreview;
  traces?: AutomationPreviewTrace[];
  permissions?: string[];
};

/** The body the server draws: the automation's own template, or a default that cuts long text. */
async function emailBodyOf(input: unknown): Promise<string> {
  const { draft, matches } = automationApiPreviewMatchedEmailInputSchema.parse(input);
  const { output } = await renderLiquid({
    template: draft.emailBodyTemplate ?? "{{ matches[0].trace.output | truncate: 400 }}",
    context: { matches: (matches ?? []).map((trace) => ({ trace })) },
  });
  return output;
}

/** Mounts the preview over a network answering the two reads and the email render. */
function renderPreview(
  { matches = matched([]), traces = [], permissions = ["traces:view"] }: Answers = {},
  props: Partial<ComponentProps<typeof StatementMatchPreview>> = {},
) {
  const calls: UiProcedureCall[] = [];
  const transport = answeringUiTransport(async (call) => {
    calls.push(call);
    if (call.path === "automation.previewQueryMatches") return matches;
    if (call.path === "traces.list") return { totalHits: traces.length, items: traces };
    if (call.path === "automation.previewMatchedEmail") {
      return {
        subject: "Email subject",
        html: `<p>${await emailBodyOf(call.input)}</p>`,
        usedDefault: true,
        missingVariables: [],
        errors: [],
      };
    }
    throw new Error(`No test answer for ${call.path}`);
  });
  renderWithAutomationHost(
    <automationApi.Provider
      client={transport}
      queryClient={createUiQueryClient({ onMutationError: () => undefined })}
    >
      <StatementMatchPreview
        projectId="proj-1"
        statement={QUERY}
        plan={planOf("rows")}
        isConfirmed
        name="Refunds"
        delivery={EMAIL}
        templates={undefined}
        message={null}
        cadence="immediate"
        rule={DEFAULT_VALUE_RULE}
        {...props}
      />
    </automationApi.Provider>,
    { host: fakeAutomationHost({ permissions }) },
  );
  const inputOf = (path: string) => calls.findLast((call) => call.path === path)?.input;
  return { calls, inputOf };
}

const rows = () => screen.findAllByTestId("matched-trace", {}, { timeout: 5_000 });
const message = () => screen.getByTestId("message-preview");

describe("StatementMatchPreview", () => {
  afterEach(cleanup);

  describe("given a query that matches traces", () => {
    /** @scenario "The editor lists matched traces with their text, time and link" */
    it("lists each trace with its time, texts and a link in a new tab", async () => {
      const { inputOf } = renderPreview({
        matches: matched(["t1", "t2"], true),
        traces: [traceOf("t1"), traceOf("t2", { input: "x".repeat(900) })],
      });

      const [first, second] = await rows();
      expect(first).toHaveTextContent("Input: Question t1");
      expect(first).toHaveTextContent("Output: Answer t1");
      expect(first).toHaveTextContent("5 minutes ago");
      const link = within(first!).getByRole("link", { name: "Open trace Support t1" });
      expect(link).toHaveAttribute("href", "/web-app/traces/t1");
      expect(link).toHaveAttribute("target", "_blank");
      expect(second!.textContent!.length).toBeLessThan(300);
      expect(screen.getByText("2 of the traces that matched in the last 7 days.")).toBeVisible();
      expect(inputOf("traces.list")).toMatchObject({
        query: 'trace:"t1" OR trace:"t2"',
        pageSize: 5,
      });
    });

    it("says how many matches the traces list does not show", async () => {
      renderPreview({ matches: matched(["t1", "t2"]), traces: [traceOf("t1")] });

      await rows();
      expect(
        screen.getByText("1 more matched, but the traces list does not show it to you."),
      ).toBeVisible();
    });
  });

  describe("given a member who may not see captured text", () => {
    /** @scenario "Text the member may not see stays hidden in the preview" */
    it("reads as hidden, and the message says what it carries", async () => {
      const { inputOf } = renderPreview({
        matches: matched(["t1"]),
        traces: [traceOf("t1", HIDDEN)],
      });

      const [row] = await rows();
      expect(row).toHaveTextContent("Input: hidden from you, visible to Admins");
      expect(row).toHaveTextContent("Output: hidden from you, visible to Admins");
      expect(message()).toHaveTextContent(
        "The message that is sent can include the input and output hidden from you here.",
      );
      await waitFor(() =>
        expect(inputOf("automation.previewMatchedEmail")).toMatchObject({
          matches: [{ traceId: "t1", input: "[hidden from you]", output: "[hidden from you]" }],
        }),
      );
    });
  });

  describe("given a project whose content setting hides trace text from messages", () => {
    /** @scenario "The preview hides the text the sent message hides" */
    it("draws the message as sent, for a member who sees the text and one who does not", async () => {
      const matches = { ...matched(["t1"]), hidesText: true };
      const sent = "[Hidden by this project's privacy setting]";
      for (const trace of [traceOf("t1"), traceOf("t1", HIDDEN)]) {
        const { inputOf } = renderPreview({ matches, traces: [trace] });
        await waitFor(() =>
          expect(inputOf("automation.previewMatchedEmail")).toMatchObject({
            matches: [{ traceId: "t1", input: sent, output: sent }],
          }),
        );
        expect(message()).not.toHaveTextContent("hidden from you here");
        cleanup();
      }

      const webhook = { action: "SEND_WEBHOOK", url: "https://hooks.acme.com/in" } as const;
      renderPreview({ matches, traces: [traceOf("t1")] }, { delivery: webhook });
      await waitFor(() => expect(message()).toHaveTextContent("[REDACTED]"));
      expect(message()).not.toHaveTextContent("Question t1");
    });
  });

  describe("given a query that matches nothing", () => {
    /** @scenario "A query matching nothing says so and shows an example message" */
    it("says so and shows the message with example data", async () => {
      renderPreview({}, { delivery: SLACK_WEBHOOK });

      expect(await screen.findByText(/Nothing matched in the last 7 days/)).toBeVisible();
      expect(message()).toHaveTextContent("Example data");
      await waitFor(() => expect(message()).toHaveTextContent("The capital of France is Paris."));
    });
  });

  describe("given a member without the trace permission", () => {
    /** @scenario "A member without the trace permission is told so" */
    it("says what they need and runs no query", async () => {
      const { calls } = renderPreview({ permissions: [] });

      expect(
        await screen.findByText("You need permission to see traces to preview what this matches."),
      ).toBeVisible();
      await waitFor(() => expect(screen.getByTitle("Email preview")).toBeInTheDocument());
      expect(calls.map((call) => call.path)).toEqual(["automation.previewMatchedEmail"]);
    });
  });

  describe("given a query with nothing single to list", () => {
    /** @scenario "A value alert explains that it has no single matches" */
    it("explains a value alert and shows an example alert with its threshold", async () => {
      const { calls } = renderPreview(
        {},
        {
          plan: planOf("value"),
          rule: { ...DEFAULT_VALUE_RULE, threshold: 42 },
          delivery: SLACK_WEBHOOK,
        },
      );

      expect(await screen.findByText(/A value alert watches one number/)).toBeVisible();
      await waitFor(() => expect(message()).toHaveTextContent("42"));
      expect(message()).toHaveTextContent("Example data");
      expect(calls).toEqual([]);
    });

    it.each([
      ["trace_id", /Add TraceId to the columns/],
      ["invalid", /cannot be used in an automation yet/],
    ] as const)("says why for %s", async (reason, words) => {
      renderPreview({ matches: { status: "unavailable", reason } });

      expect(await screen.findByText(words)).toBeVisible();
    });
  });

  describe("when a channel is chosen", () => {
    const twoTraces = {
      matches: matched(["t1", "t2"]),
      traces: [traceOf("t1"), traceOf("t2")],
    };

    /** @scenario "The message preview follows the chosen channel" */
    it("draws the email from the first trace, or from all of them grouped", async () => {
      const first = renderPreview(twoTraces);
      expect(await screen.findByText("Email subject")).toBeVisible();
      expect(first.inputOf("automation.previewMatchedEmail")).toMatchObject({
        trigger: { name: "Refunds" },
        matches: [{ traceId: "t1", input: "Question t1", output: "Answer t1" }],
      });
      cleanup();

      const grouped = renderPreview(twoTraces, { cadence: "15min_digest" });
      await screen.findByText("Email subject");
      expect(grouped.inputOf("automation.previewMatchedEmail")).toMatchObject({
        matches: [{ traceId: "t1" }, { traceId: "t2" }],
      });
    });

    /** @scenario "The message preview uses the newest match" */
    it("keeps the order the traces matched in, whatever their own times are", async () => {
      const { inputOf } = renderPreview({
        matches: matched(["late-result", "newer-trace"]),
        traces: [traceOf("newer-trace"), traceOf("late-result", { timestamp: NOW - 86_400_000 })],
      });

      const [first] = await rows();
      expect(first).toHaveTextContent("Question late-result");
      await waitFor(() =>
        expect(inputOf("automation.previewMatchedEmail")).toMatchObject({
          matches: [{ traceId: "late-result" }],
        }),
      );
    });

    it("never shows the example message as if built from a match", async () => {
      renderPreview(twoTraces, { delivery: SLACK_WEBHOOK });

      await waitFor(() => expect(message()).toHaveTextContent("Question t1"));
      expect(message()).not.toHaveTextContent("The capital of France");
      expect(message()).not.toHaveTextContent("Example data");
    });

    it("draws a Slack bot's blocks as text", async () => {
      renderPreview(twoTraces, { delivery: { ...SLACK_WEBHOOK, slackChannelId: "C1" } });

      await waitFor(() => expect(message()).toHaveTextContent("Question t1"));
      expect(message()).toHaveTextContent("Refunds");
      expect(message()).not.toHaveTextContent("Question t2");
      expect(within(message()).getByRole("link", { name: "View trace" })).toBeInTheDocument();
    });

    it("draws a webhook's method, address and body", async () => {
      renderPreview(twoTraces, {
        delivery: { action: "SEND_WEBHOOK", url: "https://hooks.acme.com/in" },
      });

      await waitFor(() => expect(message()).toHaveTextContent("POST https://hooks.acme.com/in"));
      expect(message()).toHaveTextContent("Question t1");
    });

    /** @scenario "The preview shows the message configured on the automation" */
    it("shows the configured message where the delivery carries it", async () => {
      const configured = { message: "Call the customer back" };
      const email = renderPreview(twoTraces, configured);
      await screen.findByText("Email subject");
      expect(email.inputOf("automation.previewMatchedEmail")).toMatchObject(configured);
      cleanup();

      renderPreview(twoTraces, { ...configured, delivery: SLACK_WEBHOOK });
      await waitFor(() => expect(message()).toHaveTextContent("Msg: Call the customer back"));
      cleanup();

      const bot = { ...SLACK_WEBHOOK, slackChannelId: "C1" };
      renderPreview(twoTraces, { ...configured, delivery: bot });
      await waitFor(() => expect(message()).toHaveTextContent("Question t1"));
      expect(message()).not.toHaveTextContent("Call the customer back");
    });

    /** @scenario "The preview says when it shortens long text" */
    it.each([
      { what: "a webhook's body", output: 5_000, says: true, delivery: WEBHOOK },
      { what: "a webhook's body with short text", output: 50, says: false, delivery: WEBHOOK },
      { what: "the default Slack message", output: 5_000, says: false, delivery: SLACK_WEBHOOK },
      {
        what: "an own Slack template",
        output: 5_000,
        says: true,
        delivery: SLACK_WEBHOOK,
        templates: { slackTemplateType: "string", slackTemplate: "{{ matches[0].trace.output }}" },
      },
      {
        what: "an own Slack template that cuts it",
        output: 5_000,
        says: false,
        delivery: SLACK_WEBHOOK,
        templates: {
          slackTemplateType: "string",
          slackTemplate: "{{ matches[0].trace.output | truncate: 50 }}",
        },
      },
      { what: "the default email", output: 5_000, says: false, delivery: EMAIL },
      {
        what: "an own email template",
        output: 5_000,
        says: true,
        delivery: EMAIL,
        templates: { emailBodyTemplate: "{{ matches[0].trace.output }}" },
      },
      {
        what: "an own email template without trace text",
        output: 5_000,
        says: false,
        delivery: EMAIL,
        templates: { emailBodyTemplate: "Hey yyy, a trace matched." },
      },
    ])("says long text is shortened only where it is: $what", async (preview) => {
      const { output, says, delivery, templates } = preview;
      renderPreview(
        { matches: matched(["t1"]), traces: [traceOf("t1", { output: "y".repeat(output) })] },
        { delivery, templates },
      );

      const drawn = () =>
        screen.queryByTitle("Email preview")?.getAttribute("srcdoc") ?? message().textContent;
      await waitFor(() => expect(drawn()).toContain("yyy"));
      const lines = screen.queryAllByText(/^Long text is shortened here\./);
      expect(lines).toHaveLength(says ? 1 : 0);
    });

    /** @scenario "Adding to a dataset shows no message" */
    it("lists the traces and shows no message for a dataset", async () => {
      renderPreview(twoTraces, { delivery: { action: "ADD_TO_DATASET", datasetId: "ds-1" } });

      expect(await rows()).toHaveLength(2);
      expect(screen.queryByTestId("message-preview")).not.toBeInTheDocument();
    });
  });

  it("asks again when the member retries a failed preview", async () => {
    let asked = 0;
    const transport = answeringUiTransport(async ({ path }) => {
      if (path !== "automation.previewQueryMatches") return { totalHits: 0, items: [] };
      asked += 1;
      if (asked === 1) throw new Error("down");
      return matched([]);
    });
    renderWithAutomationHost(
      <automationApi.Provider
        client={transport}
        queryClient={createUiQueryClient({ onMutationError: () => undefined })}
      >
        <StatementMatchPreview
          projectId="proj-1"
          statement={QUERY}
          plan={planOf("rows")}
          isConfirmed
          name=""
          delivery={{ action: "ADD_TO_DATASET", datasetId: "ds-1" }}
          templates={undefined}
          message={null}
          cadence="immediate"
          rule={DEFAULT_VALUE_RULE}
        />
      </automationApi.Provider>,
      { host: fakeAutomationHost({ permissions: ["traces:view"] }) },
    );

    expect(await screen.findByText(/^Couldn't look for matching traces\./)).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));

    expect(await screen.findByText(/Nothing matched in the last 7 days/)).toBeVisible();
  });
});
