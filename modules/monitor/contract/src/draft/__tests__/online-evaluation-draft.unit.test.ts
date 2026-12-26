/**
 * The editor's draft as one value: what each edit changes and marks, and what the page corrects.
 * @see modules/monitor/specs/online-evaluation-editor-draft.feature
 */
import { describe, expect, it } from "vitest";

import {
  acceptQuery,
  editJudge,
  editParts,
  fillModel,
  setLevel,
  setName,
  setSample,
  writeQuery,
} from "../online-evaluation-draft-edits.ts";
import { openedDraftOf, shownJudgeOf } from "../online-evaluation-draft-fields.ts";
import type { EditorDraft } from "../online-evaluation-draft.ts";
import { DEFAULT_JUDGE, withPrompt, type JudgeDraft } from "../online-evaluation-judge.ts";

const NAMES = ["input", "output"];
const GIVEN = NAMES.map((name) => ({ name, expression: name }));
const SELECTION = { level: "trace", variables: NAMES } as const;

const opened = (judge: Partial<JudgeDraft> = {}): EditorDraft =>
  openedDraftOf({
    query: { projectId: "project_1", timezone: "Europe/Amsterdam" },
    form: {
      name: "Answers",
      followsDefaults: true,
      judge: { ...DEFAULT_JUDGE, engine: "llm_judge", llmModel: "openai/gpt-5.5", ...judge },
    },
  });

const shownOf = (draft: EditorDraft) => shownJudgeOf({ draft, variables: NAMES });

/** What the words show while they hold the whole query. */
const inWords = (draft: EditorDraft) => ({
  parts: draft.what.words?.parts ?? { conditions: [], variables: [] },
  isEditableInWords: draft.what.words !== undefined,
});

describe("an edit of the draft", () => {
  /** @scenario "Each edit of the draft marks the fields it changed" */
  it("marks what it changed at a new revision", () => {
    const named = setName({ draft: opened(), name: "Refunds" });
    const shown = shownOf(named);
    const next = withPrompt({ judge: shown, prompt: "Is {{output}} polite?" });
    const draft = editJudge({ draft: named, shown, next, selection: SELECTION });

    expect(draft.revision).toBe(2);
    expect(draft.changedAt).toEqual({ name: 1, "judge.prompt": 2 });
    expect(shownOf(draft).prompt).toBe("Is {{output}} polite?");
  });

  /** @scenario "An edit that changes nothing leaves the draft as it was" */
  it("is the same draft when nothing changed", () => {
    const draft = opened();
    expect(setName({ draft, name: "Answers" })).toBe(draft);
    expect(setSample({ draft, sample: 1 })).toBe(draft);
    const shown = shownOf(draft);
    expect(editJudge({ draft, shown, next: { ...shown }, selection: SELECTION })).toBe(draft);
  });

  /** @scenario "Two edits of different judge settings both stay" */
  it("applies only the judge settings that differ from the ones shown", () => {
    const start = opened();
    const shown = shownOf(start);
    const prompted = editJudge({
      draft: start,
      shown,
      next: withPrompt({ judge: shown, prompt: "Is {{output}} short?" }),
      selection: SELECTION,
    });
    // The menu was drawn before the prompt changed, so its judge still holds the old prompt.
    const draft = editJudge({
      draft: prompted,
      shown,
      next: { ...shown, llmModel: "openai/gpt-5.5-mini" },
      selection: SELECTION,
    });

    expect(shownOf(draft)).toMatchObject({
      prompt: "Is {{output}} short?",
      llmModel: "openai/gpt-5.5-mini",
    });
    expect(draft.changedAt).toEqual({ "judge.prompt": 1, "judge.llmModel": 2 });
  });
});

describe("what the page corrects by itself", () => {
  /** @scenario "The prompt following the query is no change of the member's" */
  it("moves a renamed variable into the prompt and marks nothing", () => {
    const start = opened({ prompt: "Is {{output}} polite?" });
    const read = acceptQuery({ draft: start, given: GIVEN, selection: SELECTION });
    const given = [GIVEN[0]!, { name: "answer", expression: "output" }];
    const selection = { level: "trace", variables: ["input", "answer"] } as const;
    const draft = acceptQuery({ draft: read, given, selection });

    expect(shownJudgeOf({ draft, variables: selection.variables }).prompt).toBe(
      "Is {{answer}} polite?",
    );
    expect(draft).toMatchObject({ revision: 0, changedAt: {} });
    expect(acceptQuery({ draft, given, selection })).toBe(draft);
  });

  /** @scenario "A model filled in by itself is no change of the member's" */
  it("fills in the empty model and marks nothing", () => {
    const fill = { model: "openai/gpt-5.5", selection: SELECTION };
    const draft = fillModel({ draft: opened({ llmModel: "" }), ...fill });

    expect(shownOf(draft).llmModel).toBe("openai/gpt-5.5");
    expect(draft).toMatchObject({ revision: 0, changedAt: {} });
    expect(fillModel({ draft, ...fill })).toBe(draft);
  });
});

describe("a level change", () => {
  /** @scenario "Going back to a level brings back the query it had" */
  it("brings back the query the level had", () => {
    const start = opened();
    const parts = { conditions: [], variables: [{ name: "output", expression: "output" }] };
    const written = editParts({ draft: start, parts });
    const conversation = setLevel({
      draft: written,
      choice: "conversation",
      shown: inWords(written),
    });
    expect(conversation.what.query).toContain("FROM conversations");

    const back = setLevel({
      draft: conversation,
      choice: "trace",
      shown: inWords(conversation),
    });
    expect(back.what.query).toBe(written.what.query);
    expect(back.changedAt).toEqual({ query: 3, level: 3 });
  });

  /** @scenario "A query beyond words stays as written when the level changes" */
  it("keeps a query the words cannot hold", () => {
    const query = "SELECT output FROM traces GROUP BY output";
    const written = writeQuery({ draft: opened(), query });
    const draft = setLevel({ draft: written, choice: "conversation", shown: inWords(written) });

    expect(draft.what).toMatchObject({ level: "conversation", query });
  });
});
