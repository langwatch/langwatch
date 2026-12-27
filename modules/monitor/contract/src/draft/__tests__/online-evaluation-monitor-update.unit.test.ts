/**
 * A change of the open draft sent under the API's field names.
 * @see modules/monitor/specs/online-evaluation-editor-filled-in-by-langy.feature
 */
import { describe, expect, it } from "vitest";

import { acceptQuery, editJudge, setName } from "../online-evaluation-draft-edits.ts";
import { monitorDraftOf, openedDraftOf, shownJudgeOf } from "../online-evaluation-draft-fields.ts";
import type { EditorDraft } from "../online-evaluation-draft.ts";
import { DEFAULT_EXACT_CHECKS } from "../online-evaluation-exact-checks.ts";
import { DEFAULT_JUDGE, withPrompt, type JudgeDraft } from "../online-evaluation-judge.ts";
import { editAsLangy, langyChangesOf } from "../online-evaluation-langy-changes.ts";
import {
  changedSinceOf,
  monitorUpdatePayloadSchema,
  writeMonitorUpdate,
  type MonitorUpdate,
} from "../online-evaluation-monitor-update.ts";

const NAMES = ["input", "output"];
const givenOf = (names: readonly string[]) => names.map((name) => ({ name, expression: name }));

const opened = (judge: Partial<JudgeDraft> = {}): EditorDraft =>
  acceptQuery({
    draft: openedDraftOf({
      query: { projectId: "project_1", timezone: "Europe/Amsterdam" },
      form: { followsDefaults: true, judge: { ...DEFAULT_JUDGE, ...judge } },
    }),
    given: givenOf(NAMES),
    selection: { level: "trace", variables: NAMES },
  });

const LLM = { engine: "llm_judge", llmModel: "openai/gpt-5.5" } as const;

const parsed = (update: object): MonitorUpdate =>
  monitorUpdatePayloadSchema.parse({ revision: "a:0", ...update });

type Base = NonNullable<Parameters<typeof monitorDraftOf>[0]["base"]>;

/** A named judge, with the evaluator it was opened from. */
type JudgeRow = [string, Partial<JudgeDraft>, Base?];

/** The judge as monitor.getState answers it. */
const readJudgeOf = (draft: EditorDraft, base?: Base) =>
  monitorDraftOf({ draft, variables: NAMES, base }).fields.judge;

const write = ({
  draft,
  update,
  names = NAMES,
  base,
}: {
  draft: EditorDraft;
  update: object;
  names?: readonly string[];
  /** The evaluator the draft was opened on. */
  base?: Base;
}) =>
  writeMonitorUpdate({
    draft,
    update: parsed(update),
    shown: {
      parts: draft.what.words?.parts ?? { conditions: [], variables: [] },
      isEditableInWords: draft.what.words !== undefined,
    },
    given: givenOf(names),
    selection: { level: draft.what.level, variables: names },
    read: readJudgeOf(draft, base),
  });

const writtenOf = (input: Parameters<typeof write>[0]): EditorDraft => {
  const result = write(input);
  if (result.kind === "refused") throw new Error(JSON.stringify(result.issues));
  return result.draft;
};

const judgeOf = (draft: EditorDraft, variables: readonly string[] = NAMES) =>
  shownJudgeOf({ draft, variables });

const boolean = (settings: object) => ({
  config: { evaluatorType: "langevals/llm_boolean", settings },
});

describe("writing an update", () => {
  /** @scenario "Several fields are written at once" */
  it("writes a name, a level, a query and a judge", () => {
    const start = opened();
    const names = ["conversation"];
    const update = {
      name: "Angry customers",
      level: "conversation",
      query: "SELECT conversation FROM conversations",
      sample: 0.5,
      dailyCapUsd: 5,
      judge: boolean({ model: "openai/gpt-5.5", prompt: "Did it apologise?\n{{conversation}}" }),
    };
    const draft = editAsLangy({
      draft: start,
      words: undefined,
      to: (now) => writtenOf({ draft: now, update, names }),
    });

    expect(draft.what).toMatchObject({ level: "conversation", query: update.query });
    expect(draft.form).toMatchObject({ name: "Angry customers", sample: 0.5, dailyCap: "5" });
    expect(judgeOf(draft, names)).toMatchObject({
      engine: "llm_judge",
      llmModel: "openai/gpt-5.5",
      prompt: "Did it apologise?\n{{conversation}}",
    });
    expect(Object.keys(langyChangesOf(draft))).toEqual(
      expect.arrayContaining(["name", "level", "query", "judge.engine", "judge.prompt"]),
    );
  });

  /** @scenario "A judge setting Langy leaves out stays as it is" */
  it("leaves the settings that were not sent", () => {
    const failOn = ["rude", "cold"];
    const categories = ["rude", "cold", "kind"].map((name) => ({ name, description: "" }));
    const start = opened({ ...LLM, resultType: "category", categories, failOn });
    const update = { judge: { config: { settings: { prompt: "How was {{output}}?" } } } };

    expect(judgeOf(writtenOf({ draft: start, update }))).toEqual({
      ...judgeOf(start),
      prompt: "How was {{output}}?",
    });
  });

  it("writes a prompt over the messages of a judge that runs on messages", () => {
    const messages = [
      { role: "system", content: "Judge the answer." },
      { role: "user", content: "{{output}}" },
    ] as const;
    const start = opened({ ...LLM, promptMode: "messages", messages: [...messages] });
    const prompt = "Is {{output}} polite?";
    const update = { judge: { config: { settings: { prompt } } } };

    expect(judgeOf(writtenOf({ draft: start, update }))).toMatchObject({
      prompt,
      messages: [{ role: "system", content: prompt }, messages[1]],
    });
  });

  /** @scenario "A new query and the prompt that reads its variables land together" */
  it("takes the prompt as sent beside a query with a new variable", () => {
    const update = {
      query: "SELECT input, output, user_id FROM traces",
      judge: boolean({ prompt: "Is {{output}} right for {{user_id}}?" }),
    };
    const names = [...NAMES, "user_id"];
    const draft = writtenOf({ draft: opened(LLM), update, names });

    expect(judgeOf(draft, names).prompt).toBe("Is {{output}} right for {{user_id}}?");
  });

  /** @scenario "A field the level does not read is refused" */
  it("refuses an end rule at trace level", () => {
    const endRule = { onEndedAttribute: true, alsoEndsWhen: null, quietMinutes: null };
    expect(write({ draft: opened(), update: { name: "Ends", endRule } })).toEqual({
      kind: "refused",
      issues: [{ field: "endRule", message: "Only conversation level reads an end rule." }],
    });
  });

  /** @scenario "A judge the editor cannot show is refused" */
  it.each(["custom/workflow_1", "ragas/faithfulness"])("refuses %s as the judge", (type) => {
    const judge = { config: { evaluatorType: type, settings: {} } };
    const message = `This evaluation runs ${type}, which this editor does not edit yet.`;
    expect(write({ draft: opened(), update: { name: "Runs", judge } })).toEqual({
      kind: "refused",
      issues: [{ field: "judge", message }],
    });
  });

  /** @scenario "A judge setting the form does not hold is refused by name" */
  it.each([
    ["a prompt outside the settings", { config: { prompt: "Polite?" } }, "judge.config.prompt"],
    ["a setting of no judge", boolean({ temperature: 0 }), "judge.config.settings.temperature"],
    ["another result's setting", boolean({ min: 0 }), "judge.config.settings.min"],
    ["settings that are a text", boolean("Polite?" as never), "judge.config.settings"],
    [
      "a setting beside code",
      { type: "code", config: { code: "x", model: "y" } },
      "judge.config.model",
    ],
    [
      "a decision's questions",
      { ...boolean({}), decisionAsks: { questions: [] } },
      "judge.decisionAsks",
    ],
    [
      "a kind of personal data nothing finds",
      {
        config: { evaluatorType: "presidio/pii_detection", settings: { entities: { shoe: true } } },
      },
      "judge.config.settings.entities.shoe",
    ],
  ])("refuses %s", (_, judge, name) => {
    expect(write({ draft: opened(LLM), update: { judge } })).toMatchObject({
      kind: "refused",
      issues: [{ field: "judge", message: expect.stringContaining(`no ${name} for`) }],
    });
  });

  const CODE = { engine: "code", code: "class Code: ..." } as const;
  const SAVED = {
    type: "evaluator",
    config: {
      evaluatorType: "langevals/llm_boolean",
      settings: { model: "openai/gpt-5.5", prompt: "Polite?", max_tokens: 400 },
    },
  };

  const RULE = { field: "output", rule: "contains", value: "sorry" } as const;

  /** @scenario "Langy changes one setting of an exact check" */
  it("writes that case counts and leaves the rest of the check", () => {
    const start = opened({ engine: "exact_match" });
    const judgeWith = (settings: object) => ({ judge: { config: { settings } } });

    expect(
      judgeOf(writtenOf({ draft: start, update: judgeWith({ case_sensitive: true }) })),
    ).toEqual({
      ...judgeOf(start),
      exact: {
        ...DEFAULT_EXACT_CHECKS,
        match: { ...DEFAULT_EXACT_CHECKS.match, ignoresCase: false },
      },
    });
    expect(write({ draft: start, update: judgeWith({ trim: true }) })).toMatchObject({
      issues: [{ message: expect.stringContaining("no judge.config.settings.trim for") }],
    });
  });

  /** @scenario "Langy writes text rules in place of the judge" */
  it("switches an LLM judge to text rules", () => {
    const judge = { config: { evaluatorType: "langevals/basic", settings: { rules: [RULE] } } };
    expect(judgeOf(writtenOf({ draft: opened(LLM), update: { judge } }))).toMatchObject({
      engine: "text_rules",
      exact: { rules: [RULE] },
    });
  });

  /** @scenario "A judge sent back as Langy read it is taken" */
  it.each<JudgeRow>([
    ["a score", { ...LLM, resultType: "score", failOn: [] }],
    ["code, with its inputs", CODE],
    ["a saved judge, with a limit the form does not show", LLM, SAVED],
    ["a decision", { engine: "decision", decisionModel: "langwatch/instant-evals" }],
    ["personal data", { engine: "pii" }],
    ["exact match", { engine: "exact_match" }],
    ["text rules", { engine: "text_rules", exact: { ...DEFAULT_EXACT_CHECKS, rules: [RULE] } }],
  ])("takes back %s as the state answers it", (_, judge, base) => {
    const start = opened(judge);
    const read = readJudgeOf(start, base);
    expect(judgeOf(writtenOf({ draft: start, update: { judge: read }, base }))).toEqual(
      judgeOf(start),
    );
  });

  /** @scenario "A judge setting the form does not hold is refused by name" */
  it("refuses a setting the form does not show once its value differs", () => {
    const limited = boolean({ ...SAVED.config.settings, max_tokens: 800 });
    expect(write({ draft: opened(LLM), update: { judge: limited }, base: SAVED })).toMatchObject({
      issues: [{ message: expect.stringContaining("no judge.config.settings.max_tokens for") }],
    });
    const code = { type: "code", config: { code: "x", inputs: [] } };
    expect(write({ draft: opened(CODE), update: { judge: code } })).toMatchObject({
      issues: [{ message: expect.stringContaining("no judge.config.inputs for") }],
    });
  });

  it("starts an LLM judge with no model, for the project's default to fill in", () => {
    const draft = writtenOf({
      draft: opened(),
      update: { judge: boolean({ prompt: "Is {{output}} polite?" }) },
    });
    expect(judgeOf(draft)).toMatchObject({ engine: "llm_judge", llmModel: "" });
  });

  it.each([
    ["code", { type: "code", config: { code: "class Code: ..." } }, { code: "class Code: ..." }],
    [
      "decision",
      boolean({ model: "langwatch/instant-evals", prompt: "Is {{output}} polite?" }),
      { engine: "decision", decisionModel: "langwatch/instant-evals" },
    ],
  ])("writes %s and leaves the hidden texts of the other engines", (_, judge, expected) => {
    const start = opened({ ...LLM, categories: [{ name: "kept", description: "" }] });
    const now = judgeOf(writtenOf({ draft: start, update: { judge } }));
    expect(now).toMatchObject({ ...expected, categories: [{ name: "kept", description: "" }] });
  });

  it("takes a judge or an evaluator, never both, and at least one field", () => {
    const both = { revision: "a:0", judge: {}, evaluatorId: "evaluator_1" };
    expect(monitorUpdatePayloadSchema.validate(both)).toBe(false);
    expect(monitorUpdatePayloadSchema.validate({ revision: "a:0" })).toBe(false);
  });
});

describe("what the member changed since", () => {
  const typed = (draft: EditorDraft) => {
    const shown = judgeOf(draft);
    return editJudge({
      draft,
      shown,
      next: withPrompt({ judge: shown, prompt: "Mine: {{output}}" }),
      selection: { level: "trace", variables: NAMES },
    });
  };

  /** @scenario "A field the member changed since Langy read it is not overwritten" */
  it("names the judge when its prompt was typed after the read", () => {
    const start = opened(LLM);
    const update = parsed({ name: "Angry", judge: boolean({ prompt: "Langy's {{output}}" }) });

    expect(changedSinceOf({ draft: typed(start), revision: start.revision, update })).toEqual([
      "judge",
    ]);
  });

  /** @scenario "A field the member changed does not hold back the others" */
  it("names nothing when another field was typed", () => {
    const start = opened(LLM);
    const draft = setName({ draft: start, name: "Mine" });
    const update = parsed({ judge: boolean({ prompt: "Langy's {{output}}" }) });

    expect(changedSinceOf({ draft, revision: start.revision, update })).toEqual([]);
    const next = writtenOf({ draft, update: { judge: boolean({ prompt: "Langy's {{output}}" }) } });
    expect(next.form.name).toBe("Mine");
    expect(judgeOf(next).prompt).toBe("Langy's {{output}}");
  });

  it("does not count what Langy itself wrote since", () => {
    const start = opened(LLM);
    const draft = editAsLangy({ draft: start, words: undefined, to: typed });
    const update = parsed({ judge: boolean({ prompt: "Another {{output}}" }) });

    expect(changedSinceOf({ draft, revision: start.revision, update })).toEqual([]);
  });

  /** @scenario "A field the member changed since Langy read it is not overwritten" */
  it("counts what the member typed before Langy wrote over it", () => {
    const start = opened(LLM);
    const mine = setName({ draft: start, name: "Mine" });
    const draft = editAsLangy({
      draft: mine,
      words: undefined,
      to: (now) => setName({ draft: now, name: "Langy's" }),
    });
    const update = parsed({ name: "From an older read" });

    expect(changedSinceOf({ draft, revision: start.revision, update })).toEqual(["name"]);
    expect(changedSinceOf({ draft, revision: mine.revision, update })).toEqual([]);
  });

  it("holds back a label for an evaluator picked since, and an evaluator for a label", () => {
    const start = opened(LLM);
    const changedSince = (field: "judge.saved" | "evaluatorLabel", update: object) =>
      changedSinceOf({
        draft: { ...start, revision: 1, changedAt: { [field]: 1 } },
        revision: 0,
        update: parsed(update),
      });

    expect(changedSince("judge.saved", { evaluatorLabel: "production" })).toEqual([
      "evaluatorLabel",
    ]);
    expect(changedSince("evaluatorLabel", { evaluatorId: "evaluator_1" })).toEqual(["evaluatorId"]);
  });

  it("holds back a level for a query typed since, which it would replace", () => {
    const start = opened(LLM);
    const draft = {
      ...start,
      revision: 1,
      changedAt: { query: 1 },
      what: { ...start.what, query: "SELECT output FROM traces" },
    };
    const update = parsed({ level: "conversation" });
    expect(changedSinceOf({ draft, revision: 0, update })).toEqual(["level"]);
  });
});
