/** @vitest-environment jsdom */

import type { AnnotationFormState } from "@langwatch/annotation-contract";
import { cleanup, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";

import { renderWithAnnotationHost } from "../../../testing.tsx";

const mocks = vi.hoisted(() => ({
  redaction: {
    isRedacted: { input: false, output: false },
    visibleTo: { input: null, output: null },
  },
}));

vi.mock("../../../behavior/annotation-api.ts", () => ({
  annotationApi: {
    traces: {
      getFieldRedactionStatus: {
        useQuery: () => ({ data: mocks.redaction, isLoading: false }),
      },
    },
  },
}));

import { AnnotationSuggestBody } from "../annotation-suggest-body.tsx";

const HINT = "You can't see the original here, so you can't change this suggestion after saving.";

function renderSuggestion(over: Partial<AnnotationFormState>) {
  const state: AnnotationFormState = {
    comment: "",
    setComment: vi.fn(),
    expectedOutput: "",
    setExpectedOutput: vi.fn(),
    scoreOptions: {},
    setScoreOptions: vi.fn(),
    scores: { data: [], isLoading: false },
    anchorLabel: null,
    suggestTarget: "output",
    isEdit: false,
    isSaving: false,
    isDeleting: false,
    hasExisting: false,
    isSaveBlocked: false,
    handleSave: vi.fn(),
    handleDelete: vi.fn(),
    onCancel: vi.fn(),
    mode: "suggest",
    ...over,
  };
  renderWithAnnotationHost(<AnnotationSuggestBody state={state} originalOutput="" />);
}

beforeEach(() => {
  mocks.redaction.isRedacted = { input: false, output: false };
});

afterEach(cleanup);

describe.each([
  { field: "input", other: "output" },
  { field: "output", other: "input" },
] as const)("given a reviewer who can't see the $field", ({ field, other }) => {
  beforeEach(() => {
    mocks.redaction.isRedacted[field] = true;
  });

  /** @scenario "A first suggestion says when it can't be changed later" */
  it("shows the hint while they write a first suggestion for it", () => {
    renderSuggestion({ suggestTarget: field });

    expect(screen.getByText(HINT)).toBeInTheDocument();
  });

  /** @scenario "A first suggestion says when it can't be changed later" */
  it("shows no hint on the side they can see", () => {
    renderSuggestion({ suggestTarget: other });

    expect(screen.getByTestId("annotation-suggest-input")).toBeInTheDocument();
    expect(screen.queryByText(HINT)).not.toBeInTheDocument();
  });

  /** @scenario "A first suggestion says when it can't be changed later" */
  it("shows no hint on a suggestion already saved", () => {
    renderSuggestion({ suggestTarget: field, isEdit: true, hasExisting: true });

    expect(screen.getByTestId("annotation-suggest-input")).toBeInTheDocument();
    expect(screen.queryByText(HINT)).not.toBeInTheDocument();
  });
});

describe("given a reviewer who can see the original", () => {
  /** @scenario "A first suggestion says when it can't be changed later" */
  it.each(["input", "output"] as const)("shows no hint for the %s", (suggestTarget) => {
    renderSuggestion({ suggestTarget });

    expect(screen.getByTestId("annotation-suggest-input")).toBeInTheDocument();
    expect(screen.queryByText(HINT)).not.toBeInTheDocument();
  });
});
