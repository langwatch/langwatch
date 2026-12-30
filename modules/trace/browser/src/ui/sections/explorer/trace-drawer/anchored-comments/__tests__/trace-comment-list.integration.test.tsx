/**
 * The trace's whole comment list: what each comment says it is about, and what a
 * comment reads as once the part it was left on is gone.
 * @vitest-environment jsdom
 */
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";

import type { AnnotationByTrace } from "../../../../../../behavior/use-annotations-by-trace-ids.ts";

vi.mock("../../../../../../behavior/trace-host.ts", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTraceHost: () => ({ hasPermission: () => true }),
}));
vi.mock("react-router", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ...(await import("../../../../../../__tests__/window-location-router.ts")).windowLocationRouter,
}));

vi.mock("../../../../../../behavior/use-organization-team-project.ts", () => ({
  useOrganizationTeamProject: () => ({
    project: { id: "project-1" },
  }),
}));

import { setWindowAddress } from "../../../../../../__tests__/window-location-router.ts";
import { getTraceDrawer } from "../../../../../../behavior/trace-drawer.ts";
import { useFocusSectionStore } from "../../../../../../features/trace-drawer/behavior/focus-section.store.ts";
import { TraceCommentList } from "../trace-comment-list.tsx";

const TRACE_ID = "trace-1";
const SEARCH_SPAN = "span-7";
const GONE_SPAN = "span-gone";

function comment(over: Partial<AnnotationByTrace>): AnnotationByTrace {
  return {
    id: "annotation-1",
    traceId: TRACE_ID,
    comment: "",
    projectId: "proj-1",
    userId: "user-2",
    updatedAt: "2026-01-01T10:00:00Z",
    email: null,
    createdAt: "2026-01-01T10:00:00Z",
    expectedOutput: null,
    isThumbsUp: null,
    scoreOptions: {},
    user: { id: "user-2", name: "Ada", image: null },
    anchorKind: null,
    anchorId: null,
    anchorPath: null,
    ...over,
  };
}

const onTheSpan = comment({
  id: "annotation-on-span",
  comment: "this search returned nothing",
  anchorKind: "span",
  anchorId: SEARCH_SPAN,
});
const onAnAttribute = comment({
  id: "annotation-on-attribute",
  comment: "wrong model pinned",
  anchorKind: "field",
  anchorId: SEARCH_SPAN,
  anchorPath: "params.gen_ai.request.model",
});
const onTheTrace = comment({
  id: "annotation-on-trace",
  comment: "the answer contradicts the policy",
});
const onADeletedSpan = comment({
  id: "annotation-on-deleted-span",
  comment: "this step should not have run",
  anchorKind: "span",
  anchorId: GONE_SPAN,
});

function renderList(comments: AnnotationByTrace[]) {
  return renderWithDesignSystem(
    <TraceCommentList
      traceId={TRACE_ID}
      comments={comments}
      spanNames={new Map([[SEARCH_SPAN, "web_search"]])}
      resolvable={new Set([TRACE_ID, SEARCH_SPAN])}
    />,
  );
}

beforeEach(() => {
  setWindowAddress({
    url: "/my-project/traces?drawer.open=traceV2Details&drawer.traceId=trace-1&drawer.mode=conversation",
  });
  useFocusSectionStore.getState().clear();
});

afterEach(cleanup);

describe("given comments on a span, on an attribute and on the trace itself", () => {
  const comments = [onTheSpan, onAnAttribute, onTheTrace];

  /** @scenario "The trace's whole comment list names what each comment is about" */
  it("lists each comment with the part of the trace it is about", () => {
    renderList(comments);

    expect(screen.getByRole("button", { name: "Go to Span web_search" })).toBeInTheDocument();
    expect(
      screen.getByRole("button", {
        name: "Go to Span web_search · Parameters · gen_ai.request.model",
      }),
    ).toBeInTheDocument();
  });

  /** @scenario "The trace's whole comment list names what each comment is about" */
  it("lists the one about the trace itself without a part", () => {
    renderList(comments);

    expect(screen.getByText("the answer contradicts the policy")).toBeInTheDocument();
    expect(screen.getAllByRole("button")).toHaveLength(2);
  });

  it("takes the reader to the span a comment is about", () => {
    renderList(comments);

    fireEvent.click(screen.getByRole("button", { name: "Go to Span web_search" }));

    expect(getTraceDrawer().selectedSpanId).toBe(SEARCH_SPAN);
    expect(getTraceDrawer().viewMode).toBe("trace");
  });

  it("opens the section holding an attribute a comment is about", () => {
    renderList(comments);

    fireEvent.click(
      screen.getByRole("button", {
        name: "Go to Span web_search · Parameters · gen_ai.request.model",
      }),
    );

    expect(useFocusSectionStore.getState().pending).toMatchObject({
      traceId: TRACE_ID,
      section: "attributes",
    });
  });
});

describe("given a person corrected an evaluation result of the trace", () => {
  /** @scenario "The trace's annotations list says what a correction asks for" */
  it("reads what the result should have been, and nothing of a missing part", () => {
    const correction = comment({
      id: "annotation-on-result",
      comment: "Past 30 days",
      correction: { passed: false },
      anchorKind: "evaluation",
      anchorId: "eval_1",
    });
    renderList([correction]);

    expect(screen.getByText(/Evaluation result/)).toBeInTheDocument();
    expect(screen.getByText("Should be Fail. Past 30 days")).toBeInTheDocument();
    expect(screen.queryByText(/no longer there/)).not.toBeInTheDocument();
  });
});

describe("given a comment on a span a correction deleted", () => {
  /** @scenario "A comment on a span a correction deleted reads as being on a part that is no longer there" */
  it("still lists the comment", () => {
    renderList([onADeletedSpan]);

    expect(screen.getByText("this step should not have run")).toBeInTheDocument();
  });

  /** @scenario "A comment on a span a correction deleted reads as being on a part that is no longer there" */
  it("reads as being about a part of the trace that is no longer there", () => {
    renderList([onADeletedSpan]);

    expect(screen.getByText("On a part of the trace that is no longer there")).toBeInTheDocument();
  });

  /** @scenario "A comment whose anchor is gone offers nowhere to jump to" */
  it("offers no jump", () => {
    renderList([onADeletedSpan]);

    expect(screen.queryAllByRole("button")).toHaveLength(0);
  });
});
