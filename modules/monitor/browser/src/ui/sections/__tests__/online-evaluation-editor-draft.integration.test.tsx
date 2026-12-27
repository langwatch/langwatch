/**
 * @vitest-environment jsdom
 *
 * The draft behind the editor as the page shows it.
 * @see modules/monitor/specs/online-evaluation-editor-draft.feature
 */
import { setName, writeQuery } from "@langwatch/monitor-contract/draft";
import { act, fireEvent, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  editOpenEvaluation,
  evaluationDraftId,
  useOpenDrafts,
} from "../../../behavior/open-drafts.store.ts";
import { FakeMonitorHost, renderWithMonitorHost } from "../../../testing.tsx";
import EditOnlineEvaluationScreen from "../edit-online-evaluation.screen.tsx";
import { resetStore, store, wrote } from "./online-evaluation-editor-api.fixture.ts";
import { JUDGE, saved } from "./online-evaluation-editor-moved.fixture.ts";

vi.mock("../../../behavior/monitor-api.ts", async () =>
  (await import("./online-evaluation-editor-api.fixture.ts")).monitorApiModule(),
);

/** What the page tells the host's leave prompt. */
const leaving = vi.hoisted(() => ({ asksFirst: (): boolean => false }));
vi.mock("@langwatch/browser-host/unsaved-changes-guard", () => ({
  UnsavedChangesGuard: ({ hasUnsavedChanges }: { hasUnsavedChanges: () => boolean }) => {
    leaving.asksFirst = hasUnsavedChanges;
    return null;
  },
}));

const SAVED_QUERY = "SELECT TraceId, CapturedInput AS input FROM traces WHERE Name = 'saved'";
const NEW_QUERY = "SELECT TraceId, CapturedInput AS input FROM traces WHERE Name = 'new'";
const GRANTS = new Set(["evaluations:view", "evaluations:manage", "analytics:view", "cost:view"]);

async function pause() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 600));
  });
}

async function openPage() {
  const view = renderWithMonitorHost(
    <EditOnlineEvaluationScreen />,
    new FakeMonitorHost({
      params: { monitorId: "monitor_1" },
      grants: GRANTS,
      editorEnabled: true,
    }),
  );
  await pause();
  return view;
}

/** The page with the query shown as text. */
async function open() {
  const view = await openPage();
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

  /** @scenario "Leaving after a change made from outside the page asks first" */
  it("asks before leaving once the query was written from outside, with nothing pressed", async () => {
    await openPage();
    expect(leaving.asksFirst()).toBe(false);

    const id = evaluationDraftId({ projectId: "proj-1", monitorId: "monitor_1" });
    act(() => {
      editOpenEvaluation({ id, to: (draft) => writeQuery({ draft, query: NEW_QUERY }) });
    });
    expect(leaving.asksFirst()).toBe(true);
  });

  /** @scenario "A picked evaluator edited elsewhere is no change of the member's" */
  it("shows the new name of the evaluator picked and marks nothing for it", async () => {
    const evaluator = {
      id: "evaluator_safety",
      name: "Unsafe content",
      type: "evaluator",
      config: { evaluatorType: "azure/content_safety", settings: { severity_threshold: 2 } },
      engine: null,
      workflowId: null,
      version: 3,
      fields: [{ identifier: "input", type: "str", optional: true }],
    };
    store.saved = saved(
      { ...JUDGE, checkType: "azure/content_safety", evaluator, mappings: null },
      { query: SAVED_QUERY, evaluatorId: evaluator.id, evaluator },
    );
    store.evaluators = [evaluator];
    await openPage();
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    await user.click(screen.getByTestId("change-saved-evaluator"));
    await user.click(screen.getByTestId("saved-evaluator-choice-evaluator_safety"));
    const id = evaluationDraftId({ projectId: "proj-1", monitorId: "monitor_1" });
    const marks = () => useOpenDrafts.getState().evaluations[id]?.draft.changedAt;
    const picked = marks()?.["judge.saved"];
    expect(picked).toBeGreaterThan(0);

    store.evaluators = [{ ...evaluator, name: "Harmful content" }];
    act(() => {
      editOpenEvaluation({ id, to: (draft) => setName({ draft, name: "Safe answers" }) });
    });

    expect(screen.getByTestId("saved-evaluator")).toHaveTextContent("Harmful content");
    expect(marks()?.["judge.saved"]).toBe(picked);
  });
});
