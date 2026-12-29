import type {
  AnnotationAnchorColumns,
  AnnotationMode,
  ScoreOptions,
} from "@langwatch/annotation-contract";
import { defineSlice } from "@langwatch/browser-host/global-store";

/** What the reviewer is writing, and which part of the trace it is about. */
export interface AnnotationDraft extends AnnotationAnchorColumns {
  /** New each time a composer opens, so a late answer can tell its own draft from a later one. */
  draftId: number;
  traceId: string;
  mode: AnnotationMode;
  /** Set when the draft edits an annotation that already exists. */
  annotationId?: string;
  /** Set once the draft was saved without its suggestion, so saving again updates that one. */
  savedAnnotationId?: string;
  comment: string;
  expectedOutput: string;
  scoreOptions: ScoreOptions;
  /**
   * Whether an edit draft has already taken its values from the stored
   * annotation. The composer reads the annotation asynchronously, so without
   * this the seeding effect would keep firing and overwrite every keystroke.
   */
  seededFromExisting: boolean;
}

export interface OpenAnnotationDraftParams extends AnnotationAnchorColumns {
  traceId: string;
  mode: AnnotationMode;
  /** Opens the composer on an existing annotation instead of a new one. */
  annotationId?: string;
  /** The turn's current output, which a suggestion starts from. */
  output?: string | null;
}

/** What a draft is about: the trace, and the part of it the comment points at. */
type AnnotationDraftTarget = AnnotationAnchorColumns & {
  traceId: string;
};

interface AnnotationDraftState {
  draft: AnnotationDraft | null;
  lastDraftId: number;
  openDraft: (params: OpenAnnotationDraftParams) => void;
  patchDraft: (
    patch: Partial<
      Omit<
        AnnotationDraft,
        "draftId" | "traceId" | "mode" | "annotationId" | keyof AnnotationAnchorColumns
      >
    >,
  ) => void;
  closeDraft: () => void;
}

/**
 * The one annotation being written, wherever it is being written from.
 */
export const useAnnotationDraftStore = defineSlice<AnnotationDraftState>({
  name: "trace:annotation-draft",
  create: (set) => ({
    draft: null,
    lastDraftId: 0,
    openDraft: ({ traceId, mode, annotationId, output, anchorKind, anchorId, anchorPath }) =>
      set(({ lastDraftId }) => ({
        lastDraftId: lastDraftId + 1,
        draft: {
          draftId: lastDraftId + 1,
          traceId,
          mode,
          annotationId,
          anchorKind,
          anchorId,
          anchorPath,
          comment: "",
          // A correction is an edit of what the model actually said, so the
          // field starts as that output rather than empty. Same starting point
          // the popover composer uses.
          expectedOutput: mode === "suggest" ? (output ?? "") : "",
          scoreOptions: {},
          seededFromExisting: false,
        },
      })),
    patchDraft: (patch) =>
      set((state) => (state.draft ? { draft: { ...state.draft, ...patch } } : state)),
    closeDraft: () => set({ draft: null }),
  }),
});

/**
 * Whether a draft belongs in the rail beside a conversation turn.
 */
export function isTurnRailDraft(
  draft: Pick<AnnotationDraftTarget, "traceId" | "anchorKind" | "anchorId">,
): boolean {
  if (!draft.anchorKind) return true;
  return draft.anchorKind === "field" && draft.anchorId === draft.traceId;
}

/**
 * Whether two comments are about the same part of the trace.
 */
export function isSameAnnotationTarget(
  a: AnnotationDraftTarget,
  b: AnnotationDraftTarget,
): boolean {
  return (
    a.traceId === b.traceId &&
    (a.anchorKind ?? null) === (b.anchorKind ?? null) &&
    (a.anchorId ?? null) === (b.anchorId ?? null) &&
    (a.anchorPath ?? null) === (b.anchorPath ?? null)
  );
}
