/**
 * Real schemas from the OpenAI Cookbook notebook on structured outputs (MIT).
 * @see modules/instant-eval-judge/specs/json-schema-passthrough.feature
 */

import type { SchemaFixture } from "./fixture-types.ts";

export const OPENAI_FIXTURES: readonly SchemaFixture[] = [
  {
    id: "openai-cookbook/math-reasoning-literal",
    family: "strict",
    strict: true,
    source: {
      name: "OpenAI Cookbook",
      url: "https://github.com/openai/openai-cookbook/blob/70ddb44b10ae224e8ae03e4c8a046c41957a7462/examples/Structured_Outputs_Intro.ipynb",
      commit: "70ddb44b10ae224e8ae03e4c8a046c41957a7462",
      path: "examples/Structured_Outputs_Intro.ipynb (notebook cell 6, counting all cells from 0)",
      licence: "MIT",
      derivedBy: "dict literal of the response_format read with ast.literal_eval",
    },
    schema: {
      type: "object",
      properties: {
        steps: {
          type: "array",
          items: {
            type: "object",
            properties: {
              explanation: {
                type: "string",
              },
              output: {
                type: "string",
              },
            },
            required: ["explanation", "output"],
            additionalProperties: false,
          },
        },
        final_answer: {
          type: "string",
        },
      },
      required: ["steps", "final_answer"],
      additionalProperties: false,
    },
    expected: { outcome: "refused", reason: "nested_value" },
    examples: [
      {
        json: {
          steps: [{ explanation: "Subtract 31.", output: "8x = -29" }],
          final_answer: "x = -29/8",
        },
      },
    ],
  },
  {
    id: "openai-cookbook/math-reasoning-pydantic",
    family: "nested",
    strict: false,
    source: {
      name: "OpenAI Cookbook",
      url: "https://github.com/openai/openai-cookbook/blob/70ddb44b10ae224e8ae03e4c8a046c41957a7462/examples/Structured_Outputs_Intro.ipynb",
      commit: "70ddb44b10ae224e8ae03e4c8a046c41957a7462",
      path: "examples/Structured_Outputs_Intro.ipynb (notebook cell 11, counting all cells from 0)::MathReasoning",
      licence: "MIT",
      derivedBy:
        "pydantic 2.12.5 model_json_schema(), Python 3.12, uv isolated environment, python -I; only the class definition run, by ast",
    },
    schema: {
      $defs: {
        Step: {
          properties: {
            explanation: {
              title: "Explanation",
              type: "string",
            },
            output: {
              title: "Output",
              type: "string",
            },
          },
          required: ["explanation", "output"],
          title: "Step",
          type: "object",
        },
      },
      properties: {
        steps: {
          items: {
            $ref: "#/$defs/Step",
          },
          title: "Steps",
          type: "array",
        },
        final_answer: {
          title: "Final Answer",
          type: "string",
        },
      },
      required: ["steps", "final_answer"],
      title: "MathReasoning",
      type: "object",
    },
    expected: { outcome: "refused", reason: "nested_value" },
    examples: [
      {
        json: {
          steps: [{ explanation: "Subtract 31.", output: "8x = -29" }],
          final_answer: "x = -29/8",
        },
      },
    ],
  },
  {
    id: "openai-cookbook/article-summary-pydantic",
    family: "score",
    strict: false,
    source: {
      name: "OpenAI Cookbook",
      url: "https://github.com/openai/openai-cookbook/blob/70ddb44b10ae224e8ae03e4c8a046c41957a7462/examples/Structured_Outputs_Intro.ipynb",
      commit: "70ddb44b10ae224e8ae03e4c8a046c41957a7462",
      path: "examples/Structured_Outputs_Intro.ipynb (notebook cell 20, counting all cells from 0)::ArticleSummary",
      licence: "MIT",
      derivedBy:
        "pydantic 2.12.5 model_json_schema(), Python 3.12, uv isolated environment, python -I; only the class definition run, by ast",
    },
    schema: {
      $defs: {
        Concept: {
          properties: {
            title: {
              title: "Title",
              type: "string",
            },
            description: {
              title: "Description",
              type: "string",
            },
          },
          required: ["title", "description"],
          title: "Concept",
          type: "object",
        },
      },
      properties: {
        invented_year: {
          title: "Invented Year",
          type: "integer",
        },
        summary: {
          title: "Summary",
          type: "string",
        },
        inventors: {
          items: {
            type: "string",
          },
          title: "Inventors",
          type: "array",
        },
        description: {
          title: "Description",
          type: "string",
        },
        concepts: {
          items: {
            $ref: "#/$defs/Concept",
          },
          title: "Concepts",
          type: "array",
        },
      },
      required: ["invented_year", "summary", "inventors", "description", "concepts"],
      title: "ArticleSummary",
      type: "object",
    },
    expected: { outcome: "refused", reason: "number_meaning_unknown" },
    examples: [
      {
        json: {
          invented_year: 1876,
          summary: "A telephone.",
          inventors: ["Bell"],
          description: "Carries voice.",
          concepts: [{ title: "Transducer", description: "Turns sound into current." }],
        },
      },
    ],
  },
  {
    id: "openai-cookbook/product-search-parameters",
    family: "ref",
    strict: false,
    source: {
      name: "OpenAI Cookbook",
      url: "https://github.com/openai/openai-cookbook/blob/70ddb44b10ae224e8ae03e4c8a046c41957a7462/examples/Structured_Outputs_Intro.ipynb",
      commit: "70ddb44b10ae224e8ae03e4c8a046c41957a7462",
      path: "examples/Structured_Outputs_Intro.ipynb (notebook cell 25, counting all cells from 0)::ProductSearchParameters",
      licence: "MIT",
      derivedBy:
        "pydantic 2.12.5 model_json_schema(), Python 3.12, uv isolated environment, python -I; only the class definitions of Category and ProductSearchParameters run, by ast",
    },
    schema: {
      $defs: {
        Category: {
          enum: ["shoes", "jackets", "tops", "bottoms"],
          title: "Category",
          type: "string",
        },
      },
      properties: {
        category: {
          $ref: "#/$defs/Category",
        },
        subcategory: {
          title: "Subcategory",
          type: "string",
        },
        color: {
          title: "Color",
          type: "string",
        },
      },
      required: ["category", "subcategory", "color"],
      title: "ProductSearchParameters",
      type: "object",
    },
    expected: { outcome: "refused", reason: "reference" },
    examples: [{ json: { category: "shoes", subcategory: "sneakers", color: "blue" } }],
  },
];
