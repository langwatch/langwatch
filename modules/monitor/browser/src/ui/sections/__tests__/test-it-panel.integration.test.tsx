import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { renderWithMonitorHost } from "../../../testing.tsx";
import { TestItPanel } from "../test-it-panel.tsx";

const TRACE_ID = "d4e5f60718293a4b5c6d7e8f7f3a91c2";
const TRANSCRIPT = "# Conversation `qa-run4`\n\n- **Turns:** 3\n\n## Turn 1\n**User:** hi";
const OTHER_TRACE_ID = "0a1b2c3d4e5f60718293a4b5c6d7e8f9";
const WINDOW = { from: "2026-12-11T00:00:00.000Z", to: "2026-12-18T00:00:00.000Z" };

describe("TestItPanel after a whole run at conversation level", () => {
  /** @scenario "A judged Test it row keeps its conversation name after a whole run" */
  it("names the judged row by the conversation the run answered, not the preview's", () => {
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
    );
    const row = screen.getByTestId(`test-trace-${TRACE_ID}`);
    expect(row).toHaveTextContent("Conversation qa-run4 · 3 turns");
    expect(row).not.toHaveTextContent("**Turns:**");
  });
});
