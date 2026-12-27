/**
 * @vitest-environment jsdom
 * The Insights page's Team feed over the real tRPC hooks: the Mine / Team switch, the Team mark,
 * who acted, and why a team card holds its buttons while presses cannot run as the team.
 * @see modules/insight/specs/insight-team-feed.feature
 */

import { UiProcedureRefusal } from "@langwatch/browser/testing-transport";
import type { InsightEntry, InsightReaction, InsightReactions } from "@langwatch/insight-contract";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { flushReads, renderWithInsightHost, StubInsightHost } from "../../../testing.tsx";
import InsightsScreen from "../insights.screen.tsx";
import {
  actionsOn,
  CARD,
  card,
  FIX_IT,
  folderRail,
  held,
  NOW,
  project,
} from "./insight-feed-card.fixture.tsx";

const TEAM_CARD: InsightEntry = {
  ...CARD,
  id: "team-1",
  title: "Support answers got slower",
  audience: "team",
  ownerUserId: null,
  filedVia: "run",
};

const READ_ONLY = "Read-only access";
const TEAM_TURN_UNAVAILABLE = "Available when Langy can work as the team";

/** Member C holds `analytics:view` and may not talk to Langy, so presses nothing. */
const memberC = () => actionsOn(["analytics:view"]);
/** Member A may press, once a team turn can answer. */
const memberA = () => actionsOn();

function reaction(overrides: Partial<InsightReaction> & { userId: string }): InsightReaction {
  return {
    openedAt: NOW,
    reaction: null,
    reactedAt: null,
    postponedUntil: null,
    actedAt: null,
    actionKind: null,
    actionId: null,
    ...overrides,
  };
}

function renderTeamFeed({
  host,
  team = [TEAM_CARD],
  reactions = [],
}: {
  host: StubInsightHost;
  team?: InsightEntry[];
  reactions?: InsightReactions[];
}) {
  const server = project({ entries: [], team, reactions });
  const rendered = renderWithInsightHost({
    element: <InsightsScreen />,
    host,
    answer: server.answer,
  });
  return { ...rendered, callsTo: server.callsTo };
}

async function openTeamFeed() {
  await userEvent.click(await screen.findByRole("radio", { name: "Team" }));
}

describe("given member A's personal insight and a team insight in the project", () => {
  describe("when member A switches the Insights page from Mine to Team", () => {
    /** @scenario "The Team switch shows the project's team insights with a Team mark" */
    it("shows the team insight with a Team mark, not the personal one, and the team line", async () => {
      renderWithInsightHost({
        element: <InsightsScreen />,
        host: memberA(),
        answer: project({ entries: [CARD], team: [TEAM_CARD] }).answer,
      });
      expect(await card(CARD.title)).toBeTruthy();
      expect(screen.getByText("Only you see your insights.")).toBeInTheDocument();

      await openTeamFeed();

      const row = await card(TEAM_CARD.title);
      expect(row.getByText("Team")).toBeInTheDocument();
      expect(screen.queryByRole("article", { name: CARD.title })).not.toBeInTheDocument();
      expect(
        screen.getByText(
          "Everyone on the project's team sees these insights. Done and postponed stay yours.",
        ),
      ).toBeInTheDocument();
      expect(screen.queryByText("Only you see your insights.")).not.toBeInTheDocument();
    });
  });
});

describe("given member A switched the Insights page to Team", () => {
  const at = (query: Readonly<Record<string, string>>) =>
    new StubInsightHost({ actionsEnabled: true, query });

  async function onTeam() {
    const rendered = renderWithInsightHost({
      element: <InsightsScreen />,
      host: at({}),
      answer: project({ entries: [CARD], team: [TEAM_CARD] }).answer,
    });
    await openTeamFeed();
    await card(TEAM_CARD.title);
    expect(rendered.host.query().feed).toBe("team");
    return rendered;
  }

  describe("when they choose Insights in the side menu", () => {
    /** @scenario "Opening Insights from the side menu while on Team shows the personal feed" */
    it("shows their personal feed", async () => {
      const { swapHost } = await onTeam();

      swapHost(at({}));

      expect(await card(CARD.title)).toBeTruthy();
      expect(screen.queryByRole("article", { name: TEAM_CARD.title })).not.toBeInTheDocument();
      expect(screen.getByRole("radio", { name: "Mine" })).toBeChecked();
    });
  });

  describe("when they then press the browser's back button", () => {
    /** @scenario "The browser's back button brings back the feed its address names" */
    it("shows the Team feed again", async () => {
      const { swapHost } = await onTeam();
      swapHost(at({}));
      await card(CARD.title);

      swapHost(at({ feed: "team" }));

      expect(await card(TEAM_CARD.title)).toBeTruthy();
      expect(screen.queryByRole("article", { name: CARD.title })).not.toBeInTheDocument();
      expect(screen.getByRole("radio", { name: "Team" })).toBeChecked();
    });
  });
});

describe("given an insight whose seen write was refused", () => {
  describe("when the reader switches from Mine to Team and back", () => {
    /** @scenario "Changing feed does not send a refused seen write again" */
    it("sends its seen write no second time", async () => {
      const refused = () => Promise.reject(new UiProcedureRefusal("BAD_REQUEST", 400));
      const server = project({
        entries: [{ ...CARD, seenAt: null }],
        team: [{ ...TEAM_CARD, seenAt: NOW }],
        answers: { "insights.markSeen": [refused, refused] },
      });
      renderWithInsightHost({
        element: <InsightsScreen />,
        host: memberA(),
        answer: server.answer,
      });
      // The second read is the refusal's reload, which shows the card unseen again.
      await waitFor(() => expect(server.callsTo("insights.getAll")).toHaveLength(2));

      await openTeamFeed();
      await card(TEAM_CARD.title);
      await userEvent.click(screen.getByRole("radio", { name: "Mine" }));
      await card(CARD.title);
      await flushReads();

      expect(server.callsTo("insights.markSeen")).toHaveLength(1);
    });
  });
});

describe("given a personal project whose address asks for the Team feed", () => {
  describe("when its owner opens the Insights page", () => {
    /** @scenario "A personal project shows the personal feed only" */
    it("shows their own insights with no switch, and never reads the Team feed", async () => {
      const server = project({ entries: [CARD], team: [TEAM_CARD] });
      renderWithInsightHost({
        element: <InsightsScreen />,
        host: new StubInsightHost({
          actionsEnabled: true,
          project: { id: "project-1", slug: "acme", isPersonal: true },
          query: { feed: "team" },
        }),
        answer: server.answer,
      });

      expect(await card(CARD.title)).toBeTruthy();
      expect(screen.queryByRole("radio", { name: "Team" })).not.toBeInTheDocument();
      expect(screen.getByText("Only you see your insights.")).toBeInTheDocument();
      await flushReads();
      expect(server.callsTo("insights.getTeam")).toEqual([]);
    });
  });
});

describe("given a team insight that members A and B pressed an action on and member C only opened", () => {
  describe("when member C opens the Team feed", () => {
    /** @scenario "A team card says how many people acted on it" */
    it('says "Acted on by 2 people"', async () => {
      const pressed = { actedAt: NOW, actionKind: "action", actionId: FIX_IT.id } as const;
      renderTeamFeed({
        host: memberC(),
        reactions: [
          {
            insightId: TEAM_CARD.id,
            members: [
              reaction({ userId: "member-a", ...pressed }),
              reaction({ userId: "member-b", ...pressed }),
              reaction({ userId: "member-c" }),
            ],
          },
        ],
      });

      await openTeamFeed();

      expect(await (await card(TEAM_CARD.title)).findByText("Acted on by 2 people")).toBeVisible();
    });
  });
});

describe("given two team cards, one of which a member acted on", () => {
  describe("when the other leaves the feed and the reactions read for the shorter list is pending", () => {
    /** @scenario "A team card keeps its acted line while a changed list loads" */
    it('still says "Acted on by 1 person" on the card that stays', async () => {
      const leaving: InsightEntry = { ...TEAM_CARD, id: "team-2", title: "Refunds doubled" };
      const acted = reaction({ userId: "member-a", actedAt: NOW, actionKind: "comment" });
      const server = project({
        entries: [],
        reactions: [{ insightId: TEAM_CARD.id, members: [acted] }],
      });
      const secondRead = held();
      let team = [TEAM_CARD, leaving];
      let secondReads = 0;
      const { readHint } = renderWithInsightHost({
        element: <InsightsScreen />,
        host: memberC(),
        answer: (call) => {
          if (call.path === "insights.getTeam") return Promise.resolve(team);
          const { insightIds } = call.input as { insightIds?: string[] };
          if (call.path === "insights.getReactions" && insightIds?.length === 1) {
            secondReads += 1;
            return secondRead.answer();
          }
          return server.answer(call);
        },
      });
      await openTeamFeed();
      await (await card(TEAM_CARD.title)).findByText("Acted on by 1 person");

      team = [TEAM_CARD];
      await readHint();
      await waitFor(() => expect(secondReads).toBe(1));

      expect(screen.queryByRole("article", { name: leaving.title })).not.toBeInTheDocument();
      expect((await card(TEAM_CARD.title)).getByText("Acted on by 1 person")).toBeVisible();
    });
  });
});

describe("given a team insight's card in the Team feed", () => {
  describe('when a member chooses "Copy directions for your agent" in its menu', () => {
    /** @scenario "A team card's directions say the insight is the team's" */
    it("copies directions that call it the team's and still ask for the person's own key", async () => {
      const { host } = renderTeamFeed({ host: memberC() });

      await openTeamFeed();
      await userEvent.click(
        (await card(TEAM_CARD.title)).getByRole("button", {
          name: `More for "${TEAM_CARD.title}"`,
        }),
      );
      await userEvent.click(
        await screen.findByRole("menuitem", { name: "Copy directions for your agent" }),
      );

      await waitFor(() => expect(host.clipboard).toHaveLength(1));
      expect(host.clipboard[0]).toContain(
        "This insight belongs to the project's team, not to one person. " +
          "Reading it still needs an API key I created for myself",
      );
    });
  });
});

describe("given a project with no team insights", () => {
  describe("when member A opens the Team feed", () => {
    /** @scenario "An empty Team feed says where team insights come from" */
    it("says where team insights come from, beside the folders", async () => {
      renderTeamFeed({ host: memberA(), team: [] });

      await openTeamFeed();

      expect(
        await screen.findByText(
          "No team insights yet. They come from this project's team schedule.",
        ),
      ).toBeInTheDocument();
      expect(folderRail().getByRole("button", { name: /Inbox/ })).toBeInTheDocument();
    });
  });
});

describe("given a team insight that member A marked done", () => {
  describe("when member A opens Archived in the Team feed", () => {
    /** @scenario "A team insight a member archived says so in their own Archived folder" */
    it('says "You archived this" and offers Restore', async () => {
      renderTeamFeed({ host: memberA(), team: [{ ...TEAM_CARD, archivedAt: NOW }] });

      await openTeamFeed();
      await screen.findByRole("navigation", { name: "Insight folders" });
      await userEvent.click(folderRail().getByRole("button", { name: /Archived/ }));

      const row = await card(TEAM_CARD.title);
      expect(row.getByText("You archived this")).toBeVisible();
      expect(row.getByRole("button", { name: "Restore" })).toBeEnabled();
    });
  });
});

describe("given a team insight with the action Fix it", () => {
  describe("when member C, who is not on the team, opens the Team feed", () => {
    /** @scenario "A member who is not on the team sees the buttons disabled with Read-only access" */
    it("disables Fix it, Not needed and Comment, and hovering one shows Read-only access", async () => {
      renderTeamFeed({ host: memberC() });

      await openTeamFeed();

      const row = await card(TEAM_CARD.title);
      for (const name of ["Fix it", "Not needed", "Comment"]) {
        expect(row.getByRole("button", { name })).toHaveAttribute("aria-disabled", "true");
      }
      await userEvent.hover(
        row.getByRole("button", { name: "Fix it" }).parentElement as HTMLElement,
      );
      expect(await screen.findByRole("tooltip")).toHaveTextContent(READ_ONLY);
    });
  });
});

describe("given the team-actor turn has not landed in Langy", () => {
  describe("when member A opens the Team feed and presses Fix it and Comment", () => {
    /** @scenario "Team-card buttons are disabled while the team turn is unavailable" */
    it("holds both with why, leaves Not needed on, and sends nothing", async () => {
      const { callsTo } = renderTeamFeed({ host: memberA() });

      await openTeamFeed();

      const row = await card(TEAM_CARD.title);
      const fixIt = row.getByRole("button", { name: "Fix it" });
      const comment = row.getByRole("button", { name: "Comment" });
      expect(fixIt).toHaveAttribute("aria-disabled", "true");
      expect(comment).toHaveAttribute("aria-disabled", "true");
      const notNeeded = row.getByRole("button", { name: "Not needed" });
      expect(notNeeded).toBeEnabled();
      expect(notNeeded).not.toHaveAttribute("aria-disabled");
      expect(row.queryByRole("button", { name: "Edit draft" })).not.toBeInTheDocument();

      fireEvent.click(fixIt);
      fireEvent.click(comment);
      await userEvent.hover(fixIt.parentElement as HTMLElement);

      expect(await screen.findByRole("tooltip")).toHaveTextContent(TEAM_TURN_UNAVAILABLE);
      expect(comment).toHaveAttribute("aria-expanded", "false");
      await flushReads();
      expect(callsTo("insights.runAction")).toEqual([]);
      expect(callsTo("insights.comment")).toEqual([]);
    });
  });

  describe("when member A tabs to Fix it and Comment and presses each", () => {
    /** @scenario "A disabled button on a team card says why to a keyboard and a screen reader" */
    it("focuses each, describes it with the reason, and does nothing", async () => {
      const { callsTo } = renderTeamFeed({ host: memberA() });
      await openTeamFeed();
      const row = await card(TEAM_CARD.title);

      // Tabbed back into from the button after it: one step proves each is in the tab order.
      for (const { name, next } of [
        { name: "Fix it", next: "Not needed" },
        { name: "Comment", next: "Postpone" },
      ]) {
        const button = row.getByRole("button", { name });
        act(() => row.getByRole("button", { name: next }).focus());
        await userEvent.tab({ shift: true });

        expect(button).toHaveFocus();
        expect(button).toHaveAccessibleDescription(expect.stringContaining(TEAM_TURN_UNAVAILABLE));
        await userEvent.keyboard("{Enter}");
        await userEvent.click(button);
      }

      expect(row.queryByRole("textbox", { name: "Comment to Langy" })).not.toBeInTheDocument();
      await flushReads();
      expect(callsTo("insights.runAction")).toEqual([]);
      expect(callsTo("insights.comment")).toEqual([]);
    });
  });
});

describe("given a team insight", () => {
  describe("when member A clicks Chat about it on its card", () => {
    /** @scenario "Ask Langy on a team card opens a private draft in the clicker's own panel" */
    it("opens member A's own Langy panel with a draft about it, and posts and records nothing", async () => {
      const { host, callsTo } = renderTeamFeed({ host: memberA() });

      await openTeamFeed();
      await userEvent.click(
        (await card(TEAM_CARD.title)).getByRole("button", {
          name: `More for "${TEAM_CARD.title}"`,
        }),
      );
      await userEvent.click(await screen.findByRole("menuitem", { name: "Chat about it" }));

      expect(host.langyAsks).toEqual([
        { draft: `Follow up on the insight "${TEAM_CARD.title}": ` },
      ]);
      await flushReads();
      expect(callsTo("insights.runAction")).toEqual([]);
      expect(callsTo("insights.comment")).toEqual([]);
    });
  });
});
