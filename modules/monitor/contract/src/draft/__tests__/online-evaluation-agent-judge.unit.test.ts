/**
 * The agent judge as a pure value: what it starts with, what a save writes and what it opens as.
 * @see modules/monitor/specs/online-evaluation-editor-agent-judge.feature
 */
import { describe, expect, it } from "vitest";

import {
  acceptQuery,
  AGENT_JUDGE_START_SAMPLE,
  editJudge,
  fillModel,
  setDailyCap,
  setSample,
} from "../online-evaluation-draft-edits.ts";
import { monitorDraftOf, openedDraftOf, shownJudgeOf } from "../online-evaluation-draft-fields.ts";
import type { EditorDraft } from "../online-evaluation-draft.ts";
import {
  DEFAULT_JUDGE,
  deriveEstimateEngine,
  type JudgeDraft,
  judgeIssuesOf,
  judgeOfEvaluator,
  judgeWriteOf,
} from "../online-evaluation-judge.ts";
import {
  monitorUpdatePayloadSchema,
  writeMonitorUpdate,
} from "../online-evaluation-monitor-update.ts";

const VARIABLES = ["input", "output"];
const GIVEN = VARIABLES.map((name) => ({ name, expression: name }));
const SELECTION = { level: "trace" as const, variables: VARIABLES };
const MODEL = "openai/gpt-6-luna";

const AGENT: JudgeDraft = {
  ...DEFAULT_JUDGE,
  engine: "agent",
  llmModel: MODEL,
  prompt: "Did the agent tell the truth in {{output}}?",
};

const opened = ({
  judge = {},
  sample,
  isSaved = false,
}: { judge?: Partial<JudgeDraft>; sample?: number; isSaved?: boolean } = {}): EditorDraft =>
  acceptQuery({
    draft: openedDraftOf({
      query: { projectId: "project_1", timezone: "Europe/Amsterdam", isSaved },
      form: { followsDefaults: true, sample, judge: { ...DEFAULT_JUDGE, ...judge } },
    }),
    given: GIVEN,
    selection: SELECTION,
  });

const shownOf = (draft: EditorDraft) => shownJudgeOf({ draft, variables: VARIABLES });

const picked = (draft: EditorDraft, engine: JudgeDraft["engine"] = "agent") => {
  const shown = shownOf(draft);
  return editJudge({ draft, shown, next: { ...shown, engine }, selection: SELECTION });
};

describe("given an agent judge without a model", () => {
  /** @scenario "An agent judge without a model cannot be saved" */
  it("says to pick one", () => {
    expect(judgeIssuesOf({ judge: { ...AGENT, llmModel: "" }, variables: VARIABLES })).toEqual([
      { field: "model", message: "Pick a model for the agent judge." },
    ]);
    expect(judgeIssuesOf({ judge: AGENT, variables: VARIABLES })).toEqual([]);
  });

  /** @scenario "A new agent judge without a model takes the project's default" */
  it.each(["agent", "llm_judge"] as const)("fills the default model in for %s", (engine) => {
    const draft = fillModel({
      draft: picked(opened(), engine),
      model: MODEL,
      selection: SELECTION,
    });

    expect(shownOf(draft)).toMatchObject({ engine, llmModel: MODEL });
  });
});

describe("given Agent judge is picked", () => {
  /** @scenario "A new evaluation starts an agent judge on a share of its matches" */
  it("judges 2% of the matches of a new evaluation", () => {
    const draft = picked(opened());

    expect(AGENT_JUDGE_START_SAMPLE).toBe(0.02);
    expect(draft.form.sample).toBe(0.02);
    expect(draft.changedAt).toHaveProperty("sample");
  });

  /** @scenario "Picking an agent judge keeps a share the member already chose" */
  it("keeps the share a member chose", () => {
    expect(picked(setSample({ draft: opened(), sample: 0.5 })).form.sample).toBe(0.5);
  });

  /** @scenario "Picking an agent judge on a saved evaluation keeps its share" */
  it("keeps the share of a saved evaluation", () => {
    expect(picked(opened({ isSaved: true })).form.sample).toBe(1);
  });

  /** @scenario "A saved agent judge picked by name starts on a share of its matches too" */
  it("judges 2% when a saved agent judge is picked by name", () => {
    const { config } = judgeWriteOf({ judge: AGENT, variables: VARIABLES });
    const saved = { id: "evaluator_1", name: "Truth", type: "evaluator" as const, config };
    const draft = opened();
    const shown = shownOf(draft);
    const next = { ...shown, engine: "specialised" as const, saved };

    expect(editJudge({ draft, shown, next, selection: SELECTION }).form.sample).toBe(0.02);
  });

  /** @scenario "A new evaluation opened on a saved agent judge starts on a share of its matches" */
  it("opens at 2% on an agent judge, and at every match on a saved evaluation or a batch", () => {
    const judge = AGENT;
    const draft = opened({ judge });

    expect(draft.form.sample).toBe(0.02);
    expect(picked(draft, "llm_judge").form.sample).toBe(1);
    expect(opened({ judge, isSaved: true }).form.sample).toBe(1);
    expect(opened({ judge, sample: 1 }).form.sample).toBe(1);
  });

  /** @scenario "Leaving Agent judge gives a new evaluation its share back" */
  it("judges every match again once another engine is picked, unless a member set the share", () => {
    const agent = picked(opened());

    expect(picked(agent, "llm_judge").form.sample).toBe(1);
    const set = setSample({ draft: agent, sample: 0.02 });
    expect(picked(set, "llm_judge").form.sample).toBe(0.02);
  });

  it("leaves the share alone when another engine is picked", () => {
    expect(picked(opened(), "llm_judge").form.sample).toBe(1);
  });
});

describe("given an agent judge on every match", () => {
  const issuesOf = (draft: EditorDraft) => monitorDraftOf({ draft, variables: VARIABLES }).issues;
  const uncapped = setDailyCap({
    draft: opened({ judge: AGENT, sample: 1 }),
    dailyCap: "",
  });

  /** @scenario "An agent judge on every match needs a daily cap" */
  it("cannot be written without a daily cap, and can with one or on a share", () => {
    expect(issuesOf(uncapped)).toEqual([
      {
        field: "dailyCapUsd",
        message:
          "An agent judge on every match needs a daily cap. Set one, or judge a share of the matches.",
      },
    ]);
    expect(issuesOf(setDailyCap({ draft: uncapped, dailyCap: "2" }))).toEqual([]);
    expect(issuesOf(setSample({ draft: uncapped, sample: 0.5 }))).toEqual([]);
  });

  /** @scenario "An agent judge on every match needs a daily cap" */
  it("asks a batch, which has no share, for a cap alone", () => {
    const batch = { ...uncapped, what: { ...uncapped.what, isBatch: true } };

    expect(issuesOf(batch)).toContainEqual({
      field: "dailyCapUsd",
      message: "An agent judge in a batch needs a daily cap. Set one.",
    });
  });

  /** @scenario "An agent judge on every match needs a daily cap" */
  it("asks a saved agent judge picked by name for a cap too", () => {
    const { config } = judgeWriteOf({ judge: AGENT, variables: VARIABLES });
    const saved = { id: "evaluator_1", name: "Truth", type: "evaluator" as const, config };
    const judge = { ...DEFAULT_JUDGE, engine: "specialised" as const, saved };
    const draft = setDailyCap({ draft: opened({ judge, sample: 1 }), dailyCap: "" });

    expect(issuesOf(draft)).toMatchObject([{ field: "dailyCapUsd" }]);
    expect(issuesOf(setDailyCap({ draft, dailyCap: "2" }))).toEqual([]);
  });
});

describe("given an agent judge is saved", () => {
  const judge: JudgeDraft = {
    ...AGENT,
    tools: ["spans", "lwql"],
    examples: [
      {
        annotationId: "note_1",
        variables: { output: "Hello" },
        expected: { passed: true },
        note: "",
      },
    ],
    questions: [{ id: "polite", kind: "boolean", instructions: "Is it polite?" }],
    promptMode: "messages",
    messages: [{ role: "user", content: "Judge {{output}}" }],
  };

  /** @scenario "Saving writes the agent judge with its tools" */
  it("writes its type, result type and tools, and nothing an agent judge does not take", () => {
    const written = judgeWriteOf({ judge, variables: VARIABLES });

    expect(written).toMatchObject({
      type: "evaluator",
      evaluatorType: "langwatch/agent_judge",
      failOn: ["false"],
      decisionAsks: null,
    });
    expect(written.settings).toEqual({
      model: MODEL,
      prompt: AGENT.prompt,
      resultType: "pass_fail",
      tools: ["spans", "lwql"],
    });
    expect(written.engine).toEqual({
      kind: "agent",
      resultType: "pass_fail",
      tools: ["spans", "lwql"],
      failOn: ["false"],
    });
  });

  it("is priced as an agent judge", () => {
    expect(deriveEstimateEngine(AGENT)).toMatchObject({ kind: "agent", model: MODEL });
  });

  /** @scenario "A saved agent judge opens as it was saved" */
  it("opens with the same model, prompt, categories, failing answers and tools", () => {
    const sorted: JudgeDraft = {
      ...AGENT,
      resultType: "category",
      categories: [
        { name: "true", description: "it holds" },
        { name: "made up", description: "it does not" },
      ],
      failOn: ["made up"],
      tools: ["spans", "links"],
    };
    const written = judgeWriteOf({ judge: sorted, variables: VARIABLES });
    const reading = judgeOfEvaluator({ id: "evaluator_1", ...written });
    if (reading.kind !== "editable") throw new Error("The judge was not read.");

    const { engine, llmModel, prompt, categories, failOn, tools } = reading.judge;
    expect({ engine, llmModel, prompt, categories, failOn, tools }).toEqual({
      engine: "agent",
      llmModel: MODEL,
      prompt: sorted.prompt,
      categories: sorted.categories,
      failOn: ["made up"],
      tools: ["spans", "links"],
    });
  });

  /** @scenario "An agent judge turned into an LLM judge keeps no tools" */
  it("keeps the prompt and drops the tools once it is an LLM judge", () => {
    const { type, config } = judgeWriteOf({ judge: AGENT, variables: VARIABLES });

    const written = judgeWriteOf({
      judge: { ...AGENT, engine: "llm_judge" },
      variables: VARIABLES,
      base: { type, config },
    });

    expect(written.evaluatorType).toBe("langevals/llm_boolean");
    expect(written.settings).toEqual({ model: MODEL, prompt: AGENT.prompt });
  });
});

describe("given an agent judge saved without a model", () => {
  const { model: _model, ...settings } = judgeWriteOf({
    judge: AGENT,
    variables: VARIABLES,
  }).settings;
  const config = { evaluatorType: "langwatch/agent_judge", settings };

  /** @scenario "An agent judge saved without a model opens on the project's default" */
  it("opens with no model, for the page to fill the project's default in", () => {
    const reading = judgeOfEvaluator({ id: "evaluator_1", type: "evaluator", config });

    expect(reading).toMatchObject({ kind: "editable", judge: { engine: "agent", llmModel: "" } });
  });

  it("can be picked by name, as it runs on the project's default", () => {
    const saved = { id: "evaluator_1", name: "Truth", type: "evaluator" as const, config };
    const judge = {
      ...DEFAULT_JUDGE,
      engine: "specialised" as const,
      saved: { ...saved, fields: [] },
    };

    expect(judgeIssuesOf({ judge, variables: VARIABLES })).toEqual([]);
  });
});

describe("given Langy fills the form in", () => {
  /** @scenario "Langy fills in an agent judge" */
  it("holds an agent judge with those tools and the prompt it had", () => {
    const draft = opened({ judge: { ...AGENT, engine: "llm_judge" } });
    const update = monitorUpdatePayloadSchema.parse({
      revision: "a:0",
      judge: {
        config: { evaluatorType: "langwatch/agent_judge", settings: { tools: ["spans", "lwql"] } },
      },
    });

    const result = writeMonitorUpdate({
      draft,
      update,
      shown: {
        parts: draft.what.words?.parts ?? { conditions: [], variables: [] },
        isEditableInWords: draft.what.words !== undefined,
      },
      given: GIVEN,
      selection: SELECTION,
      read: monitorDraftOf({ draft, variables: VARIABLES }).fields.judge,
    });

    if (result.kind === "refused") throw new Error(JSON.stringify(result.issues));
    expect(shownOf(result.draft)).toMatchObject({
      engine: "agent",
      llmModel: MODEL,
      prompt: AGENT.prompt,
      tools: ["spans", "lwql"],
    });
  });
});
