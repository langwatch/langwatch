/**
 * The judge after a change sent in the API's shape. Only the settings sent are set, so the rest
 * of the judge stays as the member left it. Pure.
 * @see modules/monitor/specs/online-evaluation-editor-filled-in-by-langy.feature
 */
import {
  AGENT_JUDGE_EVALUATOR_TYPE,
  decisionAsksSchema,
  judgeFailOnSchema,
} from "@langwatch/evaluator-contract";
import type { Named } from "@langwatch/module";
import { z } from "zod";

import { judgeOfFields } from "./online-evaluation-draft-fields.ts";
import { isExactCheck } from "./online-evaluation-exact-checks.ts";
import { findUnheldNames } from "./online-evaluation-judge-held.ts";
import {
  isPromptedJudge,
  judgeWriteOf,
  withMessages,
  withPrompt,
  withResultType,
  type JudgeDraft,
  type JudgeReading,
} from "./online-evaluation-judge.ts";

const judgeUpdateSchemaDefinition = z
  .strictObject({
    type: z
      .enum(["evaluator", "code"])
      .default("evaluator")
      .describe('"code" for Python code, "evaluator" for everything else.'),
    config: z
      .record(z.string(), z.unknown())
      .default({})
      .describe(
        'What the evaluators API takes. An LLM judge: {"evaluatorType": "langevals/llm_boolean" (pass or fail), "langevals/llm_score" or "langevals/llm_category", "settings": {"model", "prompt", "categories": [{"name", "description"}], "min", "max"}}. A decision model is the same with a decision model as the model. An agent judge, which looks things up before it judges: {"evaluatorType": "langwatch/agent_judge", "settings": {"model", "prompt", "resultType": "pass_fail", "score" or "category", "tools": any of "spans" (the trace and its conversation), "lwql" (queries on the project) and "links" (pages the trace links to), "spans" when left out, "categories", "min", "max"}}. The prompt reads the query\'s variables as {{input}}. Code: {"code": "class Code:\\n    def __call__(self, input: str = None):\\n ..."}. Settings left out stay as they are.',
      ),
    failOn: judgeFailOnSchema
      .nullish()
      .describe('The answers that count as failing, such as ["false"] for pass or fail.'),
    decisionAsks: decisionAsksSchema
      .nullish()
      .describe("A decision model's extra questions, and the reasons it picks from on a fail."),
  })
  .describe("How to judge. Send only what changes.");
export interface JudgeUpdateSchema extends Named<typeof judgeUpdateSchemaDefinition> {}
export const judgeUpdateSchema: JudgeUpdateSchema = judgeUpdateSchemaDefinition;
export type JudgeUpdate = z.infer<typeof judgeUpdateSchema>;

export type JudgeAfterUpdate =
  | Readonly<{ kind: "judge"; judge: JudgeDraft }>
  | Readonly<{ kind: "refused"; reason: string }>;

function settingsOf(config: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const { settings } = config;
  return settings !== null && typeof settings === "object" && !Array.isArray(settings)
    ? (settings as Record<string, unknown>)
    : {};
}

/** The change over what the judge writes today, so what it leaves out reads as it is. */
function readUpdate({ judge, update }: { judge: JudgeDraft; update: JudgeUpdate }): JudgeReading {
  const { type, failOn = null, decisionAsks = null } = update;
  const isStarted = judge.engine !== null && judge.engine !== "specialised";
  const now = isStarted ? judgeWriteOf({ judge, variables: [] }) : undefined;
  const named = update.config.evaluatorType ?? now?.evaluatorType;
  const kept = now && (isPromptedJudge(judge) || named === now.evaluatorType) ? now.settings : {};
  const sent = settingsOf(update.config);
  // Messages kept from before would be read in place of the prompt sent.
  const isPromptAlone = sent.prompt !== undefined && sent.messages === undefined;
  // An agent judge asked for keeps the answers already on the form.
  const asked =
    named === AGENT_JUDGE_EVALUATOR_TYPE
      ? { resultType: judge.resultType, tools: [...judge.tools] }
      : {};
  const settings = {
    ...asked,
    ...kept,
    ...(isPromptAlone ? { messages: undefined } : {}),
    ...sent,
  };
  const config = type === "code" ? update.config : { evaluatorType: named, settings };
  return judgeOfFields({ type, config, failOn, decisionAsks });
}

/** A prompt or messages sent, each kept in step with the other. */
function withSentPrompt({
  judge,
  read,
  sent,
}: {
  judge: JudgeDraft;
  read: JudgeDraft;
  sent: Readonly<Record<string, unknown>>;
}): JudgeDraft {
  if (sent.messages !== undefined && read.messages.length > 0) {
    return { ...withMessages({ judge, messages: read.messages }), promptMode: "messages" };
  }
  return sent.prompt === undefined ? judge : withPrompt({ judge, prompt: read.prompt });
}

function promptJudgeAfter({
  judge,
  read,
  update,
}: {
  judge: JudgeDraft;
  read: JudgeDraft;
  update: JudgeUpdate;
}): JudgeDraft {
  const sent = settingsOf(update.config);
  const engine =
    sent.model === undefined && !isPromptedJudge(judge) && read.engine !== "agent"
      ? "llm_judge"
      : read.engine;
  const model = engine === "decision" ? "decisionModel" : "llmModel";
  const typed = withResultType({ ...judge, engine }, read.resultType);
  const next = withSentPrompt({ judge: typed, read, sent });
  const answers = read.categories.map(({ name }) => name);
  return {
    ...next,
    ...(sent.model === undefined ? {} : { [model]: read[model] }),
    ...(sent.categories === undefined
      ? {}
      : {
          categories: read.categories,
          failOn: next.failOn.filter((answer) => answers.includes(answer)),
        }),
    ...(sent.min === undefined ? {} : { scoreMin: read.scoreMin }),
    ...(sent.max === undefined ? {} : { scoreMax: read.scoreMax }),
    ...(sent.tools === undefined ? {} : { tools: read.tools }),
    ...(update.failOn ? { failOn: update.failOn } : {}),
    ...(update.decisionAsks?.questions ? { questions: read.questions } : {}),
    ...(update.decisionAsks?.reasons ? { reasons: read.reasons } : {}),
  };
}

function judgeWithUpdate({
  judge,
  read,
  update,
}: {
  judge: JudgeDraft;
  read: JudgeDraft;
  update: JudgeUpdate;
}): JudgeDraft {
  const { engine } = read;
  if (engine === "code") return { ...judge, engine, code: read.code };
  if (engine === "query") return { ...judge, engine, query: read.query };
  if (engine === "pii") return { ...judge, engine, pii: read.pii };
  if (engine === "topics") return { ...judge, engine };
  if (isExactCheck(engine)) {
    const { match, rules } = read.exact;
    const sent = engine === "exact_match" ? { match } : { rules };
    return { ...judge, engine, exact: { ...judge.exact, ...sent } };
  }
  return promptJudgeAfter({ judge, read, update });
}

/** The judge shown with the change made to it, or why the editor cannot hold the change. */
export function judgeAfterUpdate({
  judge,
  update,
  now,
}: {
  judge: JudgeDraft;
  update: JudgeUpdate;
  /** The judge's config as Langy reads it, which it may send back whole. */
  now: Readonly<Record<string, unknown>>;
}): JudgeAfterUpdate {
  const reading = readUpdate({ judge, update });
  if (reading.kind === "read_only") return { kind: "refused", reason: reading.reason };
  const next = judgeWithUpdate({ judge, read: reading.judge, update });
  const unheld = findUnheldNames({ judge: next, now, update });
  if (unheld.length === 0) return { kind: "judge", judge: next };
  const place =
    next.engine === "code" ? "Code goes in config.code" : "Settings go in config.settings";
  return {
    kind: "refused",
    reason: `The form has no ${unheld.join(", ")} for this judge. ${place}.`,
  };
}
