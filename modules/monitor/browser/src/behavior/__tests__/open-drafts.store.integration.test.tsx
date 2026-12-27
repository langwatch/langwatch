/** @see modules/monitor/specs/online-evaluation-editor-draft.feature */
import { type EditorDraft, openedDraftOf, writeQuery } from "@langwatch/monitor-contract/draft";
import { act, render } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import {
  editOpenEvaluation,
  evaluationDraftId,
  type HeldDraft,
  useEvaluationDraft,
  useOpenDrafts,
} from "../open-drafts.store.ts";

const draftOn = (query: string): EditorDraft =>
  openedDraftOf({
    query: { projectId: "proj-1", timezone: "UTC", query, level: "trace" },
    form: { followsDefaults: true },
  });

/** A page that holds one draft and keeps the query of every render of it. */
function Page({
  monitorId,
  opensOn,
  page,
}: {
  monitorId?: string;
  opensOn: string;
  page: { held?: HeldDraft<EditorDraft>; drawn: string[] };
}) {
  const held = useEvaluationDraft({
    projectId: "proj-1",
    monitorId,
    opens: () => draftOn(opensOn),
  });
  page.held = held;
  page.drawn.push(held.draft.what.query);
  return null;
}

const newPage = (): { held?: HeldDraft<EditorDraft>; drawn: string[] } => ({ drawn: [] });

const write = (page: ReturnType<typeof newPage>, query: string) =>
  act(() => page.held?.edit((draft) => writeQuery({ draft, query })));

describe("given the drafts open on the editor", () => {
  /** @scenario "Drafts of different evaluations stay apart" */
  it("changes the query of one evaluation and leaves the other's", () => {
    const [first, second] = [newPage(), newPage()];
    render(
      <>
        <Page monitorId="monitor_1" opensOn="SELECT 1" page={first} />
        <Page monitorId="monitor_2" opensOn="SELECT 2" page={second} />
      </>,
    );
    write(first, "SELECT 3");

    expect(first.held?.draft.what.query).toBe("SELECT 3");
    expect(second.held?.draft.what.query).toBe("SELECT 2");
  });

  /** @scenario "Leaving the page closes the draft" */
  it("holds no draft once the page is left, and refuses a change to it", () => {
    const id = evaluationDraftId({ projectId: "proj-1", monitorId: "monitor_1" });
    const rename = () =>
      editOpenEvaluation({ id, to: (draft) => writeQuery({ draft, query: "SELECT 2" }) });
    const page = newPage();
    const { unmount } = render(<Page monitorId="monitor_1" opensOn="SELECT 1" page={page} />);
    act(() => {
      expect(rename()).toBe(true);
    });
    expect(page.held?.draft.what.query).toBe("SELECT 2");

    unmount();
    expect(useOpenDrafts.getState().evaluations).toEqual({});
    expect(rename()).toBe(false);
  });

  /** @scenario "Another start for a new evaluation never shows the draft before it" */
  it("draws the template's query first when it takes the place of a blank start", () => {
    const [blank, template] = [newPage(), newPage()];
    const { rerender } = render(<Page key="blank" opensOn="SELECT 1" page={blank} />);
    write(blank, "SELECT 1 AS written");

    rerender(<Page key="template" opensOn="SELECT 2" page={template} />);
    expect(new Set(template.drawn)).toEqual(new Set(["SELECT 2"]));

    write(template, "SELECT 2 AS written");
    expect(template.held?.draft.what.query).toBe("SELECT 2 AS written");
  });
});
