/**
 * @vitest-environment jsdom
 * The Insights page over the real tRPC hooks: what a project with no insights is told, whose
 * the page says the insights are, what a folder visit sends and what Copy writes.
 * @see modules/insight/specs/insight-inbox.feature
 */

import {
  type UiProcedureAnswer,
  type UiProcedureCall,
  UiProcedureRefusal,
} from "@langwatch/browser/testing-transport";
import type { InsightBoardDailyRun } from "@langwatch/insight-contract";
import { nowInstant } from "@langwatch/time";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import {
  FlagSwitch,
  FlippableInsightHost,
  flushReads,
  insightEntry,
  renderWithInsightHost,
  StubInsightHost,
} from "../../../testing.tsx";
import InsightsScreen from "../insights.screen.tsx";

const HOUR_MS = 3_600_000;
const NOW = nowInstant().epochMilliseconds;

/**
 * Answers the inbox read, an empty Team feed and the reader's daily runs (`runs()`, none by
 * default), and acknowledges the reader's writes, keeping every call for the test.
 */
function project({
  entries,
  runs = () => [],
}: {
  entries: ReturnType<typeof insightEntry>[];
  runs?: () => InsightBoardDailyRun[];
}) {
  const calls: UiProcedureCall[] = [];
  const answer = (call: UiProcedureCall) => {
    calls.push(call);
    if (call.path === "insights.getAll") return Promise.resolve(entries);
    if (call.path === "insights.getTeam") return Promise.resolve([]);
    if (call.path === "insights.getDailyRuns") return Promise.resolve(runs());
    if (call.path === "insights.markSeen") return Promise.resolve(null);
    if (call.path === "insights.keep") return Promise.resolve(null);
    return Promise.reject(new Error(`No test answer for ${call.path}`));
  };
  const writesTo = (path: string) => calls.filter((call) => call.path === path);
  return {
    answer,
    seenWrites: () => writesTo("insights.markSeen"),
    keepWrites: () => writesTo("insights.keep"),
  };
}

describe("given a project with no insights", () => {
  describe("when a member opens Insights", () => {
    /** @scenario "A project with no insights shows how to get the first one" */
    it("says Langy writes the brief here from a board's daily run, for them alone, and opens Dashboards", async () => {
      const answer = vi.fn(project({ entries: [] }).answer);
      const { host } = renderWithInsightHost({
        element: <InsightsScreen />,
        answer,
      });

      expect(await screen.findByText("Langy writes your brief here")).toBeInTheDocument();
      await flushReads();
      expect(answer).toHaveBeenCalled();
      expect(screen.getByText(/Daily insights/)).toBeInTheDocument();
      expect(screen.getByText(/It is yours alone; copy one to share it\./)).toBeInTheDocument();

      await userEvent.click(screen.getByRole("button", { name: "Open Dashboards" }));

      expect(host.navigations).toEqual(["/acme/dashboards"]);
      expect(host.langyAsks).toEqual([]);
    });
  });
});

describe("given a project with no insights where Dashboards is off", () => {
  describe("when a member opens Insights", () => {
    /** @scenario "A project with no insights offers no Dashboards action where Dashboards is off" */
    it("offers no action that opens Dashboards and does not mention a board", async () => {
      const { host } = renderWithInsightHost({
        element: <InsightsScreen />,
        host: new StubInsightHost({ dashboardsEnabled: false }),
        answer: project({ entries: [] }).answer,
      });

      expect(await screen.findByText("Langy writes your brief here")).toBeInTheDocument();
      await flushReads();

      expect(screen.queryByRole("button", { name: "Open Dashboards" })).not.toBeInTheDocument();
      expect(screen.queryByText(/board/i)).not.toBeInTheDocument();
      expect(host.navigations).toEqual([]);
    });
  });
});

describe("given a rejected inbox read", () => {
  describe("when the rule turns false afterwards", () => {
    /** @scenario "Insights shows nothing while release_insights is off" */
    it("shows no error or Retry and reads no more", async () => {
      const host = new FlippableInsightHost();
      const read = vi.fn<UiProcedureAnswer>(() =>
        // A 403 is not retried, so the error shows at once.
        Promise.reject(new UiProcedureRefusal("FORBIDDEN", 403)),
      );
      renderWithInsightHost({
        element: <FlagSwitch host={host}>{() => <InsightsScreen />}</FlagSwitch>,
        host,
        answer: read,
      });
      expect(await screen.findByRole("button", { name: "Retry" })).toBeInTheDocument();
      const reads = read.mock.calls.length;

      await userEvent.click(screen.getByRole("button", { name: "Turn flag off" }));
      await flushReads();

      expect(screen.queryByText("The inbox didn't load.")).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Retry" })).not.toBeInTheDocument();
      expect(read).toHaveBeenCalledTimes(reads);
    });
  });
});

describe("given an aggregate project, which files no insight", () => {
  describe("when a member opens Insights", () => {
    /** @scenario "An aggregate project's Insights page says insights are not available" */
    it("says insights are not available here, reads nothing", async () => {
      const read = vi.fn<UiProcedureAnswer>(() => Promise.resolve([]));
      renderWithInsightHost({
        element: <InsightsScreen />,
        host: new StubInsightHost({
          project: { id: "project-1", slug: "acme", kind: "aggregate" },
        }),
        answer: read,
      });

      expect(screen.getByTestId("insights-unavailable")).toHaveTextContent(
        "Insights are not available here",
      );
      await flushReads();
      expect(read).not.toHaveBeenCalled();
    });
  });
});

describe("given insights of every verdict, filed at different times", () => {
  describe("when a member opens Insights", () => {
    /** @scenario "The inbox is one list, newest first, whatever the verdict" */
    it("lists them in one list, newest first, with no grouping or filter by verdict", async () => {
      renderWithInsightHost({
        element: <InsightsScreen />,
        answer: project({
          entries: [
            insightEntry({ id: "old", title: "Oldest", tone: "good", filedAt: NOW - 3 * HOUR_MS }),
            insightEntry({ id: "new", title: "Newest", tone: "watch", filedAt: NOW }),
            insightEntry({ id: "mid", title: "Middle", tone: "bad", filedAt: NOW - HOUR_MS }),
          ],
        }).answer,
      });

      await screen.findByRole("article", { name: "Newest" });
      expect(screen.getAllByRole("article").map((row) => row.getAttribute("aria-label"))).toEqual([
        "Newest",
        "Middle",
        "Oldest",
      ]);
      expect(screen.queryByRole("tablist")).toBeNull();
      expect(screen.queryByRole("button", { name: /Warning|Worth a look|Good news/ })).toBeNull();
    });
  });
});

describe("given a member opens Insights", () => {
  describe("when the page draws", () => {
    /** @scenario "The page says only you see your insights" */
    it("reads that only they see their insights", async () => {
      renderWithInsightHost({
        element: <InsightsScreen />,
        answer: project({ entries: [insightEntry({ seenAt: NOW })] }).answer,
      });

      expect(await screen.findByText("Only you see your insights.")).toBeInTheDocument();
    });
  });
});

describe("given an insight in the inbox", () => {
  const entry = insightEntry({
    title: "Checkout errors doubled",
    body: "Checkout errors doubled overnight: 240 failed against 118 the day before.",
    board: { id: "board-1", name: "Checkout health", widget: null },
    seenAt: NOW,
  });

  describe("when the reader chooses Copy", () => {
    /** @scenario "Copy puts the insight on the clipboard and says so" */
    it("writes its plain text to the clipboard and says it was copied", async () => {
      const { host } = renderWithInsightHost({
        element: <InsightsScreen />,
        answer: project({ entries: [entry] }).answer,
      });

      await userEvent.click(await screen.findByRole("button", { name: "Copy" }));

      await waitFor(() =>
        expect(host.successes).toEqual([{ title: "Copied. Paste it anywhere." }]),
      );
      expect(host.clipboard).toEqual([
        "Checkout errors doubled\n\n" +
          "Checkout errors doubled overnight: 240 failed against 118 the day before.\n\n" +
          "From: Checkout health",
      ]);
    });
  });

  describe("when the browser refuses the clipboard", () => {
    /** @scenario "A clipboard that refuses says the copy failed" */
    it("says the insight could not be copied, and confirms nothing", async () => {
      const { host } = renderWithInsightHost({
        element: <InsightsScreen />,
        answer: project({ entries: [entry] }).answer,
        host: new StubInsightHost({ clipboardRefuses: true }),
      });

      await userEvent.click(await screen.findByRole("button", { name: "Copy" }));

      await waitFor(() =>
        expect(host.failures.map((failure) => failure.fallbackTitle)).toEqual([
          "Couldn't copy this insight",
        ]),
      );
      expect(host.successes).toEqual([]);
    });
  });
});

describe("given 2 unseen insights in the inbox", () => {
  describe("when the reader opens the Inbox folder, leaves it and comes back", () => {
    /** @scenario "Opening a folder marks what it shows as seen, once" */
    it("sends one seen write naming both, and none on the second visit", async () => {
      const { answer, seenWrites } = project({
        entries: [
          insightEntry({ id: "insight-1", title: "Checkout errors doubled", filedAt: NOW }),
          insightEntry({
            id: "insight-2",
            title: "Refund latency is back to normal",
            filedAt: NOW - HOUR_MS,
          }),
        ],
      });
      renderWithInsightHost({ element: <InsightsScreen />, answer });
      const folders = within(await screen.findByRole("navigation", { name: "Insight folders" }));

      await waitFor(() => expect(seenWrites()).toHaveLength(1));
      expect(seenWrites()[0]?.input).toEqual({
        projectId: "project-1",
        insightIds: ["insight-1", "insight-2"],
      });

      await userEvent.click(folders.getByRole("button", { name: /Stale/ }));
      expect(await screen.findByText(/Nothing stale/)).toBeInTheDocument();
      await userEvent.click(folders.getByRole("button", { name: /Inbox/ }));
      expect(await screen.findByText("Checkout errors doubled")).toBeInTheDocument();

      expect(seenWrites()).toHaveLength(1);
    });
  });
});

describe("given the reader opened the Archived folder", () => {
  const at = (query: Readonly<Record<string, string>>) => new StubInsightHost({ query });

  async function inArchived() {
    const rendered = renderWithInsightHost({
      element: <InsightsScreen />,
      host: at({}),
      answer: project({
        entries: [
          insightEntry({ id: "open", title: "Still open", seenAt: NOW }),
          insightEntry({ id: "done", title: "Marked done", seenAt: NOW, archivedAt: NOW }),
        ],
      }).answer,
    });
    const folders = within(await screen.findByRole("navigation", { name: "Insight folders" }));
    await userEvent.click(folders.getByRole("button", { name: /Archived/ }));
    await screen.findByRole("article", { name: "Marked done" });
    expect(rendered.host.query().folder).toBe("archived");
    return rendered;
  }

  describe("when they choose Insights in the side menu", () => {
    /** @scenario "Opening Insights from the side menu while in Archived shows the Inbox folder" */
    it("shows the Inbox folder", async () => {
      const { swapHost } = await inArchived();

      swapHost(at({}));

      expect(await screen.findByRole("article", { name: "Still open" })).toBeInTheDocument();
      expect(screen.queryByRole("article", { name: "Marked done" })).not.toBeInTheDocument();
    });
  });

  describe("when they then press the browser's back button", () => {
    /** @scenario "The browser's back button brings back the folder its address names" */
    it("shows the Archived folder again", async () => {
      const { swapHost } = await inArchived();
      swapHost(at({}));
      await screen.findByRole("article", { name: "Still open" });

      swapHost(at({ folder: "archived" }));

      expect(await screen.findByRole("article", { name: "Marked done" })).toBeInTheDocument();
      expect(screen.queryByRole("article", { name: "Still open" })).not.toBeInTheDocument();
    });
  });
});

describe("given an insight the reader marked done", () => {
  describe("when the reader opens the Archived folder and chooses Restore", () => {
    /** @scenario "An archived insight offers Restore" */
    it("keeps the insight for that reader and shows it in the Inbox folder again", async () => {
      const { answer, keepWrites } = project({
        entries: [
          insightEntry({
            id: "insight-1",
            title: "Checkout errors doubled",
            seenAt: NOW - HOUR_MS,
            archivedAt: NOW - HOUR_MS,
          }),
        ],
      });
      renderWithInsightHost({ element: <InsightsScreen />, answer });
      const folders = within(await screen.findByRole("navigation", { name: "Insight folders" }));
      await userEvent.click(folders.getByRole("button", { name: /Archived/ }));

      await userEvent.click(await screen.findByRole("button", { name: "Restore" }));

      await waitFor(() => expect(keepWrites()).toHaveLength(1));
      expect(keepWrites()[0]?.input).toEqual({ projectId: "project-1", insightId: "insight-1" });
      expect(await screen.findByText(/Nothing archived yet/)).toBeInTheDocument();
      await userEvent.click(folders.getByRole("button", { name: /Inbox/ }));
      expect(await screen.findByText("Checkout errors doubled")).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Restore" })).not.toBeInTheDocument();
    });
  });
});

const NOTICES = { name: "Daily runs that failed or never finished" };

describe("given a board whose daily run timed out yesterday and filed nothing", () => {
  const DAY_MS = 24 * HOUR_MS;
  const COSTS = { kind: "dashboard", id: "dashboard-1", name: "Costs" } as const;
  type LastRun = NonNullable<InsightBoardDailyRun["setting"]["lastRun"]>;
  const runOf = (lastRun: Partial<LastRun>) => ({
    board: COSTS,
    setting: {
      state: "on" as const,
      settings: { hour: 9, timezone: "UTC", maxInsights: 3 as const },
      lastRun: {
        at: NOW - DAY_MS,
        outcome: "failed" as const,
        reason: "timeout" as const,
        filedCount: 0,
        renewedCount: 0,
        conversationId: "conversation-1",
        runId: "run-1",
        ...lastRun,
      },
      offReason: null,
      runInFlight: null,
    },
  });

  describe("when a member opens Insights", () => {
    /** @scenario "A failed run shows in the Insights inbox" */
    it("says over the inbox that the run timed out, filed nothing and runs again", async () => {
      renderWithInsightHost({
        element: <InsightsScreen />,
        answer: project({ entries: [], runs: () => [runOf({})] }).answer,
      });

      const notices = within(await screen.findByRole("list", NOTICES));
      expect(notices.getAllByRole("listitem").map((item) => item.textContent)).toEqual([
        "Yesterday's daily run for Costs timed out. Nothing was filed; it runs again around 09:00 UTC.",
      ]);
      expect(screen.getByText("Langy writes your brief here")).toBeInTheDocument();
    });
  });

  describe("when the member switches from Mine to Team", () => {
    /** @scenario "The Team feed hides the reader's failed run notices" */
    it("shows the notice on their own feed and not on the Team feed", async () => {
      renderWithInsightHost({
        element: <InsightsScreen />,
        host: new StubInsightHost({ actionsEnabled: true }),
        answer: project({ entries: [], runs: () => [runOf({})] }).answer,
      });
      expect(await screen.findByRole("list", NOTICES)).toBeVisible();

      await userEvent.click(screen.getByRole("radio", { name: "Team" }));

      expect(await screen.findByText(/No team insights yet/)).toBeVisible();
      expect(screen.queryByRole("list", NOTICES)).not.toBeInTheDocument();
    });
  });

  describe("when a later run files and the page is told", () => {
    /** @scenario "A failed run's notice goes once a later run succeeds" */
    it("takes the notice away", async () => {
      let runs = [runOf({})];
      const { readHint } = renderWithInsightHost({
        element: <InsightsScreen />,
        answer: project({ entries: [insightEntry({ seenAt: NOW })], runs: () => runs }).answer,
      });
      await screen.findByRole("list", NOTICES);

      runs = [runOf({ at: NOW, outcome: "filed", reason: null, filedCount: 1 })];
      await readHint();

      await waitFor(() => expect(screen.queryByRole("list", NOTICES)).not.toBeInTheDocument());
    });
  });
});
