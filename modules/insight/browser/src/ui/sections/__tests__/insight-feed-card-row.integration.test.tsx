/**
 * @vitest-environment jsdom
 * The fixed row under a feed card, over the real tRPC hooks: Comment, Postpone, Done and Restore,
 * what each sends, and which folder the card lands in.
 * @see modules/insight/specs/insight-feed-card-actions.feature
 */

import { UiProcedureRefusal } from "@langwatch/browser/testing-transport";
import { INSIGHT_CLICK_ID_PATTERN } from "@langwatch/insight-contract";
import { nowInstant } from "@langwatch/time";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";

import { renderWithInsightHost } from "../../../testing.tsx";
import InsightsScreen from "../insights.screen.tsx";
import {
  actionsOn,
  CARD,
  card,
  folderRail,
  held,
  NOW,
  project,
} from "./insight-feed-card.fixture.tsx";

const DAY_MS = 86_400_000;
const WEEK_MS = 7 * DAY_MS;

async function postpone({ title, words }: { title: string; words: string }) {
  await userEvent.click((await card(title)).getByRole("button", { name: "Postpone" }));
  await userEvent.click(await screen.findByRole("menuitem", { name: words }));
}

describe("given an insight in the owner's Inbox", () => {
  describe("when they click Done on the card", () => {
    /** @scenario "Done moves the card to Archived" */
    it("archives it and lists it in their Archived folder", async () => {
      const { answer, callsTo } = project({ entries: [CARD] });
      renderWithInsightHost({ element: <InsightsScreen />, host: actionsOn(), answer });

      await userEvent.click((await card()).getByRole("button", { name: "Done" }));

      expect(await screen.findByText(/Inbox zero/)).toBeInTheDocument();
      await waitFor(() => expect(callsTo("insights.archive")).toHaveLength(1));
      expect(callsTo("insights.archive")[0]?.input).toEqual({
        projectId: "project-1",
        insightId: "insight-1",
      });
      await userEvent.click(folderRail().getByRole("button", { name: /Archived/ }));
      expect(await card()).toBeTruthy();
    });
  });

  describe("when they postpone it for 3 days", () => {
    it("sends 3 days, and the card waits in Postponed with the day it comes back", async () => {
      const { answer, callsTo } = project({ entries: [CARD] });
      renderWithInsightHost({ element: <InsightsScreen />, host: actionsOn(), answer });

      await postpone({ title: CARD.title, words: "For 3 days" });

      expect(await screen.findByText(/Inbox zero/)).toBeInTheDocument();
      await waitFor(() => expect(callsTo("insights.postpone")).toHaveLength(1));
      expect(callsTo("insights.postpone")[0]?.input).toEqual({
        projectId: "project-1",
        insightId: "insight-1",
        days: 3,
      });
      await userEvent.click(folderRail().getByRole("button", { name: /Postponed/ }));
      expect((await card()).getByText(/Back in your Inbox/)).toBeInTheDocument();
    });
  });

  describe("when they write a comment and then send or cancel it", () => {
    let callsTo: ReturnType<typeof project>["callsTo"];
    let row: Awaited<ReturnType<typeof card>>;

    beforeEach(async () => {
      const server = project({ entries: [CARD] });
      callsTo = server.callsTo;
      renderWithInsightHost({
        element: <InsightsScreen />,
        host: actionsOn(),
        answer: server.answer,
      });
      row = await card();
      await userEvent.click(row.getByRole("button", { name: "Comment" }));
      await userEvent.type(row.getByRole("textbox", { name: "Comment to Langy" }), "Why now?");
    });

    it("sends the text with a click id, closes the box and says it was sent", async () => {
      await userEvent.click(row.getByRole("button", { name: "Send to Langy" }));

      expect(await row.findByText("Sent to Langy")).toBeInTheDocument();
      expect(row.queryByRole("textbox", { name: "Comment to Langy" })).not.toBeInTheDocument();
      expect(row.getByRole("button", { name: "Comment" })).toHaveFocus();
      expect(callsTo("insights.comment")[0]?.input).toEqual({
        projectId: "project-1",
        insightId: "insight-1",
        clickId: expect.stringMatching(INSIGHT_CLICK_ID_PATTERN),
        text: "Why now?",
      });
    });

    it("closes the box on Cancel without sending, and puts focus back on Comment", async () => {
      await userEvent.click(row.getByRole("button", { name: "Cancel" }));

      expect(row.queryByRole("textbox", { name: "Comment to Langy" })).not.toBeInTheDocument();
      expect(row.getByRole("button", { name: "Comment" })).toHaveFocus();
      expect(callsTo("insights.comment")).toHaveLength(0);
    });
  });

  describe("when they send a comment and Langy has not answered yet", () => {
    /** @scenario "The comment box holds its comment until Langy has it" */
    it("holds the box and its Cancel, so the answer closes only the comment it carried", async () => {
      const answered = held();
      const { answer } = project({
        entries: [CARD],
        answers: { "insights.comment": [answered.answer] },
      });
      renderWithInsightHost({ element: <InsightsScreen />, host: actionsOn(), answer });
      const row = await card();

      await userEvent.click(row.getByRole("button", { name: "Comment" }));
      const box = row.getByRole("textbox", { name: "Comment to Langy" });
      await userEvent.type(box, "Why now?");
      await userEvent.click(row.getByRole("button", { name: "Send to Langy" }));

      await waitFor(() => expect(box).toHaveAttribute("readonly"));
      expect(row.getByRole("button", { name: "Cancel" })).toBeDisabled();
      expect(row.getByRole("button", { name: "Comment" })).toBeDisabled();
      await userEvent.type(box, " And why here?");
      expect(box).toHaveValue("Why now?");

      answered.resolve({ status: "started", turnId: "turn-2", conversationId: "c-1" });

      expect(await row.findByText("Sent to Langy")).toBeInTheDocument();
      expect(row.queryByRole("textbox", { name: "Comment to Langy" })).not.toBeInTheDocument();
    });
  });
});

describe("given an insight Langy did not write, so no conversation stands behind it", () => {
  describe("when the owner sends a comment", () => {
    /** @scenario "A comment that has no conversation to go to is refused on the card" */
    it("says on the card why it was not sent and what to do, and keeps the text", async () => {
      const { answer } = project({
        entries: [CARD],
        answers: {
          "insights.comment": [
            () => Promise.reject(new UiProcedureRefusal("insight_conversation_missing", 409)),
          ],
        },
      });
      const { host } = renderWithInsightHost({
        element: <InsightsScreen />,
        host: actionsOn(),
        answer,
      });
      const row = await card();
      await userEvent.click(row.getByRole("button", { name: "Comment" }));
      const box = row.getByRole("textbox", { name: "Comment to Langy" });
      await userEvent.type(box, "Why now?");

      await userEvent.click(row.getByRole("button", { name: "Send to Langy" }));

      expect(await row.findByText("This can't be sent to Langy from here")).toBeInTheDocument();
      expect(row.getByText(/This insight has no Langy conversation to add to/)).toBeInTheDocument();
      expect(row.getByText(/Open Langy and ask about it/)).toBeInTheDocument();
      expect(box).toHaveValue("Why now?");
      expect(host.failures).toEqual([]);
    });
  });
});

describe("given two cards in the Inbox", () => {
  const OTHER = { ...CARD, id: "insight-2", title: "Refunds stalled" };

  describe("when the owner postpones both and the first answer fails after the second lands", () => {
    /** @scenario "Each quick click on a card gets its own answer" */
    it("brings the first card back with its failure, and keeps the second postponed", async () => {
      const first = held();
      const server = project({
        entries: [CARD, OTHER],
        answers: { "insights.postpone": [first.answer] },
      });
      const { host } = renderWithInsightHost({
        element: <InsightsScreen />,
        host: actionsOn(),
        answer: server.answer,
      });

      await postpone({ title: CARD.title, words: "For 3 days" });
      await waitFor(() => expect(server.callsTo("insights.postpone")).toHaveLength(1));
      await postpone({ title: OTHER.title, words: "For a week" });
      await waitFor(() =>
        expect(host.successes).toEqual([{ title: expect.stringMatching(/^Postponed\./) }]),
      );
      server.renew([CARD, { ...OTHER, postponedUntil: NOW + WEEK_MS }]);
      first.reject(new UiProcedureRefusal("internal_error", 500));

      await waitFor(() =>
        expect(host.failures.map((failure) => failure.fallbackTitle)).toEqual([
          "Couldn't postpone this insight",
        ]),
      );
      expect(await card()).toBeTruthy();
      expect(screen.queryByRole("article", { name: OTHER.title })).not.toBeInTheDocument();
    });
  });
});

describe("given an insight postponed until a moment from now", () => {
  describe("when its date passes while the owner has the page open", () => {
    /** @scenario "A postponed card comes back to the open Inbox on its date" */
    it("moves the card back to the Inbox at that moment, without reading the inbox again", async () => {
      const comesBackAt = nowInstant().epochMilliseconds + 1_500;
      const { answer, callsTo } = project({ entries: [{ ...CARD, postponedUntil: comesBackAt }] });
      renderWithInsightHost({ element: <InsightsScreen />, host: actionsOn(), answer });

      expect(await screen.findByText(/Inbox zero/)).toBeInTheDocument();
      const reads = callsTo("insights.getAll").length;

      expect(
        await screen.findByRole("article", { name: CARD.title }, { timeout: 5_000 }),
      ).toBeInTheDocument();
      expect(nowInstant().epochMilliseconds).toBeGreaterThanOrEqual(comesBackAt);
      expect(callsTo("insights.getAll")).toHaveLength(reads);
    });
  });
});

describe("given an insight back from its postponement and past its validity", () => {
  describe("when the owner opens their insights", () => {
    /** @scenario "A returned card's header says neither that it expired nor how many days are left" */
    it("shows the card in the Inbox, with no Expired and no days left", async () => {
      const returned = { ...CARD, filedAt: NOW - 10 * DAY_MS, postponedUntil: NOW - DAY_MS };
      const { answer } = project({ entries: [returned] });
      renderWithInsightHost({ element: <InsightsScreen />, host: actionsOn(), answer });

      const row = await card();
      expect(row.queryByText(/Expired/)).not.toBeInTheDocument();
      expect(row.queryByText(/days? left/)).not.toBeInTheDocument();
    });
  });
});

describe("given an insight in the owner's Inbox, as a feed card", () => {
  describe("when the owner opens their insights", () => {
    /** @scenario "The fixed row is icons named by their tooltips, right-aligned like a feed card" */
    it("shows Comment and Postpone as icons named by tooltips, and Done in words", async () => {
      renderWithInsightHost({
        element: <InsightsScreen />,
        host: actionsOn(),
        answer: project({ entries: [CARD] }).answer,
      });
      const row = await card();

      for (const name of ["Comment", "Postpone"]) {
        expect(row.getByRole("button", { name })).toHaveTextContent(/^$/);
      }
      expect(row.getByRole("button", { name: "Done" })).toHaveTextContent("Done");
      for (const name of ["Comment", "Postpone"]) {
        await userEvent.hover(row.getByRole("button", { name }));
        expect(await screen.findByRole("tooltip")).toHaveTextContent(name);
        await userEvent.unhover(row.getByRole("button", { name }));
        await waitFor(() => expect(screen.queryByRole("tooltip")).not.toBeInTheDocument());
      }
    });
  });

  describe("when the card is in the Archived folder", () => {
    /** @scenario "The fixed row is icons named by their tooltips, right-aligned like a feed card" */
    it("offers Comment and Restore in the same style, and no Postpone or Done", async () => {
      renderWithInsightHost({
        element: <InsightsScreen />,
        host: actionsOn(),
        answer: project({ entries: [{ ...CARD, archivedAt: NOW }] }).answer,
      });
      await screen.findByRole("navigation", { name: "Insight folders" });
      await userEvent.click(folderRail().getByRole("button", { name: /Archived/ }));
      const row = await card();

      expect(row.getByRole("button", { name: "Comment" })).toHaveTextContent(/^$/);
      expect(row.getByRole("button", { name: "Restore" })).toHaveTextContent("Restore");
      for (const name of ["Postpone", "Done", "Edit draft"]) {
        expect(row.queryByRole("button", { name })).not.toBeInTheDocument();
      }
    });
  });
});
