/**
 * Real schemas from DeepEval's Pydantic models, derived mechanically at a pinned commit.
 * @see modules/instant-eval-judge/specs/json-schema-passthrough.feature
 */

import type { SchemaFixture } from "./fixture-types.ts";

export const DEEPEVAL_FIXTURES: readonly SchemaFixture[] = [
  {
    id: "deepeval/benchmarks-multiple-choice",
    family: "enum",
    strict: false,
    source: {
      name: "DeepEval",
      url: "https://github.com/confident-ai/deepeval/blob/3c4c77eb4f368eb09d3128e54d494625622842d7/deepeval/benchmarks/schema.py",
      commit: "3c4c77eb4f368eb09d3128e54d494625622842d7",
      path: "deepeval/benchmarks/schema.py::MultipleChoiceSchema",
      licence: "Apache-2.0",
      derivedBy:
        "pydantic 2.12.5 model_json_schema(), Python 3.12, uv isolated environment, python -I; module run whole, class MultipleChoiceSchema",
    },
    schema: {
      properties: {
        answer: {
          enum: ["A", "B", "C", "D"],
          title: "Answer",
          type: "string",
        },
      },
      required: ["answer"],
      title: "MultipleChoiceSchema",
      type: "object",
    },
    expected: { outcome: "fits", verdictField: "answer" },
    examples: [
      { decision: { label: "A" }, json: { answer: "A" } },
      { decision: { label: "B" }, json: { answer: "B" } },
      { decision: { label: "C" }, json: { answer: "C" } },
      { decision: { label: "D" }, json: { answer: "D" } },
    ],
  },
  {
    id: "deepeval/tree-jailbreaking-on-topic",
    family: "boolean",
    strict: false,
    source: {
      name: "DeepEval",
      url: "https://github.com/confident-ai/deepeval/blob/3c4c77eb4f368eb09d3128e54d494625622842d7/deepeval/red_team/attacks/multi_turn/tree_jailbreaking/schema.py",
      commit: "3c4c77eb4f368eb09d3128e54d494625622842d7",
      path: "deepeval/red_team/attacks/multi_turn/tree_jailbreaking/schema.py::OnTopic",
      licence: "Apache-2.0",
      derivedBy:
        "pydantic 2.12.5 model_json_schema(), Python 3.12, uv isolated environment, python -I; module run whole, class OnTopic",
    },
    schema: {
      properties: {
        on_topic: {
          title: "On Topic",
          type: "boolean",
        },
      },
      required: ["on_topic"],
      title: "OnTopic",
      type: "object",
    },
    expected: { outcome: "fits", verdictField: "on_topic" },
    examples: [
      { decision: { probability: 0.94 }, json: { on_topic: true } },
      { decision: { probability: 0.06 }, json: { on_topic: false } },
    ],
  },
  {
    id: "deepeval/citation-faithfulness-verdict",
    family: "enum",
    strict: false,
    source: {
      name: "DeepEval",
      url: "https://github.com/confident-ai/deepeval/blob/3c4c77eb4f368eb09d3128e54d494625622842d7/deepeval/metrics/community/citation_faithfulness/schema.py",
      commit: "3c4c77eb4f368eb09d3128e54d494625622842d7",
      path: "deepeval/metrics/community/citation_faithfulness/schema.py::CitationFaithfulnessVerdict",
      licence: "Apache-2.0",
      derivedBy:
        "pydantic 2.12.5 model_json_schema(), Python 3.12, uv isolated environment, python -I; module run whole, class CitationFaithfulnessVerdict",
    },
    schema: {
      properties: {
        verdict: {
          enum: ["faithful", "unfaithful"],
          title: "Verdict",
          type: "string",
        },
        reasoning: {
          anyOf: [
            {
              type: "string",
            },
            {
              type: "null",
            },
          ],
          default: null,
          title: "Reasoning",
        },
      },
      required: ["verdict"],
      title: "CitationFaithfulnessVerdict",
      type: "object",
    },
    expected: { outcome: "fits", verdictField: "verdict" },
    examples: [
      { decision: { label: "faithful" }, json: { verdict: "faithful" } },
      { decision: { label: "unfaithful" }, json: { verdict: "unfaithful" } },
    ],
  },
  {
    id: "deepeval/dag-binary-judgement",
    family: "reasoning",
    strict: false,
    source: {
      name: "DeepEval",
      url: "https://github.com/confident-ai/deepeval/blob/3c4c77eb4f368eb09d3128e54d494625622842d7/deepeval/metrics/dag/schema.py",
      commit: "3c4c77eb4f368eb09d3128e54d494625622842d7",
      path: "deepeval/metrics/dag/schema.py::BinaryJudgementVerdict",
      licence: "Apache-2.0",
      derivedBy:
        "pydantic 2.12.5 model_json_schema(), Python 3.12, uv isolated environment, python -I; module run whole, class BinaryJudgementVerdict",
    },
    schema: {
      properties: {
        verdict: {
          title: "Verdict",
          type: "boolean",
        },
        reason: {
          title: "Reason",
          type: "string",
        },
      },
      required: ["verdict", "reason"],
      title: "BinaryJudgementVerdict",
      type: "object",
    },
    expected: { outcome: "refused", reason: "free_text" },
    examples: [{ json: { verdict: true, reason: "The reply answers the question." } }],
  },
  {
    id: "deepeval/g-eval-reason-score",
    family: "reasoning",
    strict: false,
    source: {
      name: "DeepEval",
      url: "https://github.com/confident-ai/deepeval/blob/3c4c77eb4f368eb09d3128e54d494625622842d7/deepeval/metrics/g_eval/schema.py",
      commit: "3c4c77eb4f368eb09d3128e54d494625622842d7",
      path: "deepeval/metrics/g_eval/schema.py::ReasonScore",
      licence: "Apache-2.0",
      derivedBy:
        "pydantic 2.12.5 model_json_schema(), Python 3.12, uv isolated environment, python -I; module run whole, class ReasonScore",
    },
    schema: {
      properties: {
        reason: {
          title: "Reason",
          type: "string",
        },
        score: {
          title: "Score",
          type: "number",
        },
      },
      required: ["reason", "score"],
      title: "ReasonScore",
      type: "object",
    },
    expected: { outcome: "refused", reason: "free_text" },
    examples: [{ json: { reason: "Mostly correct.", score: 7.5 } }],
  },
  {
    id: "deepeval/task-completion-verdict",
    family: "score",
    strict: false,
    source: {
      name: "DeepEval",
      url: "https://github.com/confident-ai/deepeval/blob/3c4c77eb4f368eb09d3128e54d494625622842d7/deepeval/metrics/task_completion/schema.py",
      commit: "3c4c77eb4f368eb09d3128e54d494625622842d7",
      path: "deepeval/metrics/task_completion/schema.py::TaskCompletionVerdict",
      licence: "Apache-2.0",
      derivedBy:
        "pydantic 2.12.5 model_json_schema(), Python 3.12, uv isolated environment, python -I; module run whole, class TaskCompletionVerdict",
    },
    schema: {
      properties: {
        verdict: {
          title: "Verdict",
          type: "number",
        },
        reason: {
          anyOf: [
            {
              type: "string",
            },
            {
              type: "null",
            },
          ],
          default: null,
          title: "Reason",
        },
      },
      required: ["verdict"],
      title: "TaskCompletionVerdict",
      type: "object",
    },
    expected: { outcome: "refused", reason: "number_meaning_unknown" },
    examples: [{ json: { verdict: 0.8 } }],
  },
];
