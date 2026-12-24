/**
 * @vitest-environment jsdom
 * The Insights page with `release_insight_actions` on and off, over the real tRPC hooks: Langy's
 * buttons on a card, what each sends, and what the card says back.
 * @see modules/insight/specs/insight-feed-card-actions.feature
 */

import { UiProcedureRefusal } from "@langwatch/browser/testing-transport";
import { INSIGHT_CLICK_ID_PATTERN } from "@langwatch/insight-contract";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { flushReads, renderWithInsightHost } from "../../../testing.tsx";
import InsightsScreen from "../insights.screen.tsx";
import {
  actionsOn,
  CARD,
  card,
  FIX_IT,
  folderRail,
  held,
  nameOf,
  NOT_NEEDED,
  NOW,
  project,
  SENT,
  TRACE_LENDS,
} from "./insight-feed-card.fixture.tsx";

describe("given release_insight_actions is off and an insight with stored actions and a draft", () => {
  describe("when the owner opens their insights", () => {
    /** @scenario "With the flag off the card looks as today" */
    it("shows no action, draft, bottom row or For your agent, and the breadcrumb and Valid through as before", async () => {
      renderWithInsightHost({
        element: <InsightsScreen />,
        answer: project({ entries: [CARD] }).answer,
        lends: TRACE_LENDS,
      });

      const row = await card();
      expect(row.getByTestId("insight-origin")).toHaveTextContent("Checkout health");
      expect(row.getByText(/Valid through/)).toBeInTheDocument();
      for (const name of ["Fix it", "Not needed", "Comment", "Postpone"]) {
        expect(row.queryByRole("button", { name })).not.toBeInTheDocument();
      }
      expect(row.queryByRole("figure", { name: "Draft" })).not.toBeInTheDocument();
      expect(
        row.queryByRole("figure", { name: "What Langy will be asked" }),
      ).not.toBeInTheDocument();
      await flushReads();
      expect(screen.queryByTestId("agent-menu")).not.toBeInTheDocument();
      expect(folderRail().queryByRole("button", { name: /Postponed/ })).not.toBeInTheDocument();
    });
  });
});

describe("given an insight with Fix it and Not needed", () => {
  describe("when the owner opens their insights", () => {
    /** @scenario "The card shows the agent's actions and one fixed row" */
    it("shows Fix it as the primary button, Not needed beside it, and Comment, Postpone and Done under them", async () => {
      renderWithInsightHost({
        element: <InsightsScreen />,
        host: actionsOn(),
        answer: project({ entries: [CARD] }).answer,
      });

      const row = await card();
      const langyActions = within(row.getByRole("group", { name: "Langy's actions" }));
      expect(langyActions.getAllByRole("button").map((button) => button.textContent)).toEqual([
        "Fix it",
        "Not needed",
      ]);
      expect(langyActions.getByRole("button", { name: "Fix it" })).toHaveAttribute(
        "data-variant",
        "primary",
      );
      expect(langyActions.getByRole("button", { name: "Not needed" })).toHaveAttribute(
        "data-variant",
        "secondary",
      );
      expect(row.getAllByRole("button").map(nameOf)).toEqual([
        `More for "${CARD.title}"`,
        "Edit draft",
        "Fix it",
        "Not needed",
        "Comment",
        "Postpone",
        "Done",
      ]);
      expect(row.getByRole("button", { name: `More for "${CARD.title}"` })).toBeInTheDocument();
    });
  });

  describe("when the owner reads the card before any click", () => {
    /** @scenario "The card shows what each action will ask Langy before the click" */
    it("shows Fix it's full prompt under What Langy will be asked, and nothing for Not needed", async () => {
      const { answer, callsTo } = project({ entries: [CARD] });
      renderWithInsightHost({ element: <InsightsScreen />, host: actionsOn(), answer });

      const row = await card();
      const asked = within(row.getByRole("figure", { name: "What Langy will be asked" }));
      expect(asked.getByText(FIX_IT.prompt)).toBeVisible();
      expect(asked.getByText(FIX_IT.label)).toBeVisible();
      expect(asked.queryByText(NOT_NEEDED.label)).not.toBeInTheDocument();
      expect(row.getByRole("button", { name: "Fix it" })).toHaveAccessibleDescription(
        FIX_IT.prompt,
      );
      expect(row.getByRole("button", { name: "Not needed" })).not.toHaveAttribute(
        "aria-describedby",
      );
      expect(callsTo("insights.runAction")).toEqual([]);
    });
  });

  describe("when the owner clicks Fix it", () => {
    it("sends the ids and a fresh click id, never the prompt, and says it was sent", async () => {
      const { answer, callsTo } = project({
        entries: [CARD],
        answers: { "insights.runAction": [SENT] },
      });
      renderWithInsightHost({ element: <InsightsScreen />, host: actionsOn(), answer });

      const row = await card();
      expect(
        within(row.getByRole("figure", { name: "What Langy will be asked" })).getByText(
          FIX_IT.prompt,
        ),
      ).toBeVisible();
      await userEvent.click(row.getByRole("button", { name: "Fix it" }));

      expect(await screen.findByText("Sent to Langy")).toBeInTheDocument();
      const [run] = callsTo("insights.runAction");
      expect(run?.input).toEqual({
        projectId: "project-1",
        insightId: "insight-1",
        actionId: FIX_IT.id,
        clickId: expect.stringMatching(INSIGHT_CLICK_ID_PATTERN),
      });
    });
  });

  describe("when the owner clicks Not needed, whose prompt is empty", () => {
    it("moves the card to Archived at once and says it is done", async () => {
      const { answer, callsTo } = project({ entries: [CARD] });
      const { host } = renderWithInsightHost({
        element: <InsightsScreen />,
        host: actionsOn(),
        answer,
      });

      await userEvent.click((await card()).getByRole("button", { name: "Not needed" }));

      expect(await screen.findByText(/Inbox zero/)).toBeInTheDocument();
      await waitFor(() => expect(host.successes).toEqual([{ title: "Done. Moved to Archived." }]));
      expect(callsTo("insights.runAction").map((call) => call.input)).toEqual([
        expect.objectContaining({ insightId: "insight-1", actionId: NOT_NEEDED.id }),
      ]);
      expect(callsTo("insights.archive")).toEqual([]);
    });
  });

  describe("when the member may read insights but not talk to Langy", () => {
    it("greys Langy's buttons and Comment, and leaves Postpone and Done", async () => {
      renderWithInsightHost({
        element: <InsightsScreen />,
        host: actionsOn(["analytics:view"]),
        answer: project({ entries: [CARD] }).answer,
      });

      const row = await card();
      for (const name of ["Fix it", "Not needed", "Comment"]) {
        expect(row.getByRole("button", { name })).toHaveAttribute("aria-disabled", "true");
      }
      for (const name of ["Postpone", "Done"]) {
        expect(row.getByRole("button", { name })).toBeEnabled();
      }
    });
  });
});

describe("given two cards in the Inbox, each with Not needed", () => {
  const OTHER = { ...CARD, id: "insight-2", title: "Refunds stalled" };

  describe("when the owner dismisses both and the first answer fails after the second lands", () => {
    /** @scenario "Each quick click on a card gets its own answer" */
    it("brings the first card back with its failure, and keeps the second in Archived as done", async () => {
      const first = held();
      const server = project({
        entries: [CARD, OTHER],
        answers: { "insights.runAction": [first.answer] },
      });
      const { host } = renderWithInsightHost({
        element: <InsightsScreen />,
        host: actionsOn(),
        answer: server.answer,
      });

      await userEvent.click((await card()).getByRole("button", { name: "Not needed" }));
      await waitFor(() => expect(server.callsTo("insights.runAction")).toHaveLength(1));
      await userEvent.click((await card(OTHER.title)).getByRole("button", { name: "Not needed" }));
      await waitFor(() => expect(host.successes).toEqual([{ title: "Done. Moved to Archived." }]));
      server.renew([CARD, { ...OTHER, archivedAt: NOW }]);
      first.reject(new UiProcedureRefusal("internal_error", 500));

      await waitFor(() =>
        expect(host.failures.map((failure) => failure.fallbackTitle)).toEqual([
          "Couldn't mark this insight done",
        ]),
      );
      expect(await card()).toBeTruthy();
      expect(screen.queryByRole("article", { name: OTHER.title })).not.toBeInTheDocument();
    });
  });
});

describe("given the action route answers insight_langy_busy", () => {
  describe("when the owner clicks Fix it on the card", () => {
    /** @scenario "The card says Langy is busy and lets the person try again" */
    it("shows Langy is busy, and a second click sends again with a new click id", async () => {
      const queued = { outcome: "sent", status: "queued", turnId: "turn-1", conversationId: "c-1" };
      const { answer, callsTo } = project({
        entries: [CARD],
        answers: {
          "insights.runAction": [
            () => Promise.reject(new UiProcedureRefusal("insight_langy_busy", 409)),
            () => Promise.resolve(queued),
          ],
        },
      });
      renderWithInsightHost({ element: <InsightsScreen />, host: actionsOn(), answer });
      const row = await card();

      await userEvent.click(row.getByRole("button", { name: "Fix it" }));

      expect(await row.findByText("Langy is busy")).toBeInTheDocument();
      expect(row.getByText(/Try again in a moment/)).toBeInTheDocument();
      const fixIt = row.getByRole("button", { name: "Fix it" });
      expect(fixIt).toBeEnabled();

      await userEvent.click(fixIt);

      expect(await row.findByText("Queued")).toBeInTheDocument();
      expect(row.queryByText("Langy is busy")).not.toBeInTheDocument();
      const clickIds = callsTo("insights.runAction").map(
        (call) => (call.input as { clickId: string }).clickId,
      );
      expect(clickIds).toHaveLength(2);
      expect(clickIds[0]).not.toBe(clickIds[1]);
    });
  });
});

describe("given sending to Langy is not available on this deployment", () => {
  describe("when the owner clicks Fix it", () => {
    it("says sending to Langy isn't available yet and that nothing was sent", async () => {
      const { answer } = project({
        entries: [CARD],
        answers: {
          "insights.runAction": [
            () => Promise.reject(new UiProcedureRefusal("insight_langy_unavailable", 503)),
          ],
        },
      });
      renderWithInsightHost({ element: <InsightsScreen />, host: actionsOn(), answer });
      const row = await card();

      await userEvent.click(row.getByRole("button", { name: "Fix it" }));

      expect(await row.findByText("Sending to Langy isn't available yet")).toBeInTheDocument();
      expect(row.getByText(/Nothing was sent/)).toBeInTheDocument();
    });
  });
});
