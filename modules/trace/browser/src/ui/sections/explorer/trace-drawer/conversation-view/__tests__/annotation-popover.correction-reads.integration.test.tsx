import {
  AnnotationFormFooterToken,
  SuggestBodyToken,
  type AnnotationFormFooterProps,
  type SuggestBodyProps,
} from "@langwatch/annotation-client";
import { uiDeclarations, type UiDeclarations } from "@langwatch/browser-host/declarations";
/**
 * A suggested output is stored as a correction to the trace, so writing one has to make
 * the drawer's copy of that correction stale.
 * @vitest-environment jsdom
 */
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { cleanup, fireEvent, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from "vitest";
import "@testing-library/jest-dom/vitest";

type MutationOptions = { onSuccess?: () => void; onError?: () => void };

const mocks = vi.hoisted(() => ({
  create: vi.fn(),
  update: vi.fn(),
  remove: vi.fn(),
  invalidateAnnotations: vi.fn(),
  invalidateAnnotationFeed: vi.fn(),
  invalidateOverlay: vi.fn(),
  existingAnnotations: [] as unknown[],
}));

const declarations: { current: UiDeclarations | undefined } = vi.hoisted(() => ({
  current: undefined,
}));

vi.mock("@langwatch/browser-host/capabilities", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useUiDeclarations: () => declarations.current,
}));

vi.mock("../../../../../../behavior/use-organization-team-project.ts", () => ({
  useOrganizationTeamProject: () => ({ project: { id: "project-1" } }),
}));

vi.mock("../../../../../../behavior/trace-host.ts", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTraceHost: () => ({ hasPermission: () => true }),
}));

vi.mock("@langwatch/design-system/toaster", () => ({ toaster: { create: vi.fn() } }));

vi.mock("../../../../../../behavior/trace-api.ts", () => ({
  api: {
    useUtils: () => ({
      annotation: {
        getByTraceId: { invalidate: mocks.invalidateAnnotations },
        getByTraceIds: { invalidate: mocks.invalidateAnnotationFeed },
      },
      traceEditOverlay: {
        getByTraceId: { invalidate: mocks.invalidateOverlay },
      },
    }),
    annotation: {
      getByTraceId: {
        useQuery: () => ({ data: mocks.existingAnnotations }),
      },
      create: {
        useMutation: () => ({ mutate: mocks.create, isLoading: false }),
      },
      updateByTraceId: {
        useMutation: () => ({ mutate: mocks.update, isLoading: false }),
      },
      deleteById: {
        useMutation: () => ({ mutate: mocks.remove, isLoading: false }),
      },
    },
    annotationScore: {
      getAllActive: { useQuery: () => ({ data: [], isLoading: false }) },
    },
  },
}));

const { AnnotationPopover } = await import("../annotation-popover.tsx");
const { useAnnotationMutations } = await import("../use-annotation-form.ts");

const TRACE = "trace-1";

/** Annotation's form controls as it lends them: save in the footer, delete in the body. */
const annotationLends = uiDeclarations([
  {
    name: "annotation",
    installation: {
      capabilities: {},
      lends: [
        {
          token: SuggestBodyToken,
          load: async () => ({
            default: ({ state }: SuggestBodyProps) => (
              <>
                <textarea
                  aria-label="Suggested output"
                  value={state.expectedOutput}
                  onChange={(event) => state.setExpectedOutput(event.target.value)}
                />
                {state.isEdit && state.hasExisting ? (
                  <button
                    type="button"
                    aria-label="Delete annotation"
                    onClick={state.handleDelete}
                  />
                ) : null}
              </>
            ),
          }),
        },
        {
          token: AnnotationFormFooterToken,
          load: async () => ({
            default: ({ state }: AnnotationFormFooterProps) => (
              <button type="button" onClick={state.handleSave} disabled={state.isSaveBlocked}>
                {state.isEdit ? "Update" : "Save"}
              </button>
            ),
          }),
        },
      ],
    },
  },
]);

function suggestPopover({
  traceId = TRACE,
  output = "the original answer",
  annotationId,
}: {
  traceId?: string;
  output?: string;
  annotationId?: string;
} = {}) {
  return (
    <AnnotationPopover
      traceId={traceId}
      output={output}
      mode="suggest"
      annotationId={annotationId}
      open
      onOpenChange={vi.fn()}
      trigger={<button type="button">Suggest</button>}
    />
  );
}

function renderSuggest({ annotationId }: { annotationId?: string } = {}) {
  return renderWithDesignSystem(suggestPopover({ annotationId }));
}

/** The trace's stored correction, as the invalidation would name it. */
const THIS_TRACES_CORRECTION = { projectId: "project-1", traceId: TRACE };

/**
 * Run the popover's save path to completion: render, submit, and let the
 * mutation report success the way the server would.
 */
async function submitAndSucceed({
  buttonName,
  mutation,
  annotationId,
}: {
  buttonName: string;
  mutation: Mock;
  annotationId?: string;
}) {
  renderSuggest({ annotationId });
  fireEvent.click(await screen.findByRole("button", { name: buttonName }, { timeout: 5_000 }));
  const options = mutation.mock.calls[0]?.[1] as MutationOptions;
  options.onSuccess?.();
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.existingAnnotations = [];
  declarations.current = annotationLends;
});

afterEach(cleanup);

describe("given a reviewer suggesting a correction on a trace", () => {
  describe("when the suggestion is saved", () => {
    /** @scenario "Saving builds on the correction as it stands" */
    it("makes the trace's stored correction stale", async () => {
      await submitAndSucceed({ buttonName: "Save", mutation: mocks.create });

      expect(mocks.invalidateAnnotations).toHaveBeenCalled();
      expect(mocks.invalidateOverlay).toHaveBeenCalledWith(THIS_TRACES_CORRECTION);
    });

    /** @scenario "Saving, updating, or deleting an annotation refreshes the batched annotation feed" */
    it("refreshes the batched annotation feed the conversation counts from", async () => {
      await submitAndSucceed({ buttonName: "Save", mutation: mocks.create });

      expect(mocks.invalidateAnnotationFeed).toHaveBeenCalled();
    });
  });
});

describe("given a suggestion typed on one trace and not saved", () => {
  describe("when the open form moves to another trace", () => {
    /** @scenario "Text typed for one trace is not carried to the next" */
    it("starts from the next trace's own output, and saves that", async () => {
      const { rerender } = renderSuggest();
      const field = await screen.findByLabelText("Suggested output", {}, { timeout: 5_000 });
      fireEvent.change(field, { target: { value: "typed for the first trace" } });

      rerender(suggestPopover({ output: "the original answer, read again" }));
      expect(screen.getByLabelText("Suggested output")).toHaveValue("typed for the first trace");

      rerender(suggestPopover({ traceId: "trace-2", output: "the second answer" }));
      expect(screen.getByLabelText("Suggested output")).toHaveValue("the second answer");

      fireEvent.click(await screen.findByRole("button", { name: "Save" }));
      expect(mocks.create).toHaveBeenCalledWith(
        expect.objectContaining({ traceId: "trace-2", expectedOutput: "the second answer" }),
        expect.anything(),
      );
    });
  });
});

describe("given an annotation opened for editing before its read settles", () => {
  // `existingAnnotations` stays empty, which is what the read looks like
  // while it is still in flight.

  /** @scenario "Saving an edit before the annotation is read writes nothing" */
  it("writes nothing rather than creating a second annotation", () => {
    const { result } = renderHook(() =>
      useAnnotationMutations({
        draftId: 1,
        traceId: TRACE,
        mode: "suggest",
        annotationId: "annotation-1",
        enabled: true,
        onDone: vi.fn(),
        onSuggestionLeftOut: vi.fn(),
      }),
    );

    result.current.save({
      comment: "",
      expectedOutput: "a correction",
      scoreOptions: {},
    });

    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.update).not.toHaveBeenCalled();
    expect(result.current.isSaveBlocked).toBe(true);
  });

  /** @scenario "Saving an edit before the annotation is read writes nothing" */
  it("says so on the save control", async () => {
    renderSuggest({ annotationId: "annotation-1" });

    expect(await screen.findByRole("button", { name: "Update" })).toBeDisabled();
  });
});

describe("given a suggestion the reviewer had already made", () => {
  beforeEach(() => {
    mocks.existingAnnotations = [
      {
        id: "annotation-1",
        comment: "",
        expectedOutput: "an earlier suggestion",
        scoreOptions: {},
      },
    ];
  });

  describe("when it is changed", () => {
    /** @scenario "Saving builds on the correction as it stands" */
    it("makes the trace's stored correction stale", async () => {
      await submitAndSucceed({
        buttonName: "Update",
        mutation: mocks.update,
        annotationId: "annotation-1",
      });

      expect(mocks.invalidateAnnotations).toHaveBeenCalled();
      expect(mocks.invalidateOverlay).toHaveBeenCalledWith(THIS_TRACES_CORRECTION);
    });

    /** @scenario "Saving, updating, or deleting an annotation refreshes the batched annotation feed" */
    it("refreshes the batched annotation feed the conversation counts from", async () => {
      await submitAndSucceed({
        buttonName: "Update",
        mutation: mocks.update,
        annotationId: "annotation-1",
      });

      expect(mocks.invalidateAnnotationFeed).toHaveBeenCalled();
    });
  });

  describe("when it is deleted", () => {
    /** @scenario "Saving builds on the correction as it stands" */
    it("makes the trace's stored correction stale", async () => {
      await submitAndSucceed({
        buttonName: "Delete annotation",
        mutation: mocks.remove,
        annotationId: "annotation-1",
      });

      expect(mocks.invalidateAnnotations).toHaveBeenCalled();
      expect(mocks.invalidateOverlay).toHaveBeenCalledWith(THIS_TRACES_CORRECTION);
    });

    /** @scenario "Saving, updating, or deleting an annotation refreshes the batched annotation feed" */
    it("refreshes the batched annotation feed the conversation counts from", async () => {
      await submitAndSucceed({
        buttonName: "Delete annotation",
        mutation: mocks.remove,
        annotationId: "annotation-1",
      });

      expect(mocks.invalidateAnnotationFeed).toHaveBeenCalled();
    });
  });
});
