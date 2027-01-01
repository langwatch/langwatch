/**
 * What Langy wrote around the query, part by part of the form, each with its Keep and Undo. What
 * to evaluate has its own row for them.
 * @see modules/monitor/specs/online-evaluation-editor-filled-in-by-langy.feature
 */
import {
  type DraftField,
  type EditorDraft,
  keepLangyChanges,
  langyChangesOf,
  type QuerySelection,
  setLabel,
  undoLangyChanges,
} from "@langwatch/monitor-contract/draft";

import type { EditOrigin } from "../../model/online-evaluation-edit.ts";
import { labelAfterJudge } from "../../model/online-evaluation-evaluator-target.ts";
import type { HeldDraft } from "../open-drafts.store.ts";

/** One part of the form as Langy left it. */
export type LangyMark = Readonly<{
  /** Whether it still holds what Langy wrote, not kept, undone or changed since. */
  isLit: boolean;
  keep: () => void;
  undo: () => void;
}>;

export type LangyMarks = Readonly<Record<"name" | "judge" | "sample" | "dailyCap", LangyMark>>;

/** Whether a field is set in How to judge: a setting of the judge or the version it runs. */
function isJudgeField(field: DraftField): boolean {
  return field.startsWith("judge.") || field === "evaluatorLabel";
}

type Undoing = Readonly<{
  /** What the query gives the judge now. */
  selection: QuerySelection;
  origin: EditOrigin | undefined;
}>;

/** A draft before and after a change made outside the form's own setters. */
export type DraftStep = Readonly<{ before: EditorDraft; after: EditorDraft }>;

/** The fields as they were before Langy; a deploy label never goes along to another evaluator. */
function undoneOf({
  draft,
  fields,
  selection,
  origin,
}: Undoing & { draft: EditorDraft; fields: readonly DraftField[] }): EditorDraft {
  const undone = undoLangyChanges({ draft, fields, selection });
  // The form the label left in place was set in.
  const labelled = langyChangesOf(draft).evaluatorLabel?.from.form ?? draft.form;
  const label = labelAfterJudge({
    label: undone.form.label,
    judge: labelled.judge.judge,
    next: undone.form.judge.judge,
    origin,
  });
  return fields.some(isJudgeField) ? setLabel({ draft: undone, label }) : undone;
}

export function langyMarksOf({
  held,
  followExamples,
  ...undoing
}: Undoing & {
  held: HeldDraft<EditorDraft>;
  /** Shows the examples of the version an Undo goes back to. */
  followExamples: (step: DraftStep) => void;
}): LangyMarks {
  const lit = Object.keys(langyChangesOf(held.draft)) as DraftField[];
  const undo = (fields: readonly DraftField[]) => {
    const steps: DraftStep[] = [];
    held.edit((draft) => {
      const after = undoneOf({ draft, fields, ...undoing });
      steps.push({ before: draft, after });
      return after;
    });
    steps.forEach(followExamples);
  };
  const markOf = (fields: readonly DraftField[]): LangyMark => ({
    isLit: fields.length > 0,
    keep: () => held.edit((draft) => keepLangyChanges({ draft, fields })),
    undo: () => undo(fields),
  });
  return {
    name: markOf(lit.filter((field) => field === "name")),
    judge: markOf(lit.filter(isJudgeField)),
    sample: markOf(lit.filter((field) => field === "sample")),
    dailyCap: markOf(lit.filter((field) => field === "dailyCapUsd")),
  };
}
