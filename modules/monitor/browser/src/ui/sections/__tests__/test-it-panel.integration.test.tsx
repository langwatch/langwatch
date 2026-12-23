import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it } from "vitest";

import { FakeMonitorHost, renderWithMonitorHost } from "../../../testing.tsx";
import { TestItPanel } from "../test-it-panel.tsx";

const TRACE_ID = "d4e5f60718293a4b5c6d7e8f7f3a91c2";
const TRANSCRIPT = "# Conversation `qa-run4`\n\n- **Turns:** 3\n\n## Turn 1\n**User:** hi";
const OTHER_TRACE_ID = "0a1b2c3d4e5f60718293a4b5c6d7e8f9";
const WINDOW = { from: "2026-12-11T00:00:00.000Z", to: "2026-12-18T00:00:00.000Z" };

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
        windowLine="Last 7 days, matching the filters"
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

describe("TestItPanel after a trace is judged again", () => {
  /** @scenario "A disagreement does not carry over to a new verdict" */
  it("does not mark the new verdict as disagreed", async () => {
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
            windowLine="Last 7 days, matching the filters"
            blockedReason={undefined}
            reading={{ failOn: [], isCategory: false }}
            canViewCost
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

    await user.click(screen.getByText("Judge again"));
    expect(screen.getByTestId("test-verdict")).toHaveTextContent("pass");
    expect(disagree()).toHaveAttribute("aria-pressed", "false");
  });
});
