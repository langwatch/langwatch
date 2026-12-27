/**
 * Undo of what Langy wrote in How to judge, beside the deploy label of an evaluator.
 * @see modules/monitor/specs/online-evaluation-editor-filled-in-by-langy.feature
 */
import {
  editAsLangy,
  type EditorDraft,
  openedDraftOf,
  type SavedEvaluator,
  setLabel,
} from "@langwatch/monitor-contract/draft";
import { describe, expect, it } from "vitest";

import { langyMarksOf } from "../langy-marks.ts";

const evaluator = (id: string): SavedEvaluator => ({ id, name: id, type: "code", config: {} });

const withEvaluator = (draft: EditorDraft, id: string): EditorDraft => {
  const { form } = draft;
  const judge = { ...form.judge.judge, engine: "specialised", saved: evaluator(id) } as const;
  const revision = draft.revision + 1;
  const changedAt = { ...draft.changedAt, "judge.engine": revision, "judge.saved": revision };
  return {
    ...draft,
    revision,
    changedAt,
    form: { ...form, judge: { ...form.judge, judge } },
  };
};

const undoJudge = (draft: EditorDraft): EditorDraft => {
  const seen = { draft };
  const held = {
    opening: "a",
    draft,
    edit: (to: (now: EditorDraft) => EditorDraft) => {
      seen.draft = to(seen.draft);
    },
  };
  const selection = { level: "trace", variables: ["input"] } as const;
  const followExamples = () => undefined;
  langyMarksOf({ held, selection, origin: undefined, followExamples }).judge.undo();
  return seen.draft;
};

const start = setLabel({
  draft: withEvaluator(
    openedDraftOf({
      query: { projectId: "project_1", timezone: "Europe/Amsterdam" },
      form: { followsDefaults: true },
    }),
    "evaluator_a",
  ),
  label: "production",
});

describe("undoing the evaluator Langy picked", () => {
  it("brings back the evaluator with its label", () => {
    const written = editAsLangy({
      draft: start,
      words: undefined,
      to: (draft) => setLabel({ draft: withEvaluator(draft, "evaluator_b"), label: undefined }),
    });

    const { form } = undoJudge(written);
    expect(form.judge.judge.saved?.id).toBe("evaluator_a");
    expect(form.label).toBe("production");
  });

  it("does not put the label the member picked on the evaluator before", () => {
    const written = editAsLangy({
      draft: start,
      words: undefined,
      to: (draft) => setLabel({ draft: withEvaluator(draft, "evaluator_b"), label: undefined }),
    });
    const labelled = setLabel({ draft: written, label: "staging" });

    const { form } = undoJudge(labelled);
    expect(form.judge.judge.saved?.id).toBe("evaluator_a");
    expect(form.label).toBeUndefined();
  });
});
