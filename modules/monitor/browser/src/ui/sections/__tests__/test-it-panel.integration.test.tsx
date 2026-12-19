import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { renderWithMonitorHost } from "../../../testing.tsx";
import { TestItPanel } from "../test-it-panel.tsx";

const TRACE_ID = "d4e5f60718293a4b5c6d7e8f7f3a91c2";
const TRANSCRIPT = "# Conversation `qa-run4`\n\n- **Turns:** 3\n\n## Turn 1\n**User:** hi";
const WINDOW = { from: "2026-12-11T00:00:00.000Z", to: "2026-12-18T00:00:00.000Z" };

describe("TestItPanel after Run all at conversation level", () => {
  /** @scenario "A judged Test it row keeps its conversation name after Run all" */
  it("names the judged row by its conversation and turns, not its transcript", () => {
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
          traces: [{ traceId: TRACE_ID, conversationId: "qa-run4", variables }],
        }}
        windowLine="Last 7 days, matching the filters"
        blockedReason={undefined}
        reading={{ failOn: [], isCategory: false }}
        canViewCost
        onRun={() => undefined}
        onRunOne={() => undefined}
      />,
    );
    const row = screen.getByTestId(`test-row-${TRACE_ID}`);
    expect(row).toHaveTextContent("Conversation qa-run4 · 3 turns");
    expect(row).not.toHaveTextContent("**Turns:**");
  });
});
