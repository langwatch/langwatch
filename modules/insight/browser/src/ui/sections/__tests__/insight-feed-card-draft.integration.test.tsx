/**
 * @vitest-environment jsdom
 * The draft on a feed card, over the real tRPC hooks: how it reads, how the owner edits it, what
 * a click sends with it, and what a renewal that changes it does to an edit.
 * @see modules/insight/specs/insight-feed-card-actions.feature
 */

import { INSIGHT_CLICK_ID_PATTERN } from "@langwatch/insight-contract";
import { waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";

import { renderWithInsightHost } from "../../../testing.tsx";
import InsightsScreen from "../insights.screen.tsx";
import {
  actionsOn,
  CARD,
  card,
  DRAFT,
  FIX_IT,
  project,
  runInputs,
  SENT,
} from "./insight-feed-card.fixture.tsx";

const EDITED = "Hi team, refunds link to the new policy page from today.";
const RENEWED = { header: DRAFT.header, body: "Hi team, the refund page is back up." };
const FINISH_EDIT_FIRST = "Save or cancel your edit first";

/** The card with Fix it answering Sent once, and the draft's editor open on edited text. */
async function editingCard() {
  const server = project({ entries: [CARD], answers: { "insights.runAction": [SENT] } });
  const page = renderWithInsightHost({
    element: <InsightsScreen />,
    host: actionsOn(),
    answer: server.answer,
  });
  const row = await card();
  await userEvent.click(row.getByRole("button", { name: "Edit draft" }));
  const editor = row.getByRole("textbox", { name: "Draft text" });
  expect(editor).toHaveValue(DRAFT.body);
  await userEvent.clear(editor);
  await userEvent.type(editor, EDITED);
  return { server, row, readHint: page.readHint };
}

type EditingCard = Awaited<ReturnType<typeof editingCard>>;

describe("given an insight with a draft shows Fix it", () => {
  describe("when the owner edits the draft, saves and clicks Fix it", () => {
    /** @scenario "The card's draft is edited in place and the edit is sent with the click" */
    it("shows the edited text under the same header and sends it beside the ids", async () => {
      const { server, row } = await editingCard();
      await userEvent.click(row.getByRole("button", { name: "Save" }));

      expect(row.getByRole("button", { name: "Edit draft" })).toHaveFocus();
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
      expect(runInputs(server.callsTo("insights.runAction"))).toEqual([
        {
          projectId: "project-1",
          insightId: "insight-1",
          actionId: FIX_IT.id,
          clickId: expect.stringMatching(INSIGHT_CLICK_ID_PATTERN),
          editedDraft: EDITED,
        },
      ]);
    });

    /** @scenario "The card's draft is edited in place and the edit is sent with the click" */
    it("saves with Cmd+Enter only when there is text, then puts focus back on Edit draft", async () => {
      const { row } = await editingCard();
      const editor = row.getByRole("textbox", { name: "Draft text" });
      await userEvent.clear(editor);
      await userEvent.keyboard("{Control>}{Enter}{/Control}");
      expect(editor).toBeInTheDocument();

      await userEvent.type(editor, EDITED);
      await userEvent.keyboard("{Meta>}{Enter}{/Meta}");

      expect(row.queryByRole("textbox", { name: "Draft text" })).not.toBeInTheDocument();
      expect(within(row.getByRole("figure", { name: "Draft" })).getByText(EDITED)).toBeVisible();
      expect(row.getByRole("button", { name: "Edit draft" })).toHaveFocus();
    });
  });

  describe("when the owner changes the text and clicks Cancel", () => {
    /** @scenario "Cancel drops an edit in progress" */
    it("shows the draft as it was, and Fix it sends no edited draft", async () => {
      const { server, row } = await editingCard();
      await userEvent.click(row.getByRole("button", { name: "Cancel" }));

      expect(row.queryByRole("textbox", { name: "Draft text" })).not.toBeInTheDocument();
      const draft = within(row.getByRole("figure", { name: "Draft" }));
      expect(draft.getByText(DRAFT.body)).toBeInTheDocument();
      expect(draft.queryByText(EDITED)).not.toBeInTheDocument();
      expect(row.getByRole("button", { name: "Edit draft" })).toHaveFocus();

      await userEvent.click(row.getByRole("button", { name: "Fix it" }));

      expect(await row.findByText("Sent to Langy")).toBeInTheDocument();
      const [run] = runInputs(server.callsTo("insights.runAction"));
      expect(run).toMatchObject({ actionId: FIX_IT.id });
      expect(run).not.toHaveProperty("editedDraft");
    });

    /** @scenario "Cancel drops an edit in progress" */
    it("drops the edit on Escape like Cancel and puts focus back on Edit draft", async () => {
      const { row } = await editingCard();
      await userEvent.keyboard("{Escape}");

      expect(row.queryByRole("textbox", { name: "Draft text" })).not.toBeInTheDocument();
      const draft = within(row.getByRole("figure", { name: "Draft" }));
      expect(draft.getByText(DRAFT.body)).toBeInTheDocument();
      expect(draft.queryByText(EDITED)).not.toBeInTheDocument();
      expect(row.getByRole("button", { name: "Edit draft" })).toHaveFocus();
    });
  });

  describe("when the owner opens the draft editor and then saves", () => {
    /** @scenario "Langy's actions wait while the draft is being edited" */
    it("holds Fix it with a hint while the editor is open, leaves Not needed, then sends the edit", async () => {
      const { server, row } = await editingCard();

      const fixIt = row.getByRole("button", { name: "Fix it" });
      expect(fixIt).toBeDisabled();
      const hint = row.getByText(FINISH_EDIT_FIRST);
      expect(hint).toBeVisible();
      expect(fixIt).toHaveAccessibleDescription(expect.stringContaining(hint.textContent ?? ""));
      expect(row.getByRole("button", { name: "Not needed" })).toBeEnabled();

      await userEvent.click(row.getByRole("button", { name: "Save" }));

      expect(fixIt).toBeEnabled();
      expect(row.queryByText(FINISH_EDIT_FIRST)).not.toBeInTheDocument();
      await userEvent.click(fixIt);

      expect(await row.findByText("Sent to Langy")).toBeInTheDocument();
      const [run] = runInputs(server.callsTo("insights.runAction"));
      expect(run).toMatchObject({ actionId: FIX_IT.id, editedDraft: EDITED });
    });
  });

  describe("when a renewal replaces the draft while the owner is editing it", () => {
    /** @scenario "A renewal that replaces the draft closes an edit in progress" */
    it("closes the editor on the new draft, frees Fix it, and sends no old text with it", async () => {
      const { server, row, readHint } = await editingCard();

      server.renew([{ ...CARD, draft: RENEWED }]);
      await readHint();

      const draft = within(row.getByRole("figure", { name: "Draft" }));
      expect(await draft.findByText(RENEWED.body)).toBeInTheDocument();
      expect(row.queryByRole("textbox", { name: "Draft text" })).not.toBeInTheDocument();
      expect(row.queryByText(FINISH_EDIT_FIRST)).not.toBeInTheDocument();
      await userEvent.click(row.getByRole("button", { name: "Fix it" }));

      expect(await row.findByText("Sent to Langy")).toBeInTheDocument();
      const [run] = runInputs(server.callsTo("insights.runAction"));
      expect(run).not.toHaveProperty("editedDraft");
    });

    /** @scenario "A renewal that replaces the draft closes an edit in progress" */
    it("shows the first draft closed when a later renewal brings it back, and sends no old text", async () => {
      const { server, row, readHint } = await editingCard();

      server.renew([{ ...CARD, draft: RENEWED }]);
      await readHint();
      expect(await row.findByText(RENEWED.body)).toBeInTheDocument();
      server.renew([CARD]);
      await readHint();

      const draft = within(row.getByRole("figure", { name: "Draft" }));
      expect(await draft.findByText(DRAFT.body)).toBeInTheDocument();
      expect(row.queryByRole("textbox", { name: "Draft text" })).not.toBeInTheDocument();
      expect(row.queryByText(FINISH_EDIT_FIRST)).not.toBeInTheDocument();
      const fixIt = row.getByRole("button", { name: "Fix it" });
      expect(fixIt).toBeEnabled();
      await userEvent.click(fixIt);

      expect(await row.findByText("Sent to Langy")).toBeInTheDocument();
      const [run] = runInputs(server.callsTo("insights.runAction"));
      expect(run).not.toHaveProperty("editedDraft");
    });

    /** @scenario "A renewal that replaces the draft closes an edit in progress" */
    it("drops a saved edit when the draft is replaced, even after the first draft comes back", async () => {
      const { server, row, readHint } = await editingCard();
      await userEvent.click(row.getByRole("button", { name: "Save" }));
      expect(
        within(row.getByRole("figure", { name: "Draft" })).getByText(EDITED),
      ).toBeInTheDocument();

      server.renew([{ ...CARD, draft: RENEWED }]);
      await readHint();
      expect(await row.findByText(RENEWED.body)).toBeInTheDocument();
      server.renew([CARD]);
      await readHint();

      const draft = within(row.getByRole("figure", { name: "Draft" }));
      expect(await draft.findByText(DRAFT.body)).toBeInTheDocument();
      expect(draft.queryByText(EDITED)).not.toBeInTheDocument();
      await userEvent.click(row.getByRole("button", { name: "Fix it" }));

      expect(await row.findByText("Sent to Langy")).toBeInTheDocument();
      const [run] = runInputs(server.callsTo("insights.runAction"));
      expect(run).not.toHaveProperty("editedDraft");
    });
  });

  describe("when a renewal removes the draft mid-edit and a later one brings a new draft", () => {
    let server: EditingCard["server"];
    let row: EditingCard["row"];
    let readHint: EditingCard["readHint"];

    beforeEach(async () => {
      ({ server, row, readHint } = await editingCard());
      server.renew([{ ...CARD, draft: null }]);
      await readHint();
      await waitFor(() => {
        if (row.queryByRole("figure", { name: "Draft" })) throw new Error("draft still shown");
      });
    });

    /** @scenario "A renewal that removes the draft lets Langy's actions go" */
    it("frees Fix it once the draft is gone, and shows the new draft closed with Fix it free", async () => {
      expect(row.getByRole("button", { name: "Fix it" })).toBeEnabled();

      server.renew([{ ...CARD, draft: RENEWED }]);
      await readHint();

      expect(await row.findByText(RENEWED.body)).toBeInTheDocument();
      expect(row.getByRole("button", { name: "Edit draft" })).toBeInTheDocument();
      expect(row.getByRole("button", { name: "Fix it" })).toBeEnabled();
      expect(row.queryByText(FINISH_EDIT_FIRST)).not.toBeInTheDocument();
    });

    /** @scenario "A renewal that removes the draft lets Langy's actions go" */
    it("shows the same draft closed when a renewal brings it back after removing it", async () => {
      server.renew([CARD]);
      await readHint();

      expect(await row.findByText(DRAFT.body)).toBeInTheDocument();
      expect(row.queryByRole("textbox", { name: "Draft text" })).not.toBeInTheDocument();
      expect(row.queryByText(FINISH_EDIT_FIRST)).not.toBeInTheDocument();
      expect(row.getByRole("button", { name: "Fix it" })).toBeEnabled();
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
