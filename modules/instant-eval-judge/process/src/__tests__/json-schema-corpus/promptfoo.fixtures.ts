/**
 * Real schemas from promptfoo's example files, read as they are at a pinned commit.
 * @see modules/instant-eval-judge/specs/json-schema-passthrough.feature
 */

import type { SchemaFixture } from "./fixture-types.ts";

export const PROMPTFOO_FIXTURES: readonly SchemaFixture[] = [
  {
    id: "promptfoo/anthropic-customer-schema",
    family: "free-text",
    strict: false,
    source: {
      name: "promptfoo",
      url: "https://github.com/promptfoo/promptfoo/blob/aa42098f8a669edf8075ca7746f027ad171b7c4a/examples/anthropic/structured-outputs/customer_schema.json",
      commit: "aa42098f8a669edf8075ca7746f027ad171b7c4a",
      path: "examples/anthropic/structured-outputs/customer_schema.json",
      licence: "MIT",
    },
    schema: {
      type: "object",
      properties: {
        customer_name: {
          type: "string",
        },
        customer_email: {
          type: "string",
        },
        company: {
          type: "string",
        },
        current_plan: {
          type: "string",
        },
        requested_plan: {
          type: "string",
        },
        demo_requested: {
          type: "boolean",
        },
      },
      required: ["customer_name", "customer_email", "demo_requested"],
      additionalProperties: false,
    },
    expected: { outcome: "refused", reason: "free_text" },
    examples: [
      {
        json: { customer_name: "Ada", customer_email: "ada@example.invalid", demo_requested: true },
      },
    ],
  },
  {
    id: "promptfoo/vertex-tweet-schema",
    family: "free-text",
    strict: false,
    source: {
      name: "promptfoo",
      url: "https://github.com/promptfoo/promptfoo/blob/aa42098f8a669edf8075ca7746f027ad171b7c4a/examples/google-vertex/response-schema.json",
      commit: "aa42098f8a669edf8075ca7746f027ad171b7c4a",
      path: "examples/google-vertex/response-schema.json",
      licence: "MIT",
    },
    schema: {
      type: "object",
      properties: {
        tweet: {
          description: "The tweet content",
          type: "string",
        },
      },
      required: ["tweet"],
    },
    expected: { outcome: "refused", reason: "free_text" },
    examples: [{ json: { tweet: "Shipping today." } }],
  },
  {
    id: "promptfoo/openai-responses-event-schema",
    family: "nested",
    strict: false,
    source: {
      name: "promptfoo",
      url: "https://github.com/promptfoo/promptfoo/blob/aa42098f8a669edf8075ca7746f027ad171b7c4a/examples/openai-responses/event_schema.json",
      commit: "aa42098f8a669edf8075ca7746f027ad171b7c4a",
      path: "examples/openai-responses/event_schema.json",
      licence: "MIT",
    },
    schema: {
      type: "object",
      properties: {
        event_name: {
          type: "string",
          description: "The name of the event",
        },
        date: {
          type: "string",
          description: "When the event takes place",
        },
        location: {
          type: "string",
          description: "Where the event takes place",
        },
        participants: {
          type: "array",
          items: {
            type: "string",
          },
          description: "People attending the event",
        },
        description: {
          type: "string",
          description: "Brief description of the event",
        },
      },
      required: ["event_name", "date", "location", "participants", "description"],
      additionalProperties: false,
    },
    expected: { outcome: "refused", reason: "free_text" },
    examples: [
      {
        json: {
          event_name: "Launch",
          date: "2026-01-02",
          location: "Online",
          participants: ["Ada", "Grace"],
          description: "A launch.",
        },
      },
    ],
  },
  {
    id: "promptfoo/structured-output-support-analysis",
    family: "strict",
    strict: true,
    source: {
      name: "promptfoo",
      url: "https://github.com/promptfoo/promptfoo/blob/aa42098f8a669edf8075ca7746f027ad171b7c4a/examples/openai-structured-output/schema.chat.json",
      commit: "aa42098f8a669edf8075ca7746f027ad171b7c4a",
      path: "examples/openai-structured-output/schema.chat.json#/json_schema/schema",
      licence: "MIT",
    },
    schema: {
      type: "object",
      properties: {
        query_summary: {
          type: "string",
          description: "A brief summary of the customer's query",
        },
        category: {
          type: "string",
          enum: [
            "billing",
            "technical_issue",
            "product_inquiry",
            "complaint",
            "feature_request",
            "other",
          ],
          description: "The main category of the customer's query",
        },
        sentiment: {
          type: "string",
          enum: ["positive", "neutral", "negative"],
          description: "The overall sentiment of the customer's query",
        },
        urgency: {
          type: "string",
          enum: ["1", "2", "3", "4", "5"],
          description: "The urgency level of the query, where 1 is lowest and 5 is highest",
        },
        suggested_actions: {
          type: "array",
          items: {
            type: "object",
            properties: {
              action: {
                type: "string",
                description: "A specific action to be taken",
              },
              priority: {
                type: "string",
                enum: ["low", "medium", "high"],
              },
            },
            required: ["action", "priority"],
            additionalProperties: false,
          },
        },
        estimated_resolution_time: {
          type: "string",
          description: "Estimated time to resolve the query (e.g., '2 hours', '1 day')",
        },
      },
      required: [
        "query_summary",
        "category",
        "sentiment",
        "urgency",
        "suggested_actions",
        "estimated_resolution_time",
      ],
      additionalProperties: false,
    },
    expected: { outcome: "refused", reason: "free_text" },
    examples: [
      {
        json: {
          query_summary: "Late order.",
          category: "complaint",
          sentiment: "negative",
          urgency: "4",
          suggested_actions: [{ action: "Refund", priority: "high" }],
          estimated_resolution_time: "1 day",
        },
      },
    ],
  },
  {
    id: "promptfoo/structured-output-comparison",
    family: "strict",
    strict: true,
    source: {
      name: "promptfoo",
      url: "https://github.com/promptfoo/promptfoo/blob/aa42098f8a669edf8075ca7746f027ad171b7c4a/examples/openai-structured-output/schemas/comparison-response-format.json",
      commit: "aa42098f8a669edf8075ca7746f027ad171b7c4a",
      path: "examples/openai-structured-output/schemas/comparison-response-format.json#/json_schema/schema",
      licence: "MIT",
    },
    schema: {
      type: "object",
      properties: {
        item1: {
          type: "string",
          description: "First item being compared",
        },
        item2: {
          type: "string",
          description: "Second item being compared",
        },
        winner: {
          type: "string",
          enum: ["item1", "item2", "tie"],
          description: "Which item is better or if they're equal",
        },
        reasoning: {
          type: "string",
          description: "Explanation of the comparison and decision",
        },
      },
      required: ["item1", "item2", "winner", "reasoning"],
      additionalProperties: false,
    },
    expected: { outcome: "refused", reason: "free_text" },
    examples: [{ json: { item1: "A", item2: "B", winner: "tie", reasoning: "Equal." } }],
  },
  {
    id: "promptfoo/structured-output-math",
    family: "strict",
    strict: true,
    source: {
      name: "promptfoo",
      url: "https://github.com/promptfoo/promptfoo/blob/aa42098f8a669edf8075ca7746f027ad171b7c4a/examples/openai-structured-output/schemas/math-response-format.json",
      commit: "aa42098f8a669edf8075ca7746f027ad171b7c4a",
      path: "examples/openai-structured-output/schemas/math-response-format.json#/json_schema/schema",
      licence: "MIT",
    },
    schema: {
      type: "object",
      properties: {
        answer: {
          type: "number",
          description: "The numerical answer to the problem",
        },
        explanation: {
          type: "string",
          description: "Step-by-step explanation of the solution",
        },
      },
      required: ["answer", "explanation"],
      additionalProperties: false,
    },
    expected: { outcome: "refused", reason: "number_meaning_unknown" },
    examples: [{ json: { answer: 42, explanation: "6 times 7." } }],
  },
];
