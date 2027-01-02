/**
 * @vitest-environment node
 * A code or a workflow evaluator gets the same data on its stored mappings, after the move to a
 * query, and from a query that selects the same fields.
 * @see modules/evaluation/specs/online-evaluation-move-data.feature
 */
import {
  type MappingState,
  SERVER_ONLY_THREAD_SOURCES,
  SERVER_ONLY_TRACE_SOURCES,
  THREAD_MAPPINGS,
  TRACE_MAPPINGS,
} from "@langwatch/dataset-contract";
import type { Trace } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import {
  handedAfterMove,
  handedBeforeMove,
  handedBySelection,
  MOVED_TRACE_ID,
  type MoveLevel,
  PASS_THROUGH_EVALUATORS,
} from "./support/online-evaluation-move-data.fixtures.ts";

type FieldMapping = MappingState["mapping"][string];

const LEVELS = ["trace", "thread"] as const satisfies readonly MoveLevel[];
const RUNS = PASS_THROUGH_EVALUATORS.flatMap((evaluatorType) =>
  LEVELS.map((level) => ({ evaluatorType, level })),
);

/** The names a person gives a field, those the built-in evaluators treat specially among them. */
const FIELD_NAMES = [
  "conversation",
  "input",
  "output",
  "contexts",
  "expected_output",
  "expected_contexts",
  "trace_id",
  "thread_id",
  "messages",
  "TraceCount",
  "TraceId",
  "ConversationId",
  "Conversation",
  "Customer Question",
  "null",
] as const;

/** Each value a trace can hold at a mapped source. */
const VALUES: Readonly<Record<string, unknown>> = {
  text: "Where is my order?",
  empty: "",
  nothing: null,
  word_null: "null",
  list: ["first", "second"],
  empty_list: [],
  object: { city: "Utrecht", nested: { lines: 2 } },
  turns: [{ input: "Hi", output: "Hello" }],
  number: 42,
  zero: 0,
  numeric_text: "42",
  yes: true,
  no: false,
  json_text: '{"a":1}',
};
const ABSENT = "absent";

function traceOf(overrides: Partial<Trace>): Trace {
  return {
    trace_id: MOVED_TRACE_ID,
    project_id: "project-evaluation-test",
    metadata: { thread_id: "conversation-1", ...VALUES },
    timestamps: { started_at: 1_000, inserted_at: 1_000, updated_at: 1_000 },
    input: { value: "Where is my order?" },
    output: { value: "It leaves tomorrow." },
    spans: [],
    ...overrides,
  };
}

const FULL_TRACE = traceOf({
  metrics: { total_cost: 0.5, prompt_tokens: 10, completion_tokens: 2 },
  spans: [
    {
      span_id: "span-1",
      trace_id: MOVED_TRACE_ID,
      type: "llm",
      name: "answer",
      input: { type: "text", value: "Where is my order?" },
      output: { type: "text", value: "It leaves tomorrow." },
      timestamps: { started_at: 1_000, finished_at: 2_000 },
    },
    {
      span_id: "span-2",
      trace_id: MOVED_TRACE_ID,
      type: "rag",
      name: "lookup",
      contexts: [{ document_id: "doc-1", chunk_id: "chunk-1", content: "Orders leave daily." }],
      timestamps: { started_at: 1_000, finished_at: 2_000 },
    },
  ],
  events: [
    {
      event_id: "event-1",
      event_type: "thumbs_up_down",
      project_id: "project-evaluation-test",
      metrics: { vote: 1 },
      event_details: { feedback: "good" },
      trace_id: MOVED_TRACE_ID,
      timestamps: { started_at: 1_000, inserted_at: 1_000, updated_at: 1_000 },
    },
  ],
});
/** A conversation whose judged trace holds every value, no value, or the word null. */
const CONVERSATIONS: Readonly<Record<string, readonly Trace[]>> = {
  full: [FULL_TRACE, traceOf({ trace_id: "trace-2", input: { value: "And now?" } })],
  bare: [
    traceOf({ input: undefined, output: undefined, metadata: { thread_id: "conversation-1" } }),
  ],
  blank: [traceOf({ input: { value: "" }, output: { value: "null" } })],
};

/** Every source a mapping can name, with the keys that reach inside it. */
const SOURCES: readonly FieldMapping[] = [
  ...Object.keys(TRACE_MAPPINGS).map((source) => ({ source }) as FieldMapping),
  ...SERVER_ONLY_TRACE_SOURCES.map((source) => ({ source })),
  ...[...Object.keys(VALUES), ABSENT, "*"].map((key) => ({ source: "metadata" as const, key })),
  { source: "spans", key: "*", subkey: "output" },
  { source: "spans", key: "answer", subkey: "input" },
  { source: "spans", key: ABSENT },
  { source: "events", key: "thumbs_up_down", subkey: "metrics.vote" },
  { source: "events", key: "thumbs_up_down", subkey: "event_details.feedback" },
  { source: "evaluations", key: ABSENT, subkey: "passed" },
  { source: "threads", selectedFields: ["input", "output"] },
  { source: "" },
  ...Object.keys(THREAD_MAPPINGS).map((source) => ({ type: "thread", source }) as FieldMapping),
  ...SERVER_ONLY_THREAD_SOURCES.map((source) => ({ type: "thread" as const, source })),
  { type: "thread", source: "traces", selectedFields: ["input", "output"] },
  { type: "thread", source: "" },
];

describe.each(RUNS)("given $evaluatorType judging at $level level", ({ evaluatorType, level }) => {
  const text: FieldMapping = { source: "metadata", key: "text" };
  const mapping = { conversation: text, question: { source: "input" } } as const;
  const run = { evaluatorType, level, traces: CONVERSATIONS["full"]!, mapping };

  /** @scenario "A moved code or workflow evaluation gets the data its mappings gave it before" */
  it("gets a mapped text field called conversation before and after the move", async () => {
    const before = await handedBeforeMove(run);

    expect(before).toMatchObject({
      conversation: "Where is my order?",
      question: "Where is my order?",
    });
    expect(await handedAfterMove(run)).toEqual(before);
  });

  /** @scenario "A query that selects the mapped fields gives code and a workflow the same data" */
  it("gets the same text from a query that selects it as conversation", async () => {
    const row = { conversation: "Where is my order?", question: "Where is my order?" };

    expect(await handedBySelection({ run, row })).toEqual(await handedBeforeMove(run));
  });

  /** @scenario "A moved code or workflow evaluation gets the data its mappings gave it before" */
  it.each(Object.keys(CONVERSATIONS))(
    "gets every source under every field name as before the move (%s trace)",
    async (kind) => {
      const traces = CONVERSATIONS[kind]!;
      for (const source of SOURCES) {
        for (const name of FIELD_NAMES) {
          const each = { evaluatorType, level, traces, mapping: { [name]: source } };
          const before = await handedBeforeMove(each);
          const where = `${name} from ${JSON.stringify(source)}`;
          expect(Object.hasOwn(before, name) || source.source === "", where).toBe(true);
          expect(await handedAfterMove(each), where).toStrictEqual(before);
        }
      }
    },
  );

  /** @scenario "Code and a workflow read every value a query selects as selected" */
  it.each(FIELD_NAMES)("gets every kind of value a query selects as %s", async (name) => {
    for (const value of Object.values(VALUES)) {
      const handed = await handedBySelection({ run, row: { [name]: value, other: "kept" } });
      expect(handed).toMatchObject({ [name]: value, other: "kept" });
    }
  });
});
