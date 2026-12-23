/** The evaluations the upgrade moved, of every kind, as the editor's moved suite opens them. */
import {
  deriveMonitorMatchPlan,
  MONITOR_MOVED_CONVERSATION_QUERY,
  MONITOR_MOVED_QUERY,
} from "@langwatch/monitor-contract";

export const TRACE_ID = "d4e5f60718293a4b5c6d7e8f7f3a91c2";
export const WINDOW = { from: "2026-12-11T00:00:00.000Z", to: "2026-12-18T00:00:00.000Z" };
export const LISTED = { traceId: TRACE_ID, variables: { input: "How much is the stay?" } };

export const verdict = () => ({
  ...LISTED,
  status: "processed",
  passed: true,
  score: null,
  label: null,
  details: null,
  costUsd: 0,
});

export function planOf({ level, query }: { level: string; query: string }) {
  const [select = "", rest = ""] = query.split(/\sFROM\s+/i);
  const where = /\sWHERE\s+([\s\S]*)$/i.exec(rest)?.[1]?.trim();
  return deriveMonitorMatchPlan({
    level: level === "trace" ? "trace" : "conversation",
    conditions: where ? [{ text: where, expression: { kind: "column", name: where } }] : [],
    selections: select
      .replace(/^\s*SELECT\s+/i, "")
      .split(",")
      .map((text) => ({
        text: text.trim(),
        alias: /\s+AS\s+(\w+)$/i.exec(text.trim())?.[1] ?? null,
        appFunction: null,
      })),
    endRule: null,
    endConditions: [],
  });
}

export function judgeOf(checkType: string, settings: Record<string, unknown>) {
  return { type: "evaluator", config: { evaluatorType: checkType, settings } };
}

export const PROMPT = {
  model: "openai/gpt-5",
  max_tokens: 4000,
  prompt: "Was the guest told the price?",
};
const CODE = {
  type: "code",
  config: {
    code: "class Code:\n    def __call__(self, input: str = None, output: str = None):\n        return {}",
    inputs: ["input", "output"].map((identifier) => ({ identifier, type: "str" })),
  },
};

const KINDS = [
  {
    kind: "a yes/no judge",
    checkType: "langevals/llm_boolean",
    evaluator: judgeOf("langevals/llm_boolean", PROMPT),
    readsWhole: true,
  },
  {
    kind: "a score judge",
    checkType: "langevals/llm_score",
    evaluator: judgeOf("langevals/llm_score", { ...PROMPT, min: 1, max: 5 }),
    readsWhole: true,
  },
  {
    kind: "a category judge",
    checkType: "langevals/llm_category",
    evaluator: judgeOf("langevals/llm_category", {
      ...PROMPT,
      categories: [
        { name: "told", description: "" },
        { name: "missed", description: "" },
      ],
    }),
    readsWhole: true,
  },
  {
    kind: "PII detection",
    checkType: "presidio/pii_detection",
    evaluator: judgeOf("presidio/pii_detection", { entities: { email_address: true } }),
    readsWhole: false,
  },
  {
    kind: "a code evaluator",
    checkType: "code/evaluator_saved",
    evaluator: CODE,
    readsWhole: false,
  },
  {
    kind: "a workflow evaluator",
    checkType: "custom/evaluator_saved",
    evaluator: { type: "workflow", config: {}, workflowId: "workflow_1" },
    readsWhole: false,
  },
];

export const CASES = KINDS.flatMap((kind) => [
  {
    ...kind,
    level: "trace",
    stored: "stored",
    mappings: {
      mapping: { input: { source: "input" }, output: { source: "output" } },
      expansions: [],
    },
    reads: "input from the trace's input, output from the trace's output",
  },
  {
    ...kind,
    level: "trace",
    stored: "no",
    mappings: null,
    reads: kind.readsWhole ? "input from the whole trace" : "input from the trace's input",
  },
  {
    ...kind,
    level: "thread",
    stored: "stored",
    mappings: {
      mapping: { input: { type: "thread", source: "formatted_traces" } },
      expansions: [],
    },
    reads: "input from the whole conversation",
  },
  {
    ...kind,
    level: "thread",
    stored: "no",
    mappings: null,
    reads: kind.readsWhole ? "input from the whole conversation" : "input from the conversation's",
  },
]);
type Case = (typeof CASES)[number];

export const KEPT = [{ field: "metadata.labels", rule: "contains", value: "vip" }];
const END_RULE = { onEndedAttribute: false, alsoEndsWhen: null, quietMinutes: 30 };

/** The evaluation as the move leaves it, or with the query a member saved since. */
export function saved(
  {
    checkType,
    level,
    evaluator,
    mappings,
  }: Pick<Case, "checkType" | "level" | "evaluator"> & {
    mappings: unknown;
  },
  overrides: Record<string, unknown> = {},
) {
  const query =
    (overrides.query as string | undefined) ??
    (level === "thread" ? MONITOR_MOVED_CONVERSATION_QUERY : MONITOR_MOVED_QUERY);
  return {
    id: "monitor_1",
    name: "Price told",
    checkType,
    query,
    matchPlan: planOf({ level, query }),
    endRule: level === "thread" ? END_RULE : null,
    level,
    executionMode: "ON_MESSAGE",
    evaluatorId: "evaluator_saved",
    evaluator: { id: "evaluator_saved", name: "Price told", workflowId: null, ...evaluator },
    preconditions: [],
    mappings,
    parameters: {},
    sample: 1,
    dailyCapUsd: null,
    evaluatorLabel: null,
    ...overrides,
  };
}

export const JUDGE = CASES[0]!;
export const CODE_CASE = CASES.find((one) => one.checkType.startsWith("code/"))!;
