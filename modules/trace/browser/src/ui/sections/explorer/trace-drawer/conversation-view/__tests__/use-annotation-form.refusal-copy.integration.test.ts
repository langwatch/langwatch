// @vitest-environment jsdom
/**
 * A refused annotation write shows the copy registered for its code (ADR-177 decision 8).
 *
 * @see specs/governance/aggregate-project.feature
 */
import type { UiFailureNotice } from "@langwatch/browser-host/capabilities";
import { setUiFeedbackHost } from "@langwatch/browser-host/toaster";
import { resolveErrorCopy } from "@langwatch/error-views";
import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  create: vi.fn(),
  update: vi.fn(),
  toast: vi.fn(),
}));
const STORED_ANNOTATION = { id: "annotation-1", comment: "looks wrong" };
let failed: UiFailureNotice[] = [];

vi.mock("../../../../../../behavior/use-organization-team-project.ts", () => ({
  useOrganizationTeamProject: () => ({ project: { id: "project-1" } }),
}));

vi.mock("../../../../use-annotation-invalidation.ts", () => ({
  useAnnotationInvalidation: () => vi.fn(),
}));

vi.mock("@langwatch/design-system/toaster", () => ({
  toaster: { create: mocks.toast },
}));

vi.mock("../../../../../../behavior/trace-api.ts", () => ({
  api: {
    annotation: {
      getByTraceId: { useQuery: () => ({ data: [STORED_ANNOTATION] }) },
      create: { useMutation: () => ({ mutate: mocks.create }) },
      updateByTraceId: { useMutation: () => ({ mutate: mocks.update }) },
      deleteById: { useMutation: () => ({ mutate: vi.fn() }) },
    },
    annotationScore: {
      getAllActive: { useQuery: () => ({ data: [], isLoading: false }) },
    },
  },
}));

import { useAnnotationMutations } from "../use-annotation-form.ts";

/** A tRPC client error carrying a handled payload, as the wire delivers it. */
function trpcRefusal(code: string) {
  return {
    message: code,
    data: { error: { code, httpStatus: 403, fault: "customer", meta: {} } },
  };
}

function saveAndFailWith(error: unknown) {
  const { result } = renderHook(() =>
    useAnnotationMutations({
      traceId: "trace-1",
      mode: "annotate",
      enabled: true,
      onDone: vi.fn(),
    }),
  );
  result.current.save({
    comment: "looks wrong",
    scoreOptions: {},
    expectedOutput: "",
  });
  const options = mocks.create.mock.calls[0]?.[1] as {
    onError: (error: unknown) => void;
  };
  options.onError(error);
  const notice = failed.at(-1);
  if (!notice) throw new Error("no failure was reported");
  return resolveErrorCopy({ error: notice.error, fallbackTitle: notice.fallbackTitle });
}

/** Saves a suggestion, new or over the stored annotation, and answers it as the server would. */
function saveSuggestionAnswered({
  annotationId,
  answer,
}: {
  annotationId?: string;
  answer: { suggestionNotice?: { code: string; field: string; message: string } };
}) {
  const onDone = vi.fn();
  const { result } = renderHook(() =>
    useAnnotationMutations({
      traceId: "trace-1",
      mode: "suggest",
      annotationId,
      enabled: true,
      onDone,
    }),
  );
  result.current.save({ comment: "looks wrong", scoreOptions: {}, expectedOutput: "my answer" });
  const mutate = annotationId ? mocks.update : mocks.create;
  const options = mutate.mock.calls[0]?.[1] as { onSuccess: (saved: unknown) => void };
  options.onSuccess(answer);
  return { onDone };
}

describe("useAnnotationMutations", () => {
  beforeEach(() => {
    mocks.create.mockReset();
    mocks.update.mockReset();
    mocks.toast.mockReset();
    failed = [];
    setUiFeedbackHost({
      succeeded: () => {},
      warned: () => {},
      informed: () => {},
      failed: (notice) => void failed.push(notice),
    });
  });

  afterEach(() => {
    setUiFeedbackHost(void 0);
  });

  describe("when the annotation was saved without its suggestion", () => {
    /** @scenario "The page says when an annotation was saved without its suggestion" */
    it.each([
      ["a new annotation", undefined, "Annotation saved"],
      ["an edited annotation", STORED_ANNOTATION.id, "Annotation updated"],
    ])("shows the notice after saving %s, and closes the form", (_name, annotationId, title) => {
      const message = "Your suggested output was not saved.";
      const suggestionNotice = {
        code: "suggestion_not_saved_over_hidden_value",
        field: "output",
        message,
      };

      const { onDone } = saveSuggestionAnswered({ annotationId, answer: { suggestionNotice } });

      expect(mocks.toast).toHaveBeenCalledExactlyOnceWith({
        title,
        type: "warning",
        description: message,
      });
      expect(onDone).toHaveBeenCalledOnce();
    });

    /** @scenario "The page says when an annotation was saved without its suggestion" */
    it("shows only the plain confirmation when the suggestion was saved", () => {
      saveSuggestionAnswered({ answer: {} });

      expect(mocks.toast).toHaveBeenCalledExactlyOnceWith({
        title: "Annotation saved",
        type: "success",
      });
    });
  });

  describe("when the server refuses the save as read only", () => {
    /** @scenario "A refused annotation on the aggregate says why" */
    it("shows the registered read-only copy", () => {
      const toast = saveAndFailWith(trpcRefusal("aggregate_project_is_read_only"));

      expect(toast.title).toBe("Data can't be added to this project");
    });
  });

  describe("when the save fails for a reason the server cannot name", () => {
    it("keeps the annotation's own title", () => {
      const toast = saveAndFailWith(new Error("socket hang up"));

      expect(toast.title).toBe("Could not save annotation");
    });
  });
});
