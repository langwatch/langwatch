/**
 * @vitest-environment jsdom
 * The Insights page with `release_insight_actions` on and off, over the real tRPC hooks: what a
 * card shows, what each of its buttons sends, and what the card says back.
 * @see modules/insight/specs/insight-feed-card-actions.feature
 */

import type { UiLend } from "@langwatch/browser-host/declarations";
import { type UiProcedureCall, UiProcedureRefusal } from "@langwatch/browser/testing-transport";
import { INSIGHT_CLICK_ID_PATTERN, type InsightEntry } from "@langwatch/insight-contract";
import { nowInstant } from "@langwatch/time";
import { type AgentActionsMenuProps, AgentActionsMenuToken } from "@langwatch/trace-client";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { insightAgentDirections } from "../../../model/insight-agent-directions.ts";
import {
  flushReads,
  insightEntry,
  renderWithInsightHost,
  StubInsightHost,
} from "../../../testing.tsx";
import InsightsScreen from "../insights.screen.tsx";

const NOW = nowInstant().epochMilliseconds;
const FIX_IT = { id: "a_0123456789", label: "Fix it", prompt: "Roll back the gateway change." };
const NOT_NEEDED = { id: "a_abcdef0123", label: "Not needed", prompt: "" };
const DRAFT = {
  body: "Hi team, refunds now link to the 2026 policy page.",
  header: "To: the support team / Re: refund policy",
};

/** A card with both of Langy's actions, a draft and a board, two days from Stale. */
const CARD = insightEntry({
  id: "insight-1",
  title: "Checkout errors doubled",
  body: "Checkout errors doubled overnight.",
  board: { id: "board-1", name: "Checkout health", widget: null },
  validDays: 2,
  seenAt: NOW,
  actions: [FIX_IT, NOT_NEEDED],
  draft: DRAFT,
});

/** The run reply a busy Langy gives the first click, then whatever the test hands it. */
type RunAnswer = () => Promise<unknown>;

const SENT = () =>
  Promise.resolve({ outcome: "sent", status: "started", turnId: "turn-1", conversationId: "c-1" });

/** Answers the inbox read and every card write, keeping each call for the test. */
function project({
  entries,
  runAnswers = [],
}: {
  entries: InsightEntry[];
  runAnswers?: RunAnswer[];
}) {
  const calls: UiProcedureCall[] = [];
  const pending = [...runAnswers];
  const answer = (call: UiProcedureCall) => {
    calls.push(call);
    if (call.path === "insights.getAll") return Promise.resolve(entries);
    if (call.path === "insights.runAction") {
      const next = pending.shift();
      return next ? next() : Promise.resolve({ outcome: "dismissed" });
    }
    if (call.path === "insights.comment") {
      return Promise.resolve({ status: "started", turnId: "turn-2", conversationId: "c-1" });
    }
    if (
      ["insights.markSeen", "insights.archive", "insights.keep", "insights.postpone"].includes(
        call.path,
      )
    ) {
      return Promise.resolve(null);
    }
    return Promise.reject(new Error(`No test answer for ${call.path}`));
  };
  return { answer, callsTo: (path: string) => calls.filter((call) => call.path === path) };
}

/** Prints what the page hands trace's agent menu, so a test reads the directions it copies. */
const TRACE_LENDS: readonly UiLend[] = [
  {
    token: AgentActionsMenuToken,
    load: async () => ({
      default: (props: AgentActionsMenuProps) => (
        <span data-testid="agent-menu">{JSON.stringify(props)}</span>
      ),
    }),
  },
];

function actionsOn(permissions: readonly string[] = ["analytics:view", "langy:create"]) {
  return new StubInsightHost({ actionsEnabled: true, permissions });
}

async function card(title = CARD.title) {
  return within(await screen.findByRole("article", { name: title }));
}

/** A button's name as a reader hears it: an icon button's label, else its words. */
function nameOf(button: HTMLElement) {
  return button.getAttribute("aria-label") ?? button.textContent?.trim();
}

/** The runAction inputs sent so far, as the test transport received them. */
function runInputs(calls: UiProcedureCall[]) {
  return calls.map((call) => call.input as Record<string, unknown>);
}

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
      expect(
        within(screen.getByRole("navigation", { name: "Insight folders" })).queryByRole("button", {
          name: /Postponed/,
        }),
      ).not.toBeInTheDocument();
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
        "Edit",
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
      const { answer, callsTo } = project({ entries: [CARD], runAnswers: [SENT] });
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
        expect(row.getByRole("button", { name })).toBeDisabled();
      }
      for (const name of ["Postpone", "Done"]) {
        expect(row.getByRole("button", { name })).toBeEnabled();
      }
    });
  });
});

describe("given the action route answers insight_langy_busy", () => {
  describe("when the owner clicks Fix it on the card", () => {
    /** @scenario "The card says Langy is busy and lets the person try again" */
    it("shows Langy is busy, and a second click sends again with a new click id", async () => {
      const { answer, callsTo } = project({
        entries: [CARD],
        runAnswers: [
          () => Promise.reject(new UiProcedureRefusal("insight_langy_busy", 409)),
          () =>
            Promise.resolve({
              outcome: "sent",
              status: "queued",
              turnId: "turn-1",
              conversationId: "c-1",
            }),
        ],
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
        runAnswers: [
          () => Promise.reject(new UiProcedureRefusal("insight_langy_unavailable", 503)),
        ],
      });
      renderWithInsightHost({ element: <InsightsScreen />, host: actionsOn(), answer });
      const row = await card();

      await userEvent.click(row.getByRole("button", { name: "Fix it" }));

      expect(await row.findByText("Sending to Langy isn't available yet")).toBeInTheDocument();
      expect(row.getByText(/Nothing was sent/)).toBeInTheDocument();
    });
  });
});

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
      const folders = within(screen.getByRole("navigation", { name: "Insight folders" }));
      await userEvent.click(folders.getByRole("button", { name: /Archived/ }));
      expect(await card()).toBeTruthy();
    });
  });

  describe("when they postpone it for 3 days", () => {
    it("sends 3 days, and the card waits in Postponed with the day it comes back", async () => {
      const { answer, callsTo } = project({ entries: [CARD] });
      renderWithInsightHost({ element: <InsightsScreen />, host: actionsOn(), answer });

      await userEvent.click((await card()).getByRole("button", { name: "Postpone" }));
      await userEvent.click(await screen.findByRole("menuitem", { name: "For 3 days" }));

      expect(await screen.findByText(/Inbox zero/)).toBeInTheDocument();
      await waitFor(() => expect(callsTo("insights.postpone")).toHaveLength(1));
      expect(callsTo("insights.postpone")[0]?.input).toEqual({
        projectId: "project-1",
        insightId: "insight-1",
        days: 3,
      });
      const folders = within(screen.getByRole("navigation", { name: "Insight folders" }));
      await userEvent.click(folders.getByRole("button", { name: /Postponed/ }));
      expect((await card()).getByText(/Back in your Inbox/)).toBeInTheDocument();
    });
  });

  describe("when they write a comment and send it", () => {
    it("sends the text with a click id, closes the box and says it was sent", async () => {
      const { answer, callsTo } = project({ entries: [CARD] });
      renderWithInsightHost({ element: <InsightsScreen />, host: actionsOn(), answer });
      const row = await card();

      await userEvent.click(row.getByRole("button", { name: "Comment" }));
      await userEvent.type(row.getByRole("textbox", { name: "Comment to Langy" }), "Why now?");
      await userEvent.click(row.getByRole("button", { name: "Send to Langy" }));

      expect(await row.findByText("Sent to Langy")).toBeInTheDocument();
      expect(row.queryByRole("textbox", { name: "Comment to Langy" })).not.toBeInTheDocument();
      expect(callsTo("insights.comment")[0]?.input).toEqual({
        projectId: "project-1",
        insightId: "insight-1",
        clickId: expect.stringMatching(INSIGHT_CLICK_ID_PATTERN),
        text: "Why now?",
      });
    });
  });
});

describe("given an insight in the owner's Inbox, as a feed card", () => {
  describe("when the owner opens their insights", () => {
    /** @scenario "The fixed row is icons named by their tooltips, right-aligned like a feed card" */
    it("shows Comment and Postpone as named icons and Done with its word, each with its tooltip", async () => {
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
      for (const name of ["Comment", "Postpone", "Done"]) {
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
      const folders = within(await screen.findByRole("navigation", { name: "Insight folders" }));
      await userEvent.click(folders.getByRole("button", { name: /Archived/ }));
      const row = await card();

      expect(row.getByRole("button", { name: "Comment" })).toHaveTextContent(/^$/);
      expect(row.getByRole("button", { name: "Restore" })).toHaveTextContent("Restore");
      for (const name of ["Postpone", "Done", "Edit"]) {
        expect(row.queryByRole("button", { name })).not.toBeInTheDocument();
      }
    });
  });
});

describe("given an insight with a draft shows Fix it", () => {
  const EDITED = "Hi team, refunds link to the new policy page from today.";

  describe("when the owner edits the draft, saves and clicks Fix it", () => {
    /** @scenario "The card's draft is edited in place and the edit is sent with the click" */
    it("shows the edited text under the same header and sends it beside the ids", async () => {
      const { answer, callsTo } = project({ entries: [CARD], runAnswers: [SENT] });
      renderWithInsightHost({ element: <InsightsScreen />, host: actionsOn(), answer });
      const row = await card();

      await userEvent.click(row.getByRole("button", { name: "Edit" }));
      const editor = row.getByRole("textbox", { name: "Draft text" });
      expect(editor).toHaveValue(DRAFT.body);
      await userEvent.clear(editor);
      await userEvent.type(editor, EDITED);
      await userEvent.click(row.getByRole("button", { name: "Save" }));

      const draft = within(row.getByRole("figure", { name: "Draft" }));
      expect(draft.getByText(DRAFT.header)).toBeInTheDocument();
      expect(draft.getByText(EDITED)).toBeInTheDocument();
      expect(draft.queryByText(DRAFT.body)).not.toBeInTheDocument();
      expect(
        within(row.getByRole("figure", { name: "What Langy will be asked" })).getByText(
          FIX_IT.prompt,
        ),
      ).toBeVisible();

      await userEvent.click(row.getByRole("button", { name: "Fix it" }));

      expect(await row.findByText("Sent to Langy")).toBeInTheDocument();
      expect(runInputs(callsTo("insights.runAction"))).toEqual([
        {
          projectId: "project-1",
          insightId: "insight-1",
          actionId: FIX_IT.id,
          clickId: expect.stringMatching(INSIGHT_CLICK_ID_PATTERN),
          editedDraft: EDITED,
        },
      ]);
    });
  });

  describe("when the owner changes the text and clicks Cancel", () => {
    /** @scenario "Cancel drops an edit in progress" */
    it("shows the draft as it was, and Fix it sends no edited draft", async () => {
      const { answer, callsTo } = project({ entries: [CARD], runAnswers: [SENT] });
      renderWithInsightHost({ element: <InsightsScreen />, host: actionsOn(), answer });
      const row = await card();

      await userEvent.click(row.getByRole("button", { name: "Edit" }));
      const editor = row.getByRole("textbox", { name: "Draft text" });
      await userEvent.clear(editor);
      await userEvent.type(editor, EDITED);
      await userEvent.click(row.getByRole("button", { name: "Cancel" }));

      expect(row.queryByRole("textbox", { name: "Draft text" })).not.toBeInTheDocument();
      const draft = within(row.getByRole("figure", { name: "Draft" }));
      expect(draft.getByText(DRAFT.body)).toBeInTheDocument();
      expect(draft.queryByText(EDITED)).not.toBeInTheDocument();

      await userEvent.click(row.getByRole("button", { name: "Fix it" }));

      expect(await row.findByText("Sent to Langy")).toBeInTheDocument();
      const [run] = runInputs(callsTo("insights.runAction"));
      expect(run).toMatchObject({ actionId: FIX_IT.id });
      expect(run).not.toHaveProperty("editedDraft");
    });
  });

  describe("when the owner opens the draft editor and then saves", () => {
    /** @scenario "Langy's actions wait while the draft is being edited" */
    it("holds Fix it with a hint while the editor is open, leaves Not needed, then sends the edit", async () => {
      const { answer, callsTo } = project({ entries: [CARD], runAnswers: [SENT] });
      renderWithInsightHost({ element: <InsightsScreen />, host: actionsOn(), answer });
      const row = await card();

      await userEvent.click(row.getByRole("button", { name: "Edit" }));
      const fixIt = row.getByRole("button", { name: "Fix it" });
      expect(fixIt).toBeDisabled();
      const hint = row.getByText("Save or cancel your edit first");
      expect(hint).toBeVisible();
      expect(fixIt).toHaveAccessibleDescription(expect.stringContaining(hint.textContent ?? ""));
      expect(row.getByRole("button", { name: "Not needed" })).toBeEnabled();

      const editor = row.getByRole("textbox", { name: "Draft text" });
      await userEvent.clear(editor);
      await userEvent.type(editor, EDITED);
      await userEvent.click(row.getByRole("button", { name: "Save" }));

      expect(fixIt).toBeEnabled();
      expect(row.queryByText("Save or cancel your edit first")).not.toBeInTheDocument();
      await userEvent.click(fixIt);

      expect(await row.findByText("Sent to Langy")).toBeInTheDocument();
      const [run] = runInputs(callsTo("insights.runAction"));
      expect(run).toMatchObject({ actionId: FIX_IT.id, editedDraft: EDITED });
    });
  });
});

describe("given an insight from a board that expires in 2 days", () => {
  describe("when the owner opens their insights", () => {
    /** @scenario "The header drops the breadcrumb and the validity line and keeps the warning" */
    it("shows no board breadcrumb and no Valid through line, and shows 2 days left", async () => {
      renderWithInsightHost({
        element: <InsightsScreen />,
        host: actionsOn(),
        answer: project({ entries: [CARD] }).answer,
      });

      const row = await card();
      expect(row.getByText("2 days left")).toBeInTheDocument();
      expect(row.queryByTestId("insight-origin")).not.toBeInTheDocument();
      expect(row.queryByText("Checkout health")).not.toBeInTheDocument();
      expect(row.queryByText(/Valid through/)).not.toBeInTheDocument();
    });
  });
});

describe("given an insight with a draft and a draft header", () => {
  describe("when the owner opens their insights", () => {
    /** @scenario "A draft is shown as a preview" */
    it("shows the draft header and the draft below the summary", async () => {
      renderWithInsightHost({
        element: <InsightsScreen />,
        host: actionsOn(),
        answer: project({ entries: [CARD] }).answer,
      });

      const draft = within((await card()).getByRole("figure", { name: "Draft" }));
      expect(draft.getByText(DRAFT.header)).toBeInTheDocument();
      expect(draft.getByText(DRAFT.body)).toBeInTheDocument();
    });
  });
});

describe("given a card in the owner's Inbox", () => {
  describe('when they choose "Copy directions for your agent" and then "Copy insight ID"', () => {
    /** @scenario "The card menu copies directions and the insight id" */
    it("copies directions naming the REST call and the MCP tool for that insight, then its id", async () => {
      const { host } = renderWithInsightHost({
        element: <InsightsScreen />,
        host: actionsOn(),
        answer: project({ entries: [CARD] }).answer,
      });
      const menu = (await card()).getByRole("button", { name: `More for "${CARD.title}"` });

      await userEvent.click(menu);
      await userEvent.click(
        await screen.findByRole("menuitem", { name: "Copy directions for your agent" }),
      );
      await waitFor(() => expect(host.clipboard).toHaveLength(1));
      await userEvent.click(menu);
      await userEvent.click(await screen.findByRole("menuitem", { name: "Copy insight ID" }));
      await waitFor(() => expect(host.clipboard).toHaveLength(2));

      expect(host.clipboard).toEqual([
        insightAgentDirections({ endpoint: window.location.origin, insightId: "insight-1" }),
        "insight-1",
      ]);
      expect(host.clipboard[0]).toContain("/api/insights/insight-1");
      expect(host.clipboard[0]).toContain("platform_get_insight");
      expect(host.successes.map((notice) => notice.title)).toEqual([
        "Directions copied. Paste them to your agent.",
        "Insight ID copied.",
      ]);
    });
  });
});

describe("given the owner opens their insights", () => {
  describe("when the page draws", () => {
    /** @scenario "The page offers one For your agent entry" */
    it("hands trace's agent menu one For your agent entry that copies directions for all their insights", async () => {
      renderWithInsightHost({
        element: <InsightsScreen />,
        host: actionsOn(),
        answer: project({ entries: [CARD] }).answer,
        lends: TRACE_LENDS,
      });

      const menus = await screen.findAllByTestId("agent-menu");
      expect(menus).toHaveLength(1);
      const props = JSON.parse(menus[0]?.textContent ?? "{}") as AgentActionsMenuProps;
      expect(props.triggerLabel).toBe("For your agent");
      expect(props.langy).toBeNull();
      expect(props.copy.prompt).toBe(insightAgentDirections({ endpoint: window.location.origin }));
      expect(props.copy.prompt).toContain("platform_list_insights");
    });
  });
});
