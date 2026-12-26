/**
 * The editor's draft under the API's field names, and the draft those fields open as.
 * @see modules/monitor/specs/online-evaluation-editor-draft.feature
 */
import { LANGWATCH_WRITTEN_MODEL_ID } from "@langwatch/model-provider-contract";
import { describe, expect, it } from "vitest";

import {
  editorDraftOf,
  judgeOfFields,
  monitorDraftOf,
  monitorDraftSchema,
  openedDraftOf,
} from "../online-evaluation-draft-fields.ts";
import { DEFAULT_JUDGE, judgeWriteOf, type JudgeDraft } from "../online-evaluation-judge.ts";

const VARIABLES = ["input", "output"];
const PLACE = { projectId: "project_1", timezone: "Europe/Amsterdam" };

const JUDGES: Readonly<Record<string, Partial<JudgeDraft>>> = {
  "an LLM judge": {
    engine: "llm_judge",
    llmModel: "openai/gpt-5.5",
    resultType: "category",
    prompt: "Which one is {{output}}?",
    categories: [
      { name: "good", description: "" },
      { name: "bad", description: "It is wrong" },
    ],
    failOn: ["bad"],
  },
  "a decision model": {
    engine: "decision",
    decisionModel: LANGWATCH_WRITTEN_MODEL_ID,
    questions: [{ id: "polite", kind: "boolean", instructions: "Is it polite?" }],
    reasons: ["too long"],
  },
  code: { engine: "code" },
  "a query column": {
    engine: "query",
    query: { resultType: "score", column: "output", failOnMatch: true },
  },
  "PII detection": { engine: "pii" },
  "topic clustering": { engine: "topics" },
};

const draftOf = (judge: Partial<JudgeDraft>) =>
  openedDraftOf({
    query: { ...PLACE, level: "conversation" },
    form: { name: " Refunds ", followsDefaults: false, judge: { ...DEFAULT_JUDGE, ...judge } },
  });

describe("the draft as the API's fields", () => {
  /** @scenario "A draft written as API fields and opened again saves the same judge" */
  it.each(Object.entries(JUDGES))("opens %s as the judge it was", (_engine, judge) => {
    const fields = monitorDraftOf({ draft: draftOf(judge), variables: VARIABLES });
    expect(monitorDraftSchema.parse(fields)).toEqual(fields);
    const reading = editorDraftOf({ fields, ...PLACE });
    if (reading.kind !== "draft") throw new Error(reading.reason);

    expect(monitorDraftOf({ draft: reading.draft, variables: VARIABLES })).toEqual(fields);
    const read = fields.judge && judgeOfFields(fields.judge);
    if (read?.kind !== "editable") throw new Error("The judge was not read.");
    expect(judgeWriteOf({ judge: read.judge, variables: VARIABLES })).toEqual(
      judgeWriteOf({ judge: { ...DEFAULT_JUDGE, ...judge }, variables: VARIABLES }),
    );
  });

  it("names each field as the API does, a field its level does not read as null", () => {
    expect(
      monitorDraftOf({ draft: draftOf({ engine: "topics" }), variables: VARIABLES }),
    ).toMatchObject({
      name: "Refunds",
      level: "conversation",
      endRule: { onEndedAttribute: true },
      schedule: null,
      sample: 1,
      dailyCapUsd: 1,
      preconditions: [],
      evaluatorId: null,
      evaluatorLabel: null,
    });
  });

  /** @scenario "A draft on a saved evaluator names it instead of a judge" */
  it("holds the id of a picked evaluator and no judge", () => {
    const evaluator = {
      id: "evaluator_1",
      name: "Faithful",
      type: "evaluator",
      config: { evaluatorType: "ragas/faithfulness" },
    };
    const draft = draftOf({ engine: "specialised", saved: evaluator });
    const fields = monitorDraftOf({ draft, variables: VARIABLES });
    expect(fields).toMatchObject({ evaluatorId: "evaluator_1", judge: null });

    const reading = editorDraftOf({ fields, ...PLACE, evaluator });
    if (reading.kind !== "draft") throw new Error(reading.reason);
    expect(monitorDraftOf({ draft: reading.draft, variables: VARIABLES })).toEqual(fields);
  });
});
