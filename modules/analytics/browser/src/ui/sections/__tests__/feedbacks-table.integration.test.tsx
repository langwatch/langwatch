/** @vitest-environment jsdom */

/** The comment of a feedback is shown beside its vote, read under the name it is stored by. */

import { createUiQueryClient } from "@langwatch/browser/query-client";
import { answeringUiTransport } from "@langwatch/browser/testing-transport";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";

vi.mock("../../../behavior/use-filter-params.ts", () => ({
  useFilterParams: () => ({
    filterParams: { projectId: "proj-1", startDate: 0, endDate: 1, filters: {} },
    queryOpts: { enabled: true },
  }),
}));

import { analyticsApi } from "../../../behavior/analytics-api.ts";
import { AnalyticsTestHarness, StubAnalyticsHost } from "../../../testing.tsx";
import { FeedbacksTable } from "../feedbacks-table.tsx";

function renderTable(eventDetails: readonly { key: string; value: string }[]) {
  const event = {
    event_id: "span-1",
    event_type: "thumbs_up_down",
    trace_id: "trace-1",
    timestamps: { started_at: 1_000, inserted_at: 1_000, updated_at: 1_000 },
    metrics: [{ key: "vote", value: -1 }],
    event_details: eventDetails,
  };
  render(
    <AnalyticsTestHarness host={new StubAnalyticsHost()}>
      <analyticsApi.Provider
        client={answeringUiTransport(async () => ({ events: [event] }))}
        queryClient={createUiQueryClient({ onMutationError: () => void 0 })}
      >
        <FeedbacksTable />
      </analyticsApi.Provider>
    </AnalyticsTestHarness>,
  );
}

afterEach(cleanup);

describe("<FeedbacksTable />", () => {
  /** @scenario "The feedback table shows the written comment" */
  it.each(["event.details.feedback", "feedback"])(
    "shows the comment stored as %s beside its vote",
    async (key) => {
      renderTable([
        { key: "event.details.channel", value: "chat" },
        { key, value: "arrived late" },
      ]);

      const row = (await screen.findByText("👎")).closest("tr");
      expect(within(row!).getByText("arrived late")).toBeInTheDocument();
    },
  );

  /** @scenario "The feedback table shows the written comment" */
  it("shows a vote that has no comment", async () => {
    renderTable([{ key: "event.details.channel", value: "chat" }]);

    expect(await screen.findByText("👎")).toBeInTheDocument();
    expect(screen.queryByText("chat")).not.toBeInTheDocument();
  });
});
