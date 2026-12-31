// @vitest-environment jsdom
/**
 * A refused annotation write shows the copy registered for its code (ADR-177 decision 8).
 *
 * @see specs/governance/aggregate-project.feature
 */
import type { UiFailureNotice } from "@langwatch/browser-host/capabilities";
import { setUiFeedbackHost } from "@langwatch/browser-host/toaster";
import { resolveErrorCopy } from "@langwatch/error-views";
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  create: vi.fn(),
  update: vi.fn(),
  toast: vi.fn(),
  hasPermission: vi.fn((_permission: string) => true),
}));
const STORED_ANNOTATION = {
  id: "annotation-1",
  comment: "looks wrong",
  expectedOutput: "an earlier suggestion",
};
let storedAnnotations = [STORED_ANNOTATION];
const SUGGESTION_NOTICE = {
  code: "suggestion_not_saved_over_hidden_value",
  field: "output",
  message: "Your suggested output was not saved.",
};
let failed: UiFailureNotice[] = [];

vi.mock("../../../../../../behavior/use-organization-team-project.ts", () => ({
  useOrganizationTeamProject: () => ({ project: { id: "project-1" } }),
}));

vi.mock("../../../../../../behavior/trace-host.ts", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTraceHost: () => ({ hasPermission: mocks.hasPermission }),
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
      getByTraceId: { useQuery: () => ({ data: storedAnnotations }) },
      create: { useMutation: () => ({ mutate: mocks.create }) },
      updateByTraceId: { useMutation: () => ({ mutate: mocks.update }) },
      deleteById: { useMutation: () => ({ mutate: vi.fn() }) },
    },
    annotationScore: {
      getAllActive: { useQuery: () => ({ data: [], isLoading: false }) },
    },
  },
}));

import { useAnnotationMutations, usePopoverAnnotationForm } from "../use-annotation-form.ts";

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
      draftId: 1,
      traceId: "trace-1",
      mode: "annotate",
      enabled: true,
      onDone: vi.fn(),
      onSuggestionLeftOut: vi.fn(),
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
  answer: { id?: string; suggestionNotice?: typeof SUGGESTION_NOTICE };
}) {
  const onDone = vi.fn();
  const onSuggestionLeftOut = vi.fn();
  const { result } = renderHook(() =>
    useAnnotationMutations({
      draftId: 1,
      traceId: "trace-1",
      mode: "suggest",
      annotationId,
      enabled: true,
      onDone,
      onSuggestionLeftOut,
    }),
  );
  result.current.save({ comment: "looks wrong", scoreOptions: {}, expectedOutput: "my answer" });
  const mutate = annotationId ? mocks.update : mocks.create;
  const options = mutate.mock.calls[0]?.[1] as { onSuccess: (saved: unknown) => void };
  options.onSuccess(answer);
  return { onDone, onSuggestionLeftOut };
}

/** Opens the suggestion popover's form, types a suggestion and saves it. */
function saveFromPopover({ annotationId }: { annotationId?: string } = {}) {
  const onOpenChange = vi.fn();
  const form = renderHook(
    ({ open }: { open: boolean }) =>
      usePopoverAnnotationForm({
        traceId: "trace-1",
        output: "the original answer",
        mode: "suggest",
        annotationId,
        open,
        onOpenChange,
      }),
    { initialProps: { open: true } },
  );
  act(() => form.result.current.setExpectedOutput("my answer"));
  act(() => form.result.current.handleSave());
  return { form, onOpenChange };
}

/** Answers the latest write of `mutate` as the server would. */
function answerWith({
  mutate,
  saved,
}: {
  mutate: Mock;
  saved: { id: string; suggestionNotice?: typeof SUGGESTION_NOTICE };
}) {
  const options = mutate.mock.lastCall?.[1] as { onSuccess: (saved: unknown) => void };
  act(() => options.onSuccess(saved));
}

describe("useAnnotationMutations", () => {
  beforeEach(() => {
    mocks.create.mockReset();
    mocks.update.mockReset();
    mocks.toast.mockReset();
    mocks.hasPermission.mockReset().mockReturnValue(true);
    storedAnnotations = [STORED_ANNOTATION];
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
    ])("shows the notice after saving %s, and keeps the form", (_name, annotationId, title) => {
      const { onDone, onSuggestionLeftOut } = saveSuggestionAnswered({
        annotationId,
        answer: { id: "annotation-1", suggestionNotice: SUGGESTION_NOTICE },
      });

      expect(mocks.toast).toHaveBeenCalledExactlyOnceWith({
        title,
        type: "warning",
        description: SUGGESTION_NOTICE.message,
      });
      expect(onSuggestionLeftOut).toHaveBeenCalledExactlyOnceWith("annotation-1");
      expect(onDone).not.toHaveBeenCalled();
    });

    /** @scenario "The page says when an annotation was saved without its suggestion" */
    it("shows only the plain confirmation when the suggestion was saved", () => {
      const { onDone } = saveSuggestionAnswered({ answer: { id: "annotation-2" } });

      expect(mocks.toast).toHaveBeenCalledExactlyOnceWith({
        title: "Annotation saved",
        type: "success",
      });
      expect(onDone).toHaveBeenCalledOnce();
    });

    /** @scenario "A suggestion that was not saved stays in the form" */
    it("keeps the typed text, and saves again over the annotation just created", () => {
      const { form, onOpenChange } = saveFromPopover();
      answerWith({
        mutate: mocks.create,
        saved: { id: "annotation-2", suggestionNotice: SUGGESTION_NOTICE },
      });

      expect(onOpenChange).not.toHaveBeenCalled();
      expect(form.result.current.expectedOutput).toBe("my answer");

      act(() => form.result.current.handleSave());

      expect(mocks.create).toHaveBeenCalledOnce();
      expect(mocks.update).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ id: "annotation-2", expectedOutput: "my answer" }),
        expect.anything(),
      );

      answerWith({ mutate: mocks.update, saved: { id: "annotation-2" } });
      expect(onOpenChange).toHaveBeenCalledExactlyOnceWith(false);
    });

    /** @scenario "A suggestion that was not saved stays in the form" */
    it("keeps what was typed while the save was on its way", () => {
      const { form } = saveFromPopover();
      act(() => form.result.current.setExpectedOutput("my answer, and more"));
      answerWith({
        mutate: mocks.create,
        saved: { id: "annotation-2", suggestionNotice: SUGGESTION_NOTICE },
      });

      expect(form.result.current.expectedOutput).toBe("my answer, and more");
    });

    /** @scenario "A suggestion that was not saved stays in the form" */
    it("keeps the typed text of an edit when its annotation is read again", () => {
      const { form } = saveFromPopover({ annotationId: STORED_ANNOTATION.id });
      answerWith({
        mutate: mocks.update,
        saved: { id: STORED_ANNOTATION.id, suggestionNotice: SUGGESTION_NOTICE },
      });

      storedAnnotations = [{ ...STORED_ANNOTATION }];
      form.rerender({ open: true });

      expect(form.result.current.expectedOutput).toBe("my answer");
    });

    /** @scenario "A suggestion that was not saved stays in the form" */
    it("offers no second save to someone who may only create annotations", () => {
      mocks.hasPermission.mockImplementation((permission) => permission !== "annotations:update");
      const { form } = saveFromPopover();
      expect(form.result.current.isSaveBlocked).toBe(false);
      answerWith({
        mutate: mocks.create,
        saved: { id: "annotation-2", suggestionNotice: SUGGESTION_NOTICE },
      });

      expect(form.result.current.expectedOutput).toBe("my answer");
      expect(form.result.current.isSaveBlocked).toBe(true);

      act(() => form.result.current.handleSave());
      expect(mocks.create).toHaveBeenCalledOnce();
      expect(mocks.update).not.toHaveBeenCalled();
    });

    /** @scenario "A suggestion that was not saved stays in the form" */
    it("starts a new annotation once the form was closed and opened again", () => {
      const { form } = saveFromPopover();
      answerWith({
        mutate: mocks.create,
        saved: { id: "annotation-2", suggestionNotice: SUGGESTION_NOTICE },
      });

      form.rerender({ open: false });
      form.rerender({ open: true });
      expect(form.result.current.expectedOutput).toBe("the original answer");

      act(() => form.result.current.handleSave());
      expect(mocks.create).toHaveBeenCalledTimes(2);
      expect(mocks.update).not.toHaveBeenCalled();
    });
  });

  describe("when the save is answered after the form was closed and opened again", () => {
    const reopenAndType = ({ form }: Pick<ReturnType<typeof saveFromPopover>, "form">) => {
      form.rerender({ open: false });
      form.rerender({ open: true });
      act(() => form.result.current.setExpectedOutput("a second answer"));
    };

    /** @scenario "A late answer leaves a form opened since alone" */
    it("shows the notice, and saves the second draft as a new annotation", () => {
      const { form, onOpenChange } = saveFromPopover();
      reopenAndType({ form });
      answerWith({
        mutate: mocks.create,
        saved: { id: "annotation-2", suggestionNotice: SUGGESTION_NOTICE },
      });

      expect(mocks.toast).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ description: SUGGESTION_NOTICE.message }),
      );
      expect(onOpenChange).not.toHaveBeenCalled();
      expect(form.result.current.expectedOutput).toBe("a second answer");

      act(() => form.result.current.handleSave());

      expect(mocks.create).toHaveBeenCalledTimes(2);
      expect(mocks.create).toHaveBeenLastCalledWith(
        expect.objectContaining({ expectedOutput: "a second answer" }),
        expect.anything(),
      );
      expect(mocks.update).not.toHaveBeenCalled();
    });

    /** @scenario "A late answer leaves a form opened since alone" */
    it("keeps the second draft open when the first was saved in full", () => {
      const { form, onOpenChange } = saveFromPopover({ annotationId: STORED_ANNOTATION.id });
      reopenAndType({ form });
      answerWith({ mutate: mocks.update, saved: { id: STORED_ANNOTATION.id } });
      storedAnnotations = [{ ...STORED_ANNOTATION, expectedOutput: "my answer" }];
      form.rerender({ open: true });

      expect(onOpenChange).not.toHaveBeenCalled();
      expect(form.result.current.expectedOutput).toBe("a second answer");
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
