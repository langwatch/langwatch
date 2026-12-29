import {
  readAnnotationScoreOptions,
  type AnnotationDraftValues,
  type AnnotationFormState,
  type AnnotationMutations,
  type AnnotationReviewSaved,
  type PopoverAnnotationFormInput,
  type TraceAnnotation,
  type AnnotationAnchorColumns,
  type AnnotationMode,
  type ScoreOptions,
  describeAnnotationAnchor,
} from "@langwatch/annotation-contract";
import { toaster } from "@langwatch/design-system/toaster";
import { useEffect, useMemo, useState } from "react";

import { api } from "../../../../../behavior/trace-api.ts";
import { useOrganizationTeamProject } from "../../../../../behavior/use-organization-team-project.ts";
import { useAnnotationQueueSessionStore } from "../../../../../features/annotation/behavior/annotation-queue-session.store.ts";
import { useAnnotationSessionStore } from "../../../../../features/annotation/behavior/annotation-session.store.ts";
import { showErrorToast } from "../../../errors/index.ts";
import { useAnnotationInvalidation } from "../../../use-annotation-invalidation.ts";

/** The toast-and-invalidate pair every annotation write ends on. */
function saveCallbacks({
  isEdit,
  invalidateTraceReads,
  onDone,
}: {
  isEdit: boolean;
  invalidateTraceReads: () => void;
  onDone: () => void;
}) {
  return {
    onSuccess: (saved?: Pick<AnnotationReviewSaved, "suggestionNotice">) => {
      invalidateTraceReads();
      const notice = saved?.suggestionNotice;
      toaster.create({
        title: isEdit ? "Annotation updated" : "Annotation saved",
        type: notice ? "warning" : "success",
        ...(notice ? { description: notice.message } : {}),
      });
      onDone();
    },
    // A refusal the server can name (the aggregate's read-only answer among
    // them) reads as its registered copy; anything else keeps this title.
    onError: (error: unknown) =>
      showErrorToast({ error, fallbackTitle: "Could not save annotation" }),
  };
}

function annotationPayload({
  projectId,
  traceId,
  mode,
  values,
}: {
  projectId: string;
  traceId: string;
  mode: AnnotationMode;
  values: AnnotationDraftValues;
}) {
  return {
    projectId,
    traceId,
    comment: values.comment,
    scoreOptions: stripUnratedScores(values.scoreOptions),
    // Rating a turn says nothing about its suggested output, so the field is
    // left out rather than sent empty, which would withdraw the suggestion.
    expectedOutput: mode === "suggest" ? values.expectedOutput : undefined,
  };
}

function recordCreatedAnnotation(traceId: string): void {
  useAnnotationSessionStore.getState().recordSaved();
  // Annotating a turn is what a sitting at the queue is for, so the
  // trace it was left on is counted into that sitting by the act of
  // annotating it.
  const queueSession = useAnnotationQueueSessionStore.getState();
  if (queueSession.active) queueSession.noteAnnotationSaved(traceId);
}

/**
 * Reads and writes for one turn's annotation: the annotation being edited, the
 * project's active score keys, and the create / update / delete calls with their toasts
 * and cache invalidation.
 */
export function useAnnotationMutations({
  traceId,
  mode,
  annotationId,
  enabled,
  onDone,
  anchorKind,
  anchorId,
  anchorPath,
}: {
  traceId: string;
  mode: AnnotationMode;
  annotationId?: string;
  enabled: boolean;
  onDone: () => void;
} & AnnotationAnchorColumns): AnnotationMutations {
  const { project } = useOrganizationTeamProject();
  const invalidateTraceReads = useAnnotationInvalidation({ traceId });

  const annotationsForTrace = api.annotation.getByTraceId.useQuery(
    { projectId: project?.id ?? "", traceId },
    { enabled: !!project?.id && enabled },
  );

  const existing = useMemo(
    () => annotationsForTrace.data?.find((a) => a.id === annotationId),
    [annotationsForTrace.data, annotationId],
  );

  const isEdit = !!annotationId;
  // The annotation being edited has to be in hand before it can be written
  // back: saving without it would fall through to create and leave the turn
  // carrying the same annotation twice, or the same trace two corrections.
  const isSaveBlocked = isEdit && !existing;

  const scores = api.annotationScore.getAllActive.useQuery(
    { projectId: project?.id ?? "" },
    { enabled: !!project?.id && enabled },
  );

  const create = api.annotation.create.useMutation();
  const update = api.annotation.updateByTraceId.useMutation();
  const remove = api.annotation.deleteById.useMutation();

  const save = (values: AnnotationDraftValues) => {
    if (!project?.id || isSaveBlocked) return;
    const payload = annotationPayload({ projectId: project.id, traceId, mode, values });
    const { onSuccess, onError } = saveCallbacks({
      isEdit,
      invalidateTraceReads,
      onDone,
    });
    if (existing) {
      // The anchor is not sent back: editing a comment changes what it says,
      // never what it is about, so pointing it somewhere else is a delete and
      // a new comment.
      update.mutate({ ...payload, id: existing.id }, { onSuccess, onError });
    } else {
      create.mutate(
        { ...payload, anchorKind, anchorId, anchorPath },
        {
          onSuccess: (saved) => {
            recordCreatedAnnotation(traceId);
            onSuccess(saved);
          },
          onError,
        },
      );
    }
  };

  const removeExisting = () => {
    if (!project?.id || !existing) return;
    remove.mutate(
      { projectId: project.id, annotationId: existing.id },
      {
        onSuccess: () => {
          invalidateTraceReads();
          toaster.create({ title: "Annotation deleted", type: "success" });
          onDone();
        },
        onError: (error: unknown) =>
          showErrorToast({
            error,
            fallbackTitle: "Could not delete annotation",
          }),
      },
    );
  };

  return {
    existing,
    isEdit,
    hasExisting: !!existing,
    scores,
    isSaving: create.isPending || update.isPending,
    isDeleting: remove.isPending,
    isSaveBlocked,
    save,
    remove: removeExisting,
  };
}

/**
 * Only the score keys the reviewer actually rated. A key they opened and left
 * blank is not a rating, and storing it would show up as an empty score on the
 * annotation.
 */
function stripUnratedScores(scoreOptions: ScoreOptions): ScoreOptions {
  return Object.fromEntries(
    Object.entries(scoreOptions).filter(([, v]) => {
      if (v.value === "" || v.value == null) return false;
      if (Array.isArray(v.value) && v.value.length === 0) return false;
      return true;
    }),
  );
}

/**
 * What a form starts out holding. Editing an annotation reads its stored
 * values; a new one starts blank, except that suggesting pre-fills the trace's
 * current output so the reviewer corrects it in place.
 */
function seedDraftValues({
  existing,
  mode,
  output,
}: {
  existing: TraceAnnotation | undefined;
  mode: AnnotationMode;
  output?: string | null;
}): AnnotationDraftValues {
  if (existing) {
    return {
      comment: existing.comment ?? "",
      expectedOutput: existing.expectedOutput ?? "",
      scoreOptions: readAnnotationScoreOptions(existing.scoreOptions),
    };
  }
  return {
    comment: "",
    expectedOutput: mode === "suggest" ? (output ?? "") : "",
    scoreOptions: {},
  };
}

/**
 * Popover-flavoured form state: draft values live in local state and are
 * seeded each time the popover opens, on top of the shared server half.
 */
export function usePopoverAnnotationForm(props: PopoverAnnotationFormInput): AnnotationFormState {
  const mutations = useAnnotationMutations({
    traceId: props.traceId,
    mode: props.mode,
    annotationId: props.annotationId,
    enabled: props.open,
    onDone: () => props.onOpenChange(false),
    anchorKind: props.anchorKind,
    anchorId: props.anchorId,
    anchorPath: props.anchorPath,
  });
  const { isEdit, existing } = mutations;

  const [comment, setComment] = useState("");
  const [expectedOutput, setExpectedOutput] = useState("");
  const [scoreOptions, setScoreOptions] = useState<ScoreOptions>({});

  // Seed local form state when the popover opens.
  useEffect(() => {
    if (!props.open) return;
    const seed = seedDraftValues({
      existing: isEdit ? existing : undefined,
      mode: props.mode,
      output: props.output,
    });
    setComment(seed.comment);
    setExpectedOutput(seed.expectedOutput);
    setScoreOptions(seed.scoreOptions);
  }, [props.open, isEdit, existing, props.mode, props.output]);

  return {
    comment,
    setComment,
    expectedOutput,
    setExpectedOutput,
    scoreOptions,
    setScoreOptions,
    scores: mutations.scores,
    isEdit,
    isSaving: mutations.isSaving,
    isDeleting: mutations.isDeleting,
    hasExisting: mutations.hasExisting,
    isSaveBlocked: mutations.isSaveBlocked,
    anchorLabel: describeAnnotationAnchor({
      anchor: {
        anchorKind: props.anchorKind ?? null,
        anchorId: props.anchorId ?? null,
        anchorPath: props.anchorPath ?? null,
      },
      traceId: props.traceId,
    }),
    suggestTarget: props.anchorPath === "input" ? "input" : "output",
    handleSave: () => mutations.save({ comment, expectedOutput, scoreOptions }),
    handleDelete: mutations.remove,
    onCancel: () => props.onOpenChange(false),
    mode: props.mode,
  };
}
