/**
 * The evaluation module checks that a backtest of each judge kind is found after its save, on a
 * committed copy of what this editor sends (it cannot depend on this package). This test keeps
 * the copy equal to the editor. Regenerate it with `pnpm test -u <this file>`.
 * @vitest-environment node
 * @see modules/evaluation/specs/online-evaluation-backtest-run.feature
 */
import { fileURLToPath } from "node:url";

import { LANGWATCH_WRITTEN_MODEL_ID } from "@langwatch/model-provider-contract";
import { DEFAULT_LLM_JUDGE_MODEL } from "@langwatch/monitor-contract";
import { describe, expect, it } from "vitest";

import { testDraftOf } from "../../behavior/use-online-evaluation-test.ts";
import { backgroundHeadingOf } from "../online-evaluation-background-backtest.ts";
import {
  DEFAULT_JUDGE,
  type JudgeDraft,
  judgeOfEvaluator,
  judgeWriteOf,
  newEvaluatorOf,
} from "../online-evaluation-judge.ts";

const COPY = fileURLToPath(
  new URL(
    "../../../../../evaluation/process/src/__tests__/fixtures/editor-drafts.generated.json",
    import.meta.url,
  ),
);
const VARIABLES = ["input", "output"];
const statement = "SELECT TraceId, ComputedInput AS input, ComputedOutput AS output FROM traces\n";
const SAVED_ID = "evaluator-saved";
const LLM = { engine: "llm_judge", llmModel: DEFAULT_LLM_JUDGE_MODEL } as const;
const DECISION = { engine: "decision", decisionModel: LANGWATCH_WRITTEN_MODEL_ID } as const;
const categories = [
  { name: "refund", description: "Asks for money back" },
  { name: "other", description: "" },
];

/** Each judge a member can make, with what they must fill in and every other field untouched. */
const NEW_JUDGES: Readonly<Record<string, Partial<JudgeDraft>>> = {
  "a pass/fail LLM judge": LLM,
  "an LLM judge on messages": {
    ...LLM,
    promptMode: "messages",
    messages: [{ role: "user", content: "Was {{output}} polite?" }],
  },
  "an LLM judge failing on true": { ...LLM, failOn: ["true"] },
  "a score LLM judge": { ...LLM, resultType: "score" },
  "a category LLM judge": { ...LLM, resultType: "category", categories, failOn: [] },
  "a pass/fail decision model": DECISION,
  "a decision model with reasons": { ...DECISION, reasons: ["rude"] },
  "a score decision model": { ...DECISION, resultType: "score" },
  "a category decision model": {
    ...DECISION,
    resultType: "category",
    categories,
    failOn: ["refund"],
  },
  "a code judge": { engine: "code" },
  "a deterministic judge": { engine: "query" },
  "PII detection": { engine: "pii" },
  "topic clustering": { engine: "topics" },
};

/** Saved evaluators picked as they are, which a save writes nothing for. */
const PICKED = {
  "a built-in evaluator": {
    type: "evaluator",
    config: { evaluatorType: "langevals/exact_match", settings: {} },
  },
  "a saved code evaluator": {
    type: "code",
    config: newEvaluatorOf(
      judgeWriteOf({ judge: { ...DEFAULT_JUDGE, engine: "code" }, variables: VARIABLES }),
    ).config,
  },
  "a saved workflow evaluator": { type: "workflow", config: {}, workflowId: "workflow-1" },
};

const asSent = <Value>(value: Value): Value => JSON.parse(JSON.stringify(value)) as Value;
const levelOf = (engine: JudgeDraft["engine"]) => (engine === "topics" ? "batch" : "trace");

const made = Object.entries(NEW_JUDGES).map(([kind, judge]) => {
  const write = judgeWriteOf({ judge: { ...DEFAULT_JUDGE, ...judge }, variables: VARIABLES });
  const draft = testDraftOf({ statement, write, level: levelOf(judge.engine ?? null) });
  return asSent({ kind, draft, evaluator: newEvaluatorOf(write) });
});
const picked = Object.entries(PICKED).map(([kind, evaluator]) => {
  const saved = { id: SAVED_ID, name: kind, ...evaluator };
  const judge: JudgeDraft = { ...DEFAULT_JUDGE, engine: "specialised", saved };
  const draft = testDraftOf({ statement, write: judgeWriteOf({ judge, variables: VARIABLES }) });
  return asSent({ kind, draft, evaluator });
});

describe("given the drafts this editor backtests and the evaluators it saves from them", () => {
  /** @scenario "A run on any kind of judge is found after its evaluation is saved" */
  it("keeps the committed copy equal to the editor's", async () => {
    await expect(`${JSON.stringify([...made, ...picked], null, 2)}\n`).toMatchFileSnapshot(COPY);
  });

  /** @scenario "A background backtest of a judge saved since is not another draft's" */
  it.each(made)("heads the run of $kind as the saved judge's own", ({ draft, evaluator }) => {
    const { config, type, failOn } = evaluator;
    const engine = asSent({ ...draft.engine, failOn });
    const reading = judgeOfEvaluator({ id: SAVED_ID, type, config, engine });
    if (reading.kind !== "editable") throw new Error(`cannot be edited: ${draft.evaluatorType}`);
    const write = judgeWriteOf({
      judge: reading.judge,
      variables: VARIABLES,
      base: reading.base,
      evaluatorId: SAVED_ID,
    });
    const reopened = testDraftOf({
      statement,
      write,
      level: draft.level === "batch" ? "batch" : "trace",
    });
    const run = {
      startedAt: "2026-12-24T14:02:00Z",
      draft: { ...draft, engine: draft.engine ?? null },
    };

    expect(backgroundHeadingOf({ run, draft: reopened })).toMatch(/^Backtest started/);
  });

  /** @scenario "A background backtest of another draft says so" */
  it("heads a run of other code as another draft's", () => {
    const { draft } = made.find(({ kind }) => kind === "a code judge")!;
    const run = { startedAt: "2026-12-24T14:02:00Z", draft: { ...draft, engine: null } };
    const code = { ...draft.code!, code: "class Code: ..." };

    expect(backgroundHeadingOf({ run, draft: { ...draft, code } })).toMatch(/^Backtest of another/);
  });
});
