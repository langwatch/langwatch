import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it } from "vitest";

import { LAST_SEVEN_DAYS } from "../../../model/online-evaluation-test-range.ts";
import { FakeMonitorHost, renderWithMonitorHost } from "../../../testing.tsx";
import { TestItPanel, type TestReadsView } from "../test-it-panel.tsx";

const TRACE_ID = "d4e5f60718293a4b5c6d7e8f7f3a91c2";
const TRANSCRIPT = "# Conversation `qa-run4`\n\n- **Turns:** 3\n\n## Turn 1\n**User:** hi";
const OTHER_TRACE_ID = "0a1b2c3d4e5f60718293a4b5c6d7e8f9";
const READS: TestReadsView = {
  controls: {
    range: LAST_SEVEN_DAYS,
    onRangeChange: () => undefined,
    count: 5,
    onCountChange: () => undefined,
    noun: "traces",
  },
  planLine: "",
};
const WINDOW = { from: "2026-12-11T00:00:00.000Z", to: "2026-12-18T00:00:00.000Z" };

describe("TestItPanel with an empty list", () => {
  /** @scenario "Test it says how many matches its conditions were checked on when it lists too few" */
  it.each([
    ["0 of the first 200 match", "0 of the first 200 match."],
    [undefined, "No trace in this window matches the query."],
  ])("given the checked count %s, says so", (checkedWords, said) => {
    renderWithMonitorHost(
      <TestItPanel
        run={{ status: "idle" }}
        rows={{}}
        preview={{ status: "ready", traces: [] }}
        reads={{ ...READS, checkedWords }}
        blockedReason={undefined}
        reading={{ failOn: [], isCategory: false }}
        canViewCost
        onRun={() => undefined}
        onRunOne={() => undefined}
      />,
      new FakeMonitorHost(),
    );
    expect(screen.getByTestId("test-empty")).toHaveTextContent(said);
  });
});

describe("TestItPanel after a whole run at conversation level", () => {
  /** @scenario "A judged Test it row keeps its conversation after a whole run" */
  /** @scenario "An opened Test it row opens its trace or its conversation" */
  it("reads and opens the conversation the run answered, not the preview's", async () => {
    const host = new FakeMonitorHost();
    const variables = { conversation: TRANSCRIPT };
    renderWithMonitorHost(
      <TestItPanel
        run={{
          status: "done",
          result: {
            window: WINDOW,
            hasMore: false,
            totalCostUsd: 0.0002,
            hasLateCosts: false,
            traces: [
              {
                traceId: TRACE_ID,
                conversationId: "qa-run4",
                variables,
                status: "processed",
                passed: true,
                score: null,
                label: null,
                details: null,
                costUsd: 0.0002,
              },
            ],
          },
        }}
        rows={{}}
        preview={{
          status: "ready",
          traces: [{ traceId: OTHER_TRACE_ID, conversationId: "qa-run5", variables }],
        }}
        reads={READS}
        blockedReason={undefined}
        reading={{ failOn: [], isCategory: false }}
        canViewCost
        onRun={() => undefined}
        onRunOne={() => undefined}
      />,
      host,
    );
    const row = screen.getByTestId(`test-trace-${TRACE_ID}`);
    expect(row).toHaveTextContent("3 turns");
    await userEvent.click(screen.getByTestId(`test-row-${TRACE_ID}`));
    const link = screen.getByTestId(`test-open-${TRACE_ID}`);
    expect(link).toHaveTextContent("Open conversation qa-run4");
    await userEvent.click(link);
    expect(host.overlays).toEqual([
      {
        drawer: "traceV2Details",
        params: expect.objectContaining({ traceId: TRACE_ID, mode: "conversation" }),
      },
    ]);
    expect(row).not.toHaveTextContent("**Turns:**");
  });
});

describe("TestItPanel when a budget of the project is spent", () => {
  /** @scenario "Test it names the budget that stopped it" */
  it("names the budget and says when it resets", () => {
    const code = "online_evaluation_test_budget_spent";
    const meta = { budget: "Company AI", resumesAt: "2027-01-01T00:00:00Z" };
    const error = Object.assign(new Error(code), {
      data: { error: { code, httpStatus: 402, meta } },
    });
    renderWithMonitorHost(
      <TestItPanel
        run={{ status: "failed", error }}
        rows={{}}
        preview={{ status: "ready", traces: [] }}
        reads={READS}
        blockedReason={undefined}
        reading={{ failOn: [], isCategory: false }}
        canViewCost
        onRun={() => undefined}
        onRunOne={() => undefined}
      />,
    );
    const failed = screen.getByTestId("test-failed");
    expect(failed).toHaveTextContent('The budget "Company AI" is spent. It resets on');
  });
});

describe("TestItPanel at trace level", () => {
  /** @scenario "An opened Test it row opens its trace or its conversation" */
  it("opens the trace a judged row answered", async () => {
    const host = new FakeMonitorHost();
    const trace = {
      traceId: TRACE_ID,
      variables: { input: "hi" },
      status: "processed" as const,
      passed: true,
      score: null,
      label: null,
      details: null,
      costUsd: null,
    };
    renderWithMonitorHost(
      <TestItPanel
        run={{ status: "idle" }}
        rows={{ [TRACE_ID]: { status: "done", trace, hasLateCosts: false } }}
        preview={{ status: "ready", traces: [{ traceId: TRACE_ID, variables: { input: "hi" } }] }}
        reads={READS}
        blockedReason={undefined}
        reading={{ failOn: [], isCategory: false }}
        canViewCost
        onRun={() => undefined}
        onRunOne={() => undefined}
      />,
      host,
    );
    await userEvent.click(screen.getByTestId(`test-row-${TRACE_ID}`));
    await userEvent.click(screen.getByTestId(`test-open-${TRACE_ID}`));
    expect(host.overlays).toEqual([
      { drawer: "traceV2Details", params: expect.objectContaining({ traceId: TRACE_ID }) },
    ]);
    expect((host.overlays[0] as { params: object }).params).not.toHaveProperty("mode");
  });
});

describe("TestItPanel after a trace is judged again", () => {
  /** @scenario "A disagreement does not carry over to a new verdict" */
  it("does not mark the new verdict as disagreed, and starts its note empty", async () => {
    const judged = (passed: boolean) => ({
      traceId: TRACE_ID,
      variables: { input: "hi" },
      status: "processed" as const,
      passed,
      score: null,
      label: null,
      details: null,
      costUsd: null,
    });
    const failed = judged(false);
    const passed = judged(true);
    function JudgedTwice() {
      const [trace, setTrace] = useState(failed);
      return (
        <>
          <button type="button" onClick={() => setTrace(passed)}>
            Judge again
          </button>
          <TestItPanel
            run={{ status: "idle" }}
            rows={{ [TRACE_ID]: { status: "done", trace, hasLateCosts: false } }}
            preview={{
              status: "ready",
              traces: [{ traceId: TRACE_ID, variables: { input: "hi" } }],
            }}
            reads={READS}
            blockedReason={undefined}
            reading={{ failOn: [], isCategory: false }}
            canViewCost
            judgedOn={{ heading: "The judge's prompt:", text: "Polite?", change: "the prompt" }}
            onRun={() => undefined}
            onRunOne={() => undefined}
          />
        </>
      );
    }
    renderWithMonitorHost(<JudgedTwice />);
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const disagree = () => screen.getByTestId(`test-disagree-${TRACE_ID}`);
    await user.click(disagree());
    expect(disagree()).toHaveAttribute("aria-pressed", "true");
    const note = () => screen.findByRole("textbox", { name: "What the judge should have said" });
    await user.type(await note(), "It was polite.");
    expect(await note()).toHaveValue("It was polite.");

    await user.click(screen.getByText("Judge again"));
    expect(screen.getByTestId("test-verdict")).toHaveTextContent("pass");
    expect(disagree()).toHaveAttribute("aria-pressed", "false");

    await user.click(disagree());
    expect(await note()).toHaveValue("");
  });
});
