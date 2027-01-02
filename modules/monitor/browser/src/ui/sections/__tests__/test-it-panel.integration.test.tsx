import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { type ComponentProps, useState } from "react";
import { describe, expect, it } from "vitest";

import type { RowRun } from "../../../behavior/use-online-evaluation-test.ts";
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
    expect(link).toHaveTextContent("Open conversation");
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

const judgedRow = { traceId: TRACE_ID, variables: { input: "hi" }, score: null, label: null };

function renderRow(
  row: RowRun,
  budgetStop?: ComponentProps<typeof TestItPanel>["budgetStop"],
  host = new FakeMonitorHost(),
) {
  renderWithMonitorHost(
    <TestItPanel
      run={{ status: "idle" }}
      rows={{ [TRACE_ID]: row }}
      budgetStop={budgetStop}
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
}

/** Hovers a part of the row once trace's own row is drawn, which takes the fallback's place. */
async function hoverIn(testId: string) {
  const row = await screen.findByTestId(`trace-list-row-${TRACE_ID}`);
  await userEvent.setup({ pointerEventsCheck: 0 }).hover(within(row).getByTestId(testId));
}

describe("TestItPanel with a judge call that errored", () => {
  /** @scenario "A judge call that errored says why in its row" */
  it("says why on hover, and in full once opened", async () => {
    const details = "The judge did not answer in time. Ask a shorter question, or try again.";
    const trace = { ...judgedRow, status: "error" as const, passed: null, details, costUsd: null };
    renderRow({ status: "done", trace, hasLateCosts: false });
    expect(screen.getByTestId("test-verdict")).toHaveTextContent("error");
    await hoverIn("verdict-why");
    expect(await screen.findByTestId("verdict-hover")).toHaveTextContent(details);
    await userEvent.click(screen.getByRole("button", { name: "Show the result" }));
    expect(screen.getByTestId(`test-detail-${TRACE_ID}`)).toHaveTextContent(details);
  });
});

describe("TestItPanel with a judge stopped by a used-up limit", () => {
  const used = "Your free Instant Evals budget is used up. Upgrade your plan to keep judging.";
  const trace = {
    ...judgedRow,
    status: "error" as const,
    passed: null,
    details: used,
    costUsd: null,
  };

  /** @scenario "A press on the verdict opens the page that lifts the limit" */
  it("says what ran out on hover, and links to Plan & billing in a new tab", async () => {
    const host = new FakeMonitorHost({ grants: new Set(["subscription:manage"]) });
    renderRow({ status: "done", trace, hasLateCosts: false }, undefined, host);
    const verdict = screen.getByTestId("test-verdict");
    expect(verdict).toHaveTextContent("no credits");
    expect(verdict).toHaveAttribute("data-palette", "yellow");
    expect(screen.getByTestId("test-summary")).toHaveTextContent("no credits 1");
    const link = screen.getByTestId("verdict-limit-link");
    expect(link).toHaveAttribute("href", "/settings/subscription");
    expect(link).toHaveAttribute("target", "_blank");
    await hoverIn("verdict-limit-link");
    expect(await screen.findByTestId("verdict-hover")).toHaveTextContent(
      "Your organization used up its Instant Evals budget.",
    );
  });

  /** @scenario "The opened result keeps the error's own words under the limit" */
  it("shows the error's own words under what ran out once opened", async () => {
    const details = "Payment required for order 402";
    renderRow({ status: "done", trace: { ...trace, details }, hasLateCosts: false });
    await userEvent.click(screen.getByRole("button", { name: "Show the result" }));
    const opened = screen.getByTestId(`test-detail-${TRACE_ID}`);
    expect(within(opened).getByTestId("judged-reason")).toHaveTextContent("out of credit");
    expect(within(opened).getByTestId("judged-error")).toHaveTextContent(details);
  });
});

describe("TestItPanel with a judged trace", () => {
  const trace = {
    ...judgedRow,
    status: "processed" as const,
    passed: false,
    details: "It never says the price.",
    costUsd: 0.0003,
    durationMs: 1200,
  };

  /** @scenario "Hovering a verdict shows its reason, time and cost" */
  it.each([
    [0.0003, "1.2s · $0.0003"],
    [null, "1.2s"],
  ])("given the cost %s, hovering reads the reason and %s", async (costUsd, facts) => {
    renderRow({ status: "done", trace: { ...trace, costUsd }, hasLateCosts: false });
    await hoverIn("verdict-why");
    const words = await screen.findByTestId("verdict-hover");
    expect(words).toHaveTextContent(`It never says the price.${facts}`);
    expect(screen.queryByTestId(`test-detail-${TRACE_ID}`)).toBeNull();
  });
});

describe("TestItPanel while the draft cannot be run", () => {
  /** @scenario "Run on a row says why it is off" */
  it("says why on hover of the row's Run", async () => {
    const why = "Write what the judge decides.";
    renderWithMonitorHost(
      <TestItPanel
        run={{ status: "idle" }}
        rows={{}}
        preview={{
          status: "ready",
          traces: [{ traceId: TRACE_ID, variables: { input: "hi" } }],
        }}
        reads={READS}
        blockedReason={why}
        reading={{ failOn: [], isCategory: false }}
        canViewCost
        onRun={() => undefined}
        onRunOne={() => undefined}
      />,
    );
    const run = screen.getByRole("button", { name: "Run" });
    expect(run).toBeDisabled();
    await userEvent.hover(run.parentElement!);
    expect(await screen.findByRole("tooltip")).toHaveTextContent(why);
  });
});

describe("TestItPanel while another list is read", () => {
  const listing = (preview: ComponentProps<typeof TestItPanel>["preview"]) => (
    <TestItPanel
      run={{ status: "idle" }}
      rows={{}}
      preview={preview}
      reads={READS}
      blockedReason={undefined}
      reading={{ failOn: [], isCategory: false }}
      canViewCost
      onRun={() => undefined}
      onRunOne={() => undefined}
    />
  );

  /** @scenario "The listed rows stay in place while another list is read" */
  it("keeps the rows listed before, with their Run off", () => {
    const previous = [{ traceId: TRACE_ID, variables: { input: "hi" } }];
    renderWithMonitorHost(listing({ status: "loading", previous }));
    expect(screen.getByTestId(`test-trace-${TRACE_ID}`)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Run" })).toBeDisabled();
    expect(screen.queryByTestId("test-preview-loading")).toBeNull();
  });

  /** @scenario "The listed rows stay in place while another list is read" */
  it("stands as many empty rows as were picked before the first list", () => {
    renderWithMonitorHost(listing({ status: "loading" }));
    expect(screen.getByTestId("test-preview-loading").children).toHaveLength(5);
    expect(screen.getByTestId("test-plan")).toBeInTheDocument();
  });
});

describe("TestItPanel while a budget is spent", () => {
  const trace = {
    ...judgedRow,
    status: "processed" as const,
    passed: true,
    details: null,
    costUsd: null,
  };

  /** @scenario "Test it says when a spent budget skips the live runs" */
  it.each([
    ["2100-01-01T12:00:00Z", "until 1 Jan."],
    [null, "until it is raised."],
  ])("given a budget that resets at %s, says live runs are skipped", (resumesAt, until) => {
    const row = { status: "done" as const, trace, hasLateCosts: false };
    renderRow(row, { name: "Company AI", resumesAt });
    expect(screen.getByTestId("test-budget-spent")).toHaveTextContent(
      `The budget "Company AI" is spent, so live runs are skipped ${until}`,
    );
  });

  it("says nothing about a budget when none is spent", () => {
    renderRow({ status: "done", trace, hasLateCosts: false });
    expect(screen.queryByTestId("test-budget-spent")).toBeNull();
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
    const note = () => screen.findByRole("textbox", { name: "Why do you disagree?" });
    await user.type(await note(), "It was polite.");
    expect(await note()).toHaveValue("It was polite.");

    await user.click(screen.getByText("Judge again"));
    expect(screen.getByTestId("test-verdict")).toHaveTextContent("pass");
    expect(disagree()).toHaveAttribute("aria-pressed", "false");

    await user.click(disagree());
    expect(await note()).toHaveValue("");
  });
});
