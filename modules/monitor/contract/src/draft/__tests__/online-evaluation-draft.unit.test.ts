/**
 * The editor's draft as one value: what each edit changes and marks, and what the page corrects.
 * @see modules/monitor/specs/online-evaluation-editor-draft.feature
 */
import { describe, expect, it } from "vitest";

import {
  acceptParts,
  acceptQuery,
  editJudge,
  editParts,
  fillModel,
  replaceExamples,
  setBatchItem,
  setConditions,
  setDailyCap,
  setEndRule,
  setLabel,
  setLevel,
  setName,
  setSample,
  setSchedule,
  writeQuery,
} from "../online-evaluation-draft-edits.ts";
import { openedDraftOf, shownJudgeOf } from "../online-evaluation-draft-fields.ts";
import type { EditorDraft } from "../online-evaluation-draft.ts";
import { DEFAULT_JUDGE, withPrompt, type JudgeDraft } from "../online-evaluation-judge.ts";
import {
  variableLabel,
  type EditorLevel,
  type LevelChoice,
} from "../online-evaluation-query-words.ts";
import type { NamedExpression } from "../online-evaluation-variable-rename.ts";

const NAMES = ["input", "output"];
const GIVEN = NAMES.map((name) => ({ name, expression: name }));
const OUTPUT_ONLY = { conditions: [], variables: [{ name: "output", expression: "output" }] };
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

/** What is edited, the edit, and the fields it marks. */
type EditCase = [what: string, edit: (draft: EditorDraft) => EditorDraft, fields: string[]];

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

  /** @scenario "Each edit of the draft marks the fields it changed" */
  it.each<EditCase>([
    ["the name", (draft) => setName({ draft, name: "Refunds" }), ["name"]],
    ["the sample", (draft) => setSample({ draft, sample: 0.5 }), ["sample"]],
    ["the daily cap", (draft) => setDailyCap({ draft, dailyCap: "7" }), ["dailyCapUsd"]],
    ["the label", (draft) => setLabel({ draft, label: "production" }), ["evaluatorLabel"]],
    [
      "the conditions",
      (draft) => setConditions({ draft, conditions: { kind: "stored", value: { kept: true } } }),
      ["preconditions"],
    ],
    [
      "when a conversation ends",
      (draft) =>
        setEndRule({ draft, endRule: { ...draft.what.endRule, alsoEndsWhen: "SpanCount > 9" } }),
      ["endRule"],
    ],
    [
      "when a batch runs",
      (draft) => setSchedule({ draft, schedule: { ...draft.what.schedule, cron: "5 4 * * *" } }),
      ["schedule"],
    ],
    [
      "the query as text",
      (draft) => writeQuery({ draft, query: "SELECT output FROM traces" }),
      ["query"],
    ],
    ["the query in words", (draft) => editParts({ draft, parts: OUTPUT_ONLY }), ["query"]],
    [
      "the level, which reads another view",
      (draft) => setLevel({ draft, choice: "conversation", shown: inWords(draft) }),
      ["level", "query"],
    ],
  ])("marks %s and no other field", (_what, edit, fields) => {
    expect(Object.keys(edit(opened()).changedAt).toSorted()).toEqual(fields);
  });

  /** @scenario "An edit that changes nothing leaves the draft as it was" */
  it("is the same draft when nothing changed", () => {
    const draft = opened();
    expect(setName({ draft, name: "Answers" })).toBe(draft);
    expect(setSample({ draft, sample: 1 })).toBe(draft);
    const shown = shownOf(draft);
    expect(editJudge({ draft, shown, next: { ...shown }, selection: SELECTION })).toBe(draft);
  });

  /** @scenario "A judge setting that already has its new value is no change" */
  it("is the same draft when the judge already holds what was picked", () => {
    const start = opened();
    const shown = shownOf(start);
    const next = { ...shown, llmModel: "openai/gpt-5.5-mini" };
    const picked = editJudge({ draft: start, shown, next, selection: SELECTION });

    expect(editJudge({ draft: picked, shown, next, selection: SELECTION })).toBe(picked);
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

  /** @scenario "A model filled in by itself is no change of the member's" */
  it("fills in a Decision model the same way", () => {
    const fill = { model: "langwatch/instant", selection: SELECTION };
    const draft = fillModel({ draft: opened({ engine: "decision", decisionModel: "" }), ...fill });

    expect(shownOf(draft).decisionModel).toBe("langwatch/instant");
    expect(draft).toMatchObject({ revision: 0, changedAt: {} });
  });
});

describe("a field the page adds to the query", () => {
  /** @scenario "A field the judge reads joins the query and is no change of the member's" */
  it("is selected and marks nothing", () => {
    const draft = acceptParts({ draft: opened(), parts: OUTPUT_ONLY });

    expect(draft.what.query).toBe(editParts({ draft: opened(), parts: OUTPUT_ONLY }).what.query);
    expect(draft).toMatchObject({ revision: 0, changedAt: {} });
  });
});

describe("the examples a save dropped", () => {
  const held = [1, 2].map((id) => ({
    annotationId: `annotation-${id}`,
    variables: { output: "On its way" },
    expected: { passed: true },
    note: "",
  }));

  it("leave the judge and mark nothing", () => {
    const start = opened({ examples: held });
    const draft = replaceExamples({ draft: start, examples: held.slice(0, 1) });

    expect(draft.form.judge.judge.examples).toEqual(held.slice(0, 1));
    expect(draft).toMatchObject({ revision: 0, changedAt: {} });
    expect(replaceExamples({ draft, examples: held.slice(0, 1) })).toBe(draft);
  });
});

describe("a level change", () => {
  /** @scenario "Going back to a level brings back the query it had" */
  it("brings back the query the level had", () => {
    const start = opened();
    const written = editParts({ draft: start, parts: OUTPUT_ONLY });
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

  /** @scenario "Conversation ended keeps the conditions the member sees, not those the level had before" */
  it("reads the parts it is asked to keep, not the query the level had", () => {
    const channel = (name: string) => ({
      ...OUTPUT_ONLY,
      conditions: [
        { text: `Attributes['metadata.channel'] = '${name}'`, kind: "attribute" as const },
      ],
    });
    const start = editParts({ draft: opened(), parts: channel("phone") });
    const there = setLevel({ draft: start, choice: "conversation", shown: inWords(start) });
    expect(there.what.query).toContain("phone");
    const back = setLevel({ draft: there, choice: "trace", shown: inWords(there) });

    const kept = setLevel({
      draft: back,
      choice: "conversation",
      shown: inWords(back),
      keep: channel("web"),
    });

    expect(kept.what.query).toContain("FROM conversations");
    expect(kept.what.query).toContain("web");
    expect(kept.what.query).not.toContain("phone");
  });

  describe("given an evaluation that reads the whole trace", () => {
    const WHOLE_TRACE = { name: "trace", expression: "llm_readable_trace(TraceId, 8000)" };
    const WHOLE_CONVERSATION = {
      name: "conversation",
      expression: "llm_readable_thread(ConversationId, 8000)",
    };
    const PROMPT = "Read {{trace}}.\nDid the agent promise a refund?";

    const readingOf = (variables: readonly NamedExpression[]) => {
      const draft = editParts({
        draft: opened({ prompt: PROMPT }),
        parts: { conditions: [], variables },
      });
      return accepted({ draft, level: "trace", given: variables });
    };
    const accepted = ({
      draft,
      level,
      given,
    }: {
      draft: EditorDraft;
      level: EditorLevel;
      given: readonly NamedExpression[];
    }) =>
      acceptQuery({ draft, given, selection: { level, variables: given.map((one) => one.name) } });
    const movedTo = (draft: EditorDraft, choice: LevelChoice) =>
      setLevel({ draft, choice, shown: inWords(draft) });
    const promptOver = (draft: EditorDraft, names: readonly string[]) =>
      shownJudgeOf({ draft, variables: names }).prompt;

    /** @scenario "The whole trace becomes the whole conversation when the level changes" */
    it("reads the whole conversation instead, and the same trace and question going back", () => {
      const start = readingOf([WHOLE_TRACE]);
      const moved = movedTo(start, "conversation");
      const variables = moved.what.words?.parts.variables ?? [];
      expect(variables).toEqual([WHOLE_CONVERSATION]);

      expect(variableLabel(WHOLE_CONVERSATION, "conversation")).toBe("the conversation with tools");

      const read = accepted({ draft: moved, level: "conversation", given: variables });
      expect(promptOver(read, ["conversation"])).toBe(
        "Read {{conversation}}.\nDid the agent promise a refund?",
      );

      const back = movedTo(read, "trace");
      expect(back.what.query).toBe(start.what.query);
      const again = accepted({ draft: back, level: "trace", given: [WHOLE_TRACE] });
      expect(promptOver(again, ["trace"])).toBe(PROMPT);
    });

    /** @scenario "The whole trace becomes the whole conversation when the level changes" */
    it("does so for a batch that judges conversations", () => {
      const batch = movedTo(readingOf([WHOLE_TRACE]), "batch");
      const moved = setBatchItem({ draft: batch, item: "conversation", shown: inWords(batch) });
      expect(moved.what.words?.parts.variables).toEqual([WHOLE_CONVERSATION]);
    });

    /** @scenario "The whole trace becomes the whole conversation when the level changes" */
    it.each([
      ["beside another variable", [{ name: "input", expression: "CapturedInput" }, WHOLE_TRACE]],
      ["under another name", [{ ...WHOLE_TRACE, name: "digest" }]],
    ])("stays the last trace %s", (_, variables) => {
      const moved = movedTo(readingOf(variables), "conversation");
      expect(moved.what.words?.parts.variables).toEqual([variables.at(-1)]);
    });
  });

  /** @scenario "A query beyond words stays as written when the level changes" */
  it("keeps a query the words cannot hold", () => {
    const query = "SELECT output FROM traces GROUP BY output";
    const written = writeQuery({ draft: opened(), query });
    const draft = setLevel({ draft: written, choice: "conversation", shown: inWords(written) });

    expect(draft.what).toMatchObject({ level: "conversation", query });
  });
});
