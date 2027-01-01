/**
 * What Langy wrote into a draft, and how the member keeps it, undoes it or types over it.
 * @see modules/monitor/specs/online-evaluation-editor-filled-in-by-langy.feature
 */
import { describe, expect, it } from "vitest";

import {
  acceptQuery,
  editJudge,
  replaceExamples,
  setLevel,
  setName,
  setSample,
  writeQuery,
} from "../online-evaluation-draft-edits.ts";
import { openedDraftOf, shownJudgeOf } from "../online-evaluation-draft-fields.ts";
import type { DraftField, EditorDraft } from "../online-evaluation-draft.ts";
import { DEFAULT_JUDGE, withPrompt, type JudgeDraft } from "../online-evaluation-judge.ts";
import {
  editAsLangy,
  keepLangyChanges,
  langyChangesOf,
  langyQueryChangesOf,
  undoLangyChanges,
} from "../online-evaluation-langy-changes.ts";

const NAMES = ["input", "output"];
const GIVEN = NAMES.map((name) => ({ name, expression: name }));
const SELECTION = { level: "trace", variables: NAMES } as const;
const JUDGE_FIELDS: readonly DraftField[] = ["judge.prompt", "judge.llmModel", "judge.messages"];

const opened = (): EditorDraft =>
  acceptQuery({
    draft: openedDraftOf({
      query: { projectId: "project_1", timezone: "Europe/Amsterdam" },
      form: {
        name: "Answers",
        followsDefaults: true,
        judge: { ...DEFAULT_JUDGE, engine: "llm_judge", llmModel: "openai/gpt-5.5" },
      },
    }),
    given: GIVEN,
    selection: SELECTION,
  });

const shownOf = (draft: EditorDraft) => shownJudgeOf({ draft, variables: NAMES });

const withJudge = (draft: EditorDraft, to: (judge: JudgeDraft) => JudgeDraft): EditorDraft => {
  const shown = shownOf(draft);
  return editJudge({ draft, shown, next: to(shown), selection: SELECTION });
};

const prompted = (draft: EditorDraft, prompt: string) =>
  withJudge(draft, (judge) => withPrompt({ judge, prompt }));

const asLangy = (draft: EditorDraft, to: (draft: EditorDraft) => EditorDraft) =>
  editAsLangy({ draft, words: undefined, to });

const litOf = (draft: EditorDraft) => Object.keys(langyChangesOf(draft));

const undo = (draft: EditorDraft, fields: readonly DraftField[]) =>
  undoLangyChanges({ draft, fields, selection: SELECTION });

const QUERY = "SELECT input, output FROM traces WHERE cost > 1";

describe("undoing what Langy wrote", () => {
  /** @scenario "Undo brings back what was there before Langy" */
  it("brings back the query, its words and the judge", () => {
    const start = opened();
    const written = asLangy(start, (draft) =>
      prompted(writeQuery({ draft, query: QUERY }), "Is {{output}} an apology?"),
    );
    expect(litOf(written)).toEqual(["query", "judge.prompt"]);

    const draft = undo(written, ["query", ...JUDGE_FIELDS]);
    expect(draft.what).toEqual(start.what);
    expect(draft.form).toEqual(start.form);
    expect(litOf(draft)).toEqual([]);
  });

  /** @scenario "Undo of the share leaves it the page's own, as it was before Langy" */
  it("takes the share back with who set it", () => {
    const withEngine = (draft: EditorDraft, engine: JudgeDraft["engine"]) =>
      withJudge(draft, (judge) => ({ ...judge, engine }));
    const agent = withEngine(opened(), "agent");
    const written = asLangy(agent, (draft) => setSample({ draft, sample: 0.5 }));

    const draft = undo(written, ["sample"]);
    expect(draft.form.sample).toBe(0.02);
    expect(withEngine(draft, "llm_judge").form.sample).toBe(1);
  });

  /** @scenario "Undo leaves a field the member changed after Langy" */
  it("leaves the prompt the member wrote over Langy's", () => {
    const written = asLangy(opened(), (draft) =>
      prompted(
        withJudge(draft, (judge) => ({ ...judge, llmModel: "openai/gpt-5.5-mini" })),
        "Is {{output}} an apology?",
      ),
    );
    const typed = prompted(written, "Is {{output}} a real apology?");
    expect(litOf(typed)).toEqual(["judge.llmModel"]);

    expect(shownOf(undo(typed, JUDGE_FIELDS))).toMatchObject({
      prompt: "Is {{output}} a real apology?",
      llmModel: "openai/gpt-5.5",
    });
  });

  /** @scenario "Undo leaves the examples of the judge as they are now" */
  it("leaves out an example the page dropped since", () => {
    const [kept, dropped] = ["annotation_1", "annotation_2"].map((annotationId) => ({
      annotationId,
      variables: { output: "Sure, whatever." },
      expected: { passed: false },
      note: "",
    }));
    const start = replaceExamples({ draft: opened(), examples: [kept!, dropped!] });
    const written = asLangy(start, (draft) => prompted(draft, "Is {{output}} an apology?"));
    const draft = undo(replaceExamples({ draft: written, examples: [kept!] }), JUDGE_FIELDS);

    expect(shownOf(draft)).toEqual({ ...shownOf(start), examples: [kept] });
  });

  /** @scenario "Two writes by Langy are undone together" */
  it("goes back to before the first of two writes", () => {
    const start = opened();
    const once = asLangy(start, (draft) => prompted(draft, "Is {{output}} polite?"));
    const twice = asLangy(once, (draft) => prompted(draft, "Is {{output}} an apology?"));

    expect(undo(twice, JUDGE_FIELDS).form).toEqual(start.form);
  });

  it("goes back to the prompt the member wrote between two writes", () => {
    const written = asLangy(opened(), (draft) =>
      prompted(
        withJudge(draft, (judge) => ({ ...judge, llmModel: "openai/gpt-5.5-mini" })),
        "Is {{output}} an apology?",
      ),
    );
    const typed = prompted(written, "Is {{output}} a real apology?");
    const again = asLangy(typed, (draft) => prompted(draft, "Is {{output}} sorry?"));

    expect(shownOf(undo(again, JUDGE_FIELDS))).toMatchObject({
      prompt: "Is {{output}} a real apology?",
      llmModel: "openai/gpt-5.5",
    });
  });

  it("goes back to the query the member wrote between two writes, at its level", () => {
    const shown = { parts: { conditions: [], variables: [] }, isEditableInWords: false };
    const query = "SELECT turns FROM conversations";
    const written = asLangy(opened(), (draft) =>
      writeQuery({
        draft: setLevel({ draft, choice: "conversation", shown }),
        query: "SELECT id FROM conversations",
      }),
    );
    const again = asLangy(writeQuery({ draft: written, query }), (draft) =>
      writeQuery({ draft, query: "SELECT id, turns FROM conversations" }),
    );

    expect(undo(again, ["level", "query"]).what).toMatchObject({ level: "conversation", query });
  });

  it("leaves a level the member wrote another query at", () => {
    const start = opened();
    const written = asLangy(start, (draft) => ({
      ...draft,
      revision: 1,
      changedAt: { level: 1, query: 1 },
      what: { ...draft.what, level: "conversation", query: "SELECT id FROM conversations" },
    }));
    const typed = writeQuery({ draft: written, query: "SELECT turns FROM conversations" });

    const draft = undo(typed, ["level", "query"]);
    expect(draft.what).toMatchObject({
      level: "conversation",
      query: "SELECT turns FROM conversations",
    });
    expect(litOf(draft)).toEqual([]);
    expect(Object.keys(langyQueryChangesOf(typed))).toEqual([]);
  });

  it("takes back a level written alone, over a query the words cannot carry", () => {
    const query = "SELECT TraceId FROM traces GROUP BY TraceId";
    const start = writeQuery({ draft: opened(), query });
    const shown = { parts: { conditions: [], variables: [] }, isEditableInWords: false };
    const written = asLangy(start, (draft) => setLevel({ draft, choice: "conversation", shown }));
    expect(written.what).toMatchObject({ level: "conversation", query });
    expect(Object.keys(langyQueryChangesOf(written))).toEqual(["level"]);

    expect(undo(written, ["level", "query"]).what).toEqual(start.what);
  });
});

describe("what ends the light", () => {
  /** @scenario "Keep ends the light and changes nothing" */
  it("ends when the member keeps the field", () => {
    const written = asLangy(opened(), (draft) => setName({ draft, name: "Angry customers" }));
    const draft = keepLangyChanges({ draft: written, fields: ["name"] });

    expect(draft.form.name).toBe("Angry customers");
    expect(draft.revision).toBe(written.revision);
    expect(litOf(draft)).toEqual([]);
    expect(keepLangyChanges({ draft, fields: ["name"] })).toBe(draft);
  });

  it("ends when the member types Langy's own words again", () => {
    const written = asLangy(opened(), (draft) => setName({ draft, name: "Angry customers" }));
    const typed = setName({
      draft: setName({ draft: written, name: "" }),
      name: "Angry customers",
    });

    expect(litOf(typed)).toEqual([]);
  });

  /** @scenario "A correction the page makes does not end Langy's change" */
  it("stays when the page moves a renamed variable into the prompt", () => {
    const written = asLangy(opened(), (draft) => prompted(draft, "Is {{output}} an apology?"));
    const given = [GIVEN[0]!, { name: "answer", expression: "output" }];
    const selection = { level: "trace", variables: ["input", "answer"] } as const;
    const draft = acceptQuery({ draft: written, given, selection });

    expect(shownJudgeOf({ draft, variables: selection.variables }).prompt).toBe(
      "Is {{answer}} an apology?",
    );
    expect(litOf(draft)).toEqual(["judge.prompt"]);
  });
});
