/**
 * @vitest-environment jsdom
 *
 * The Results tab's Latest results list, each row titled by its trace's name and duration.
 * @see modules/monitor/specs/online-evaluation-results-screens.feature
 */
import type { OnlineEvaluationLatestResult } from "@langwatch/evaluation-contract";
import { cleanup, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { latestResultRowsOf } from "../../../model/online-evaluation-latest-results.ts";
import { FakeMonitorHost, renderWithMonitorHost } from "../../../testing.tsx";
import { OnlineEvaluationLatestResults } from "../online-evaluation-latest-results.tsx";

const RAN_AT = Date.UTC(2026, 11, 14, 9, 5);
const WHEN = "14 Dec, 09:05";

const result = (
  overrides: Partial<OnlineEvaluationLatestResult>,
): OnlineEvaluationLatestResult => ({
  evaluationId: "eval_1",
  traceId: "trace_1",
  traceName: null,
  durationMs: null,
  conversationId: null,
  occurredAt: RAN_AT,
  status: "processed",
  passed: true,
  score: null,
  label: null,
  details: null,
  ...overrides,
});

afterEach(cleanup);

describe("<OnlineEvaluationLatestResults />", () => {
  /** @scenario "A latest result reads as its trace's name and duration, or as when it ran" */
  it("titles rows by trace name and duration, the name alone or the time, with the time beside and on hover", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const onOpenTrace = vi.fn();
    const rows = latestResultRowsOf({
      timeZone: "UTC",
      plan: "paid",
      results: [
        result({
          evaluationId: "a",
          traceId: "trace_a",
          traceName: "Reschedule",
          durationMs: 192_000,
          passed: false,
          details: "No read back before booking",
        }),
        result({ evaluationId: "b", traceId: "trace_b", traceName: "Lookup" }),
        result({ evaluationId: "c", traceId: "trace_c" }),
      ],
    });
    renderWithMonitorHost(
      <OnlineEvaluationLatestResults rows={rows} onOpenTrace={onOpenTrace} />,
      new FakeMonitorHost(),
    );

    const listed = screen.getAllByTestId("results-latest-row");
    expect(
      listed.map((row) => within(row).getByTestId("results-latest-title").textContent),
    ).toEqual(["Reschedule, 3 min 12 s", "Lookup", WHEN]);
    expect(within(listed[0]!).getByTestId("results-latest-when")).toHaveTextContent(WHEN);
    expect(within(listed[1]!).getByTestId("results-latest-when")).toHaveTextContent(WHEN);
    expect(within(listed[2]!).queryByTestId("results-latest-when")).toBeNull();
    for (const row of listed) expect(row.querySelector(`[title="${WHEN}"]`)).not.toBeNull();
    expect(within(listed[0]!).getByTestId("results-latest-detail")).toHaveTextContent(
      "No read back before booking",
    );
    expect(within(listed[0]!).getByTestId("results-latest-verdict")).toHaveTextContent("Fail");

    await user.click(within(listed[0]!).getByRole("button"));
    expect(onOpenTrace).toHaveBeenCalledWith("trace_a");
  });
});
