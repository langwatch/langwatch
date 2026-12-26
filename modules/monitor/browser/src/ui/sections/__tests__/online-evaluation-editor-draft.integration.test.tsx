/**
 * @vitest-environment jsdom
 *
 * The draft behind the editor as the page shows it.
 * @see modules/monitor/specs/online-evaluation-editor-draft.feature
 */
import { writeQuery } from "@langwatch/monitor-contract/draft";
import { act, fireEvent, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { editOpenEvaluation, evaluationDraftId } from "../../../behavior/open-drafts.store.ts";
import { FakeMonitorHost, renderWithMonitorHost } from "../../../testing.tsx";
import EditOnlineEvaluationScreen from "../edit-online-evaluation.screen.tsx";
import { resetStore, store, wrote } from "./online-evaluation-editor-api.fixture.ts";
import { JUDGE, saved } from "./online-evaluation-editor-moved.fixture.ts";

vi.mock("../../../behavior/monitor-api.ts", async () =>
  (await import("./online-evaluation-editor-api.fixture.ts")).monitorApiModule(),
);

const SAVED_QUERY = "SELECT TraceId, CapturedInput AS input FROM traces WHERE Name = 'saved'";
const NEW_QUERY = "SELECT TraceId, CapturedInput AS input FROM traces WHERE Name = 'new'";
const GRANTS = new Set(["evaluations:view", "evaluations:manage", "analytics:view", "cost:view"]);

async function pause() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 600));
  });
}

async function open() {
  const view = renderWithMonitorHost(
    <EditOnlineEvaluationScreen />,
    new FakeMonitorHost({
      params: { monitorId: "monitor_1" },
      grants: GRANTS,
      editorEnabled: true,
    }),
  );
  await pause();
  await userEvent
    .setup({ pointerEventsCheck: 0 })
    .click(screen.getByText("Query", { selector: "span" }));
  return view;
}

beforeEach(() => {
  resetStore();
  store.saved = saved({ ...JUDGE, mappings: null }, { query: SAVED_QUERY });
});

describe("given an online evaluation open on the editor", () => {
  /** @scenario "A draft opened again starts from what is saved" */
  it("shows the saved query after a change was left unsaved", async () => {
    const { unmount } = await open();
    fireEvent.change(screen.getByTestId("query-statement"), { target: { value: NEW_QUERY } });
    await pause();
    expect(screen.getByTestId("query-statement")).toHaveValue(NEW_QUERY);
    unmount();

    await open();
    expect(screen.getByTestId("query-statement")).toHaveValue(SAVED_QUERY);
  });

  /** @scenario "A change made to the draft from outside the page shows on it" */
  it("shows a query written from outside and lists what it matches once it is checked", async () => {
    await open();
    const id = evaluationDraftId({ projectId: "proj-1", monitorId: "monitor_1" });
    act(() => {
      editOpenEvaluation({ id, to: (draft) => writeQuery({ draft, query: NEW_QUERY }) });
    });
    expect(screen.getByTestId("query-statement")).toHaveValue(NEW_QUERY);

    await pause();
    expect(wrote("preview").at(-1)).toMatchObject({ query: NEW_QUERY });
  });
});
