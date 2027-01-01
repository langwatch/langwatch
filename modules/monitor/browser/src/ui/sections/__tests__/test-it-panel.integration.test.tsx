import { DEFAULT_JUDGE } from "@langwatch/monitor-contract/draft";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it } from "vitest";

import { verdictReadingOf } from "../../../model/judge-verdict.ts";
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

describe("TestItPanel on verdicts that carry no cost", () => {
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
  const whole = (totalCostUsd: number | null) => ({
    status: "done" as const,
    result: { window: WINDOW, hasMore: false, totalCostUsd, hasLateCosts: false, traces: [trace] },
  });
  const oneRow = { [TRACE_ID]: { status: "done" as const, trace, hasLateCosts: false } };
  const idle = { status: "idle" as const };

  /** @scenario "Test it says a cost is not known when the judge's provider bills it" */
  it.each([
    { name: "a judge's whole run", asksJudge: true, run: whole(null), rows: {}, says: "not known" },
    { name: "a judge's one trace", asksJudge: true, run: idle, rows: oneRow, says: "not known" },
    { name: "a check's whole run", asksJudge: false, run: whole(0), rows: {}, says: "$0.00" },
    { name: "a check's one trace", asksJudge: false, run: idle, rows: oneRow, says: "$0.00" },
  ])("reads $says for $name", ({ asksJudge, run, rows, says }) => {
    renderWithMonitorHost(
      <TestItPanel
        run={run}
        rows={rows}
        preview={{ status: "ready", traces: [{ traceId: TRACE_ID, variables: { input: "hi" } }] }}
        reads={READS}
        blockedReason={undefined}
        reading={{ failOn: [], isCategory: false, asksJudge }}
        canViewCost
        onRun={() => undefined}
        onRunOne={() => undefined}
      />,
      new FakeMonitorHost(),
    );

    const cost = asksJudge ? `cost ${says}` : says;
    expect(screen.getByTestId("test-summary")).toHaveTextContent(`0 failed · ${cost}`);
  });

  /** @scenario "Test it says a cost is not known when the judge's provider bills it" */
  it.each([
    { evaluatorType: "ragas/faithfulness", says: "cost not known" },
    { evaluatorType: "langevals/exact_match", says: "$0.00" },
  ])("reads $says for a picked $evaluatorType", ({ evaluatorType, says }) => {
    const config = { evaluatorType, settings: {} };
    const saved = { id: "evaluator_1", name: "Saved", type: "evaluator", config };
    renderWithMonitorHost(
      <TestItPanel
        run={idle}
        rows={oneRow}
        preview={{ status: "ready", traces: [{ traceId: TRACE_ID, variables: { input: "hi" } }] }}
        reads={READS}
        blockedReason={undefined}
        reading={verdictReadingOf({ ...DEFAULT_JUDGE, engine: "specialised", saved })}
        canViewCost
        onRun={() => undefined}
        onRunOne={() => undefined}
      />,
      new FakeMonitorHost(),
    );

    expect(screen.getByTestId("test-summary")).toHaveTextContent(`0 failed · ${says}`);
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
