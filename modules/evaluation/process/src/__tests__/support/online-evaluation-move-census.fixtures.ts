/** The trace fields and preconditions the fleet stores, for the online evaluations move census. */
import type { ExecuteEvaluationCommandData } from "@langwatch/evaluation-contract";

/** A command's trace fields, in the shapes the stored preconditions of the fleet read. */
export const CENSUS_TRACES: readonly Partial<ExecuteEvaluationCommandData>[] = [
  {},
  { origin: "application", customMetadata: { environment: "production" } },
  { origin: "application", customMetadata: { environment: "Production" } },
  { origin: "application", customMetadata: { environment: "staging" } },
  { origin: "coding_agent", customMetadata: { environment: "production" } },
  { customMetadata: { environment: "production" } },
  {
    origin: "application",
    customMetadata: { tools: '["lookup_order","refund"]', task_type: "deal_screen" },
  },
  { origin: "application", customMetadata: { tools: "none", task_type: "conflict_check_x" } },
  { computedInput: "Please RESET my password", computedOutput: "Sorry, I cannot do that" },
  { computedInput: "Hook input: run", computedOutput: "done", spanTypes: ["llm"] },
  { computedInput: "what is in my policy?", spanTypes: ["rag", "llm"] },
  { computedOutput: "Here you go" },
];

export type CensusPrecondition = Readonly<{
  field: string;
  rule: string;
  key?: string;
  value: string;
}>;

/** The preconditions the fleet stores, metadata keys in their four spellings. */
export const CENSUS_PRECONDITIONS: readonly (readonly CensusPrecondition[])[] = [
  ...[
    "environment",
    "metadata.environment",
    "langwatch.metadata.environment",
    "metadata·environment",
  ].map((key) => [
    { field: "traces.origin", rule: "is", value: "application" },
    { field: "metadata.value", rule: "is", key, value: "production" },
  ]),
  [{ field: "traces.origin", rule: "is", value: "coding_agent" }],
  [{ field: "metadata.value", rule: "contains", key: "tools", value: "lookup_order" }],
  [
    {
      field: "metadata.value",
      rule: "matches_regex",
      key: "task_type",
      value: "^(conflict_check|deal_screen)$",
    },
  ],
  [{ field: "input", rule: "matches_regex", value: "password|reset|unlock" }],
  [{ field: "output", rule: "matches_regex", value: "can.?t|cannot|sorry" }],
  [{ field: "input", rule: "not_contains", value: "Hook input:" }],
  [{ field: "spans.type", rule: "is", value: "rag" }],
];

/** Every census trace under a few ids, so a sample of one half keeps some and drops some. */
export const CENSUS_RUNS = CENSUS_TRACES.flatMap((fields, index) =>
  [0, 1, 2].map((copy) => ({
    traceId: `trace-census-${index}-${copy}`,
    threadId: `conversation-census-${index}-${copy}`,
    fields,
  })),
);
