/**
 * Real schemas from Ragas's Pydantic output models, derived mechanically at a pinned commit.
 * @see modules/instant-eval-judge/specs/json-schema-passthrough.feature
 */

import type { SchemaFixture } from "./fixture-types.ts";

export const RAGAS_FIXTURES: readonly SchemaFixture[] = [
  {
    id: "ragas/aspect-critic-output",
    family: "reasoning",
    strict: false,
    source: {
      name: "Ragas",
      url: "https://github.com/explodinggradients/ragas/blob/8c63f10d500c44efbf24fdb9e2920de2104c321c/src/ragas/metrics/_aspect_critic.py",
      commit: "8c63f10d500c44efbf24fdb9e2920de2104c321c",
      path: "src/ragas/metrics/_aspect_critic.py::AspectCriticOutput",
      licence: "Apache-2.0",
      derivedBy:
        "pydantic 2.12.5 model_json_schema(), Python 3.12, uv isolated environment, python -I; only the class definition(s) of AspectCriticOutput run, by ast, with pydantic and typing as the namespace",
    },
    schema: {
      properties: {
        reason: {
          description: "Reason for the verdict",
          title: "Reason",
          type: "string",
        },
        verdict: {
          description: "The verdict (0 or 1) for the submission",
          title: "Verdict",
          type: "integer",
        },
      },
      required: ["reason", "verdict"],
      title: "AspectCriticOutput",
      type: "object",
    },
    expected: { outcome: "refused", reason: "free_text" },
    examples: [{ json: { reason: "The answer is on topic.", verdict: 1 } }],
  },
  {
    id: "ragas/simple-criteria-output",
    family: "reasoning",
    strict: false,
    source: {
      name: "Ragas",
      url: "https://github.com/explodinggradients/ragas/blob/8c63f10d500c44efbf24fdb9e2920de2104c321c/src/ragas/metrics/_simple_criteria.py",
      commit: "8c63f10d500c44efbf24fdb9e2920de2104c321c",
      path: "src/ragas/metrics/_simple_criteria.py::SimpleCriteriaOutput",
      licence: "Apache-2.0",
      derivedBy:
        "pydantic 2.12.5 model_json_schema(), Python 3.12, uv isolated environment, python -I; only the class definition(s) of SimpleCriteriaOutput run, by ast, with pydantic and typing as the namespace",
    },
    schema: {
      properties: {
        reason: {
          description: "Reason for the scoring",
          title: "Reason",
          type: "string",
        },
        score: {
          description: "The score for the submission",
          title: "Score",
          type: "integer",
        },
      },
      required: ["reason", "score"],
      title: "SimpleCriteriaOutput",
      type: "object",
    },
    expected: { outcome: "refused", reason: "free_text" },
    examples: [{ json: { reason: "Clear and short.", score: 4 } }],
  },
  {
    id: "ragas/context-precision-output",
    family: "reasoning",
    strict: false,
    source: {
      name: "Ragas",
      url: "https://github.com/explodinggradients/ragas/blob/8c63f10d500c44efbf24fdb9e2920de2104c321c/src/ragas/metrics/collections/context_precision/util.py",
      commit: "8c63f10d500c44efbf24fdb9e2920de2104c321c",
      path: "src/ragas/metrics/collections/context_precision/util.py::ContextPrecisionOutput",
      licence: "Apache-2.0",
      derivedBy:
        "pydantic 2.12.5 model_json_schema(), Python 3.12, uv isolated environment, python -I; only the class definition(s) of ContextPrecisionOutput run, by ast, with pydantic and typing as the namespace",
    },
    schema: {
      description: "Structured output for context precision evaluation.",
      properties: {
        reason: {
          description: "Reason for verification",
          title: "Reason",
          type: "string",
        },
        verdict: {
          description: "Binary (0/1) verdict of verification",
          title: "Verdict",
          type: "integer",
        },
      },
      required: ["reason", "verdict"],
      title: "ContextPrecisionOutput",
      type: "object",
    },
    expected: { outcome: "refused", reason: "free_text" },
    examples: [{ json: { reason: "The context supports it.", verdict: 1 } }],
  },
  {
    id: "ragas/answer-accuracy-output",
    family: "score",
    strict: false,
    source: {
      name: "Ragas",
      url: "https://github.com/explodinggradients/ragas/blob/8c63f10d500c44efbf24fdb9e2920de2104c321c/src/ragas/metrics/collections/answer_accuracy/util.py",
      commit: "8c63f10d500c44efbf24fdb9e2920de2104c321c",
      path: "src/ragas/metrics/collections/answer_accuracy/util.py::AnswerAccuracyOutput",
      licence: "Apache-2.0",
      derivedBy:
        "pydantic 2.12.5 model_json_schema(), Python 3.12, uv isolated environment, python -I; only the class definition(s) of AnswerAccuracyOutput run, by ast, with pydantic and typing as the namespace",
    },
    schema: {
      description: "Structured output for answer accuracy evaluation.",
      properties: {
        rating: {
          description: "Accuracy rating (0, 2, or 4)",
          title: "Rating",
          type: "integer",
        },
      },
      required: ["rating"],
      title: "AnswerAccuracyOutput",
      type: "object",
    },
    expected: { outcome: "refused", reason: "number_meaning_unknown" },
    examples: [{ json: { rating: 4 } }],
  },
  {
    id: "ragas/answer-relevance-output",
    family: "reasoning",
    strict: false,
    source: {
      name: "Ragas",
      url: "https://github.com/explodinggradients/ragas/blob/8c63f10d500c44efbf24fdb9e2920de2104c321c/src/ragas/metrics/collections/answer_relevancy/util.py",
      commit: "8c63f10d500c44efbf24fdb9e2920de2104c321c",
      path: "src/ragas/metrics/collections/answer_relevancy/util.py::AnswerRelevanceOutput",
      licence: "Apache-2.0",
      derivedBy:
        "pydantic 2.12.5 model_json_schema(), Python 3.12, uv isolated environment, python -I; only the class definition(s) of AnswerRelevanceOutput run, by ast, with pydantic and typing as the namespace",
    },
    schema: {
      description: "Structured output for answer relevance question generation.",
      properties: {
        question: {
          description: "Question that can be answered from the response",
          title: "Question",
          type: "string",
        },
        noncommittal: {
          description: "1 if the response is evasive/vague, 0 if it is substantive",
          title: "Noncommittal",
          type: "integer",
        },
      },
      required: ["question", "noncommittal"],
      title: "AnswerRelevanceOutput",
      type: "object",
    },
    expected: { outcome: "refused", reason: "free_text" },
    examples: [{ json: { question: "What is the capital of France?", noncommittal: 0 } }],
  },
  {
    id: "ragas/nli-statement-output",
    family: "nested",
    strict: false,
    source: {
      name: "Ragas",
      url: "https://github.com/explodinggradients/ragas/blob/8c63f10d500c44efbf24fdb9e2920de2104c321c/src/ragas/metrics/collections/faithfulness/util.py",
      commit: "8c63f10d500c44efbf24fdb9e2920de2104c321c",
      path: "src/ragas/metrics/collections/faithfulness/util.py::NLIStatementOutput",
      licence: "Apache-2.0",
      derivedBy:
        "pydantic 2.12.5 model_json_schema(), Python 3.12, uv isolated environment, python -I; only the class definition(s) of NLIStatementOutput run, by ast, with pydantic and typing as the namespace",
    },
    schema: {
      $defs: {
        StatementFaithfulnessAnswer: {
          description: "Individual statement with reason and verdict for NLI evaluation.",
          properties: {
            statement: {
              description: "the original statement, word-by-word",
              title: "Statement",
              type: "string",
            },
            reason: {
              description: "the reason of the verdict",
              title: "Reason",
              type: "string",
            },
            verdict: {
              description: "the verdict(0/1) of the faithfulness",
              title: "Verdict",
              type: "integer",
            },
          },
          required: ["statement", "reason", "verdict"],
          title: "StatementFaithfulnessAnswer",
          type: "object",
        },
      },
      description: "Structured output for NLI statement evaluation.",
      properties: {
        statements: {
          description: "Evaluated statements with verdicts",
          items: {
            $ref: "#/$defs/StatementFaithfulnessAnswer",
          },
          title: "Statements",
          type: "array",
        },
      },
      required: ["statements"],
      title: "NLIStatementOutput",
      type: "object",
    },
    expected: { outcome: "refused", reason: "nested_value" },
    examples: [
      {
        json: {
          statements: [
            { statement: "Paris is in France.", reason: "The context says so.", verdict: 1 },
          ],
        },
      },
    ],
  },
];
