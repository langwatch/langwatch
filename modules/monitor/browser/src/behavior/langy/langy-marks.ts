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
  undoLangyChanges,
} from "@langwatch/monitor-contract/draft";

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

export function langyMarksOf({
  held,
  selection,
}: {
  held: HeldDraft<EditorDraft>;
  /** What the query gives the judge now. */
  selection: QuerySelection;
}): LangyMarks {
  const lit = Object.keys(langyChangesOf(held.draft)) as DraftField[];
  const markOf = (fields: readonly DraftField[]): LangyMark => ({
    isLit: fields.length > 0,
    keep: () => held.edit((draft) => keepLangyChanges({ draft, fields })),
    undo: () => held.edit((draft) => undoLangyChanges({ draft, fields, selection })),
  });
  return {
    name: markOf(lit.filter((field) => field === "name")),
    judge: markOf(lit.filter(isJudgeField)),
    sample: markOf(lit.filter((field) => field === "sample")),
    dailyCap: markOf(lit.filter((field) => field === "dailyCapUsd")),
  };
}
