/**
 * @vitest-environment jsdom
 *
 * @see modules/monitor/specs/monitor-auto-pause.feature
 * @see modules/monitor/specs/monitor-created-by.feature
 * @see modules/evaluation/specs/category-evaluator-performance.feature
 */
import { cleanup, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { OnlineEvaluationSummaryRow } from "../../../model/online-evaluation-results-words.ts";
import { FakeMonitorHost, renderWithMonitorHost } from "../../../testing.tsx";
import {
  OnlineEvaluationSummariesTable,
  type OnlineEvaluationSummariesTableProps,
} from "../online-evaluation-summaries-table.tsx";

const row = (overrides: Partial<OnlineEvaluationSummaryRow> = {}): OnlineEvaluationSummaryRow => ({
  id: "monitor-1",
  name: "Conversation outcome",
  checkType: "langevals/llm_category",
  level: "trace",
  query: null,
  enabled: true,
  autoPausedReason: null,
  autoPausedCause: null,
  executionMode: "ON_MESSAGE",
  piiStatus: null,
  createdByName: null,
  createdAt: null,
  evaluator: null,
  modelNotice: undefined,
  summary: undefined,
  ...overrides,
});

type Summary = NonNullable<OnlineEvaluationSummaryRow["summary"]>;

const labelled = (labels: Summary["totals"]["labels"]): Summary => ({
  monitorId: "monitor-1",
  metric: "label",
  totals: {
    runs: 100,
    errors: 0,
    skipped: 0,
    passed: 0,
    passCount: 0,
    matched: 0,
    passRate: null,
    scoreCount: 0,
    meanScore: null,
    labels,
    costUsd: null,
  },
  days: [],
  runsPerDay: 100 / 7,
  costPerDayUsd: null,
  promptCacheShare: null,
  cappedUntil: null,
  lastRunAt: null,
  topSkipReason: null,
  topSkipCode: null,
  lateTraces: 0,
});

const renderTable = (props: Partial<OnlineEvaluationSummariesTableProps>) =>
  renderWithMonitorHost(
    <OnlineEvaluationSummariesTable
      projectSlug="demo"
      rows={[row()]}
      summariesState="ready"
      canManage
      canViewCost
      timeZone="UTC"
      plan="unread"
      onOpen={vi.fn()}
      onEdit={vi.fn()}
      onReplicate={vi.fn()}
      onToggle={vi.fn()}
      onConfirmPrice={vi.fn()}
      onDelete={vi.fn()}
      {...props}
    />,
    new FakeMonitorHost(),
  );

const OUT_OF_FREE_EVALS =
  "100% of evaluations failed in the last hour (10 of 10). Most common error: Your free Instant Evals budget is used up. Upgrade your plan under Settings, Plan & billing to keep judging.";

describe("<OnlineEvaluationSummariesTable />", () => {
  afterEach(cleanup);

  /** @scenario "The monitor list shows that a monitor paused itself" */
  it("badges a monitor that paused itself, with the reason in its tooltip", async () => {
    const user = userEvent.setup();
    const reason = "95% of evaluations failed in the last hour (114 of 120)";
    renderTable({
      rows: [row({ enabled: false, autoPausedReason: reason }), row({ id: "monitor-2" })],
    });

    const badge = screen.getByTestId("monitor-auto-paused");
    expect(badge).toHaveTextContent("Paused");
    await user.hover(badge);

    expect(
      await screen.findByText(`Paused automatically: ${reason}`, undefined, { timeout: 2_000 }),
    ).toBeInTheDocument();
  });

  /** @scenario "The monitor list says a monitor paused because its free evals are used up" */
  it("says the free evals are used up instead of paused automatically", async () => {
    const user = userEvent.setup();
    renderTable({
      plan: "free",
      rows: [row({ enabled: false, autoPausedReason: OUT_OF_FREE_EVALS })],
    });

    await user.hover(screen.getByTestId("monitor-auto-paused"));

    expect(
      await screen.findByText(/^Paused: free evals used up: /, undefined, { timeout: 2_000 }),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Paused automatically/)).not.toBeInTheDocument();
  });

  /** @scenario "A pause stored with the free words reads right for an organization that now pays" */
  it("words a paying organization's older pause as a limit, with no upgrade", async () => {
    const user = userEvent.setup();
    renderTable({
      plan: "paid",
      rows: [row({ enabled: false, autoPausedReason: OUT_OF_FREE_EVALS })],
    });

    await user.hover(screen.getByTestId("monitor-auto-paused"));

    const tooltip = await screen.findByText(/^Paused: Instant Evals limit reached: /, undefined, {
      timeout: 2_000,
    });
    expect(tooltip).toHaveTextContent(/Pick another model .* or contact LangWatch/);
    expect(tooltip).not.toHaveTextContent(/upgrade|free/i);
  });

  /** @scenario "The online evaluations list shows who created each monitor" */
  it("names the creator only where one was recorded", () => {
    renderTable({ rows: [row({ createdByName: "Ada" }), row({ id: "monitor-2" })] });

    expect(screen.getByTestId("monitor-created-monitor-1")).toHaveTextContent("Ada");
    expect(screen.getByTestId("monitor-created-monitor-2")).toHaveTextContent(/^Not recorded$/);
  });

  /** @scenario "The row shows the labels instead of an empty state" */
  it("shows the label distribution and the leading label", () => {
    renderTable({
      rows: [
        row({
          summary: labelled([
            { label: "resolved", count: 60, share: 0.6, grouped: false },
            { label: "escalated", count: 40, share: 0.4, grouped: false },
          ]),
        }),
      ],
    });

    expect(
      screen.getByRole("figure", { name: "Label distribution for Conversation outcome" }),
    ).toBeInTheDocument();
    expect(screen.getByTestId("monitor-result-monitor-1-headline")).toHaveTextContent("resolved");
  });

  /** @scenario "The distribution names every label it drew" */
  it("names every label with its share, the grouped rest apart from a label called Other", () => {
    renderTable({
      rows: [
        row({
          summary: labelled([
            { label: "resolved", count: 60, share: 0.6, grouped: false },
            { label: "Other", count: 25, share: 0.25, grouped: false },
            { label: "Other", count: 15, share: 0.15, grouped: true },
          ]),
        }),
      ],
    });

    expect(screen.getByText("resolved, 60%")).toBeInTheDocument();
    expect(screen.getByText("Other, 25%")).toBeInTheDocument();
    expect(screen.getByText("Other labels, 15%")).toBeInTheDocument();
  });
});
