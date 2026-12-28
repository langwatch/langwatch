import {
  EMPTY_AUDIENCE,
  PLATFORM_DEFAULT_DATA_PRIVACY,
  PRIVACY_DROPPED_ATTRIBUTES_MARKER_ATTR,
  PRIVACY_DROPPED_MARKER_ATTR,
  type ContentCategory,
  type Disposition,
  type ResolvedDataPrivacy,
} from "@langwatch/data-privacy-contract";
import type { OtlpSpan } from "@langwatch/otlp/trace-request";
import { describe, expect, it, vi } from "vitest";

import type { DataPrivacyResolutionService } from "../data-privacy-resolution.service.ts";
import { OtlpSpanContentDropService } from "../otlp-span-content-drop.service.ts";

/** A resolver built from one function, so a test states only what it answers. */
function resolverOf(
  resolve: (input: { projectId: string }) => Promise<ResolvedDataPrivacy> | ResolvedDataPrivacy,
): Pick<DataPrivacyResolutionService, "getResolvedForProject"> {
  return new (class implements Pick<DataPrivacyResolutionService, "getResolvedForProject"> {
    async getResolvedForProject(input: { projectId: string }): Promise<ResolvedDataPrivacy> {
      return resolve(input);
    }
  })();
}

/**
 * Spec: modules/data-privacy/specs/span-content-drop.feature
 */

function policy(
  categories: Partial<Record<ContentCategory, Disposition>> = {},
  rules: { pattern: string; disposition: "drop" | "restrict" }[] = [],
): ResolvedDataPrivacy {
  const customAttributes: ResolvedDataPrivacy["customAttributes"] = rules.map((rule) => ({
    ...rule,
    audience: EMPTY_AUDIENCE,
  }));
  const resolved: ResolvedDataPrivacy = {
    ...PLATFORM_DEFAULT_DATA_PRIVACY,
    categories: { ...PLATFORM_DEFAULT_DATA_PRIVACY.categories },
    customAttributes,
  };
  for (const [category, disposition] of Object.entries(categories)) {
    resolved.categories[category as ContentCategory] = {
      ...resolved.categories[category as ContentCategory],
      disposition,
    };
  }
  return resolved;
}

function span(
  attributes: OtlpSpan["attributes"],
  events: { attributes: OtlpSpan["attributes"] }[] = [],
): OtlpSpan {
  return {
    traceId: "trace-1",
    spanId: "span-1",
    name: "llm-call",
    kind: 1,
    startTimeUnixNano: { low: 0, high: 0 },
    endTimeUnixNano: { low: 1_000_000, high: 0 },
    attributes,
    events: events.map((event) => ({
      name: "event",
      timeUnixNano: { low: 0, high: 0 },
      attributes: event.attributes,
      droppedAttributesCount: 0,
    })),
    links: [],
    status: {},
    droppedAttributesCount: 0,
    droppedEventsCount: 0,
    droppedLinksCount: 0,
  };
}

const keys = (target: OtlpSpan): string[] => target.attributes.map((attr) => attr.key);

/**
 * The strip is pure: it resolves no policy and touches no database. This
 * service is built over a resolver that THROWS, so a strip that reached for one
 * would fail the test rather than quietly acquiring an I/O dependency.
 */
const pureDrop = (): OtlpSpanContentDropService =>
  OtlpSpanContentDropService.create({
    dataPrivacy: resolverOf(() => {
      throw new Error("the strip must not resolve a policy");
    }),
    nativePolicyEnforced: true,
  });
const marker = (target: OtlpSpan, key: string): string | null | undefined =>
  target.attributes.find((attr) => attr.key === key)?.value.stringValue;

describe("OtlpSpanContentDropService.stripSpanContent", () => {
  describe("given a policy dropping a content category", () => {
    describe("when a span carrying that category is stripped", () => {
      /** @scenario "A dropped category removes every key in its set" */
      it("removes the category's keys and keeps the metadata", () => {
        const target = span([
          { key: "gen_ai.prompt", value: { stringValue: "secret" } },
          { key: "input.value", value: { stringValue: "secret" } },
          { key: "gen_ai.usage.input_tokens", value: { stringValue: "12" } },
          { key: "gen_ai.completion", value: { stringValue: "kept" } },
        ]);

        const result = pureDrop().stripSpanContent({
          span: target,
          policy: policy({ input: "drop" }),
        });

        expect(keys(target)).toEqual([
          "gen_ai.usage.input_tokens",
          "gen_ai.completion",
          PRIVACY_DROPPED_MARKER_ATTR,
        ]);
        expect(result.droppedCount).toBe(2);
        expect(result.droppedCategories).toEqual(["input"]);
      });

      /** @scenario Metadata always survives a drop */
      it("keeps token, cost, model and latency metadata when every category is dropped", () => {
        const target = span([
          { key: "gen_ai.input.messages", value: { stringValue: "hello" } },
          { key: "gen_ai.output.messages", value: { stringValue: "hi there" } },
          { key: "gen_ai.system_instructions", value: { stringValue: "be nice" } },
          { key: "gen_ai.tool.call.arguments", value: { stringValue: "{}" } },
          { key: "gen_ai.usage.input_tokens", value: { stringValue: "12" } },
          { key: "gen_ai.usage.output_tokens", value: { stringValue: "8" } },
          { key: "gen_ai.request.model", value: { stringValue: "gpt-5-mini" } },
        ]);

        pureDrop().stripSpanContent({
          span: target,
          policy: policy({ input: "drop", output: "drop", system: "drop", tools: "drop" }),
        });

        expect(keys(target)).not.toContain("gen_ai.input.messages");
        expect(keys(target)).not.toContain("gen_ai.output.messages");
        expect(keys(target)).not.toContain("gen_ai.system_instructions");
        expect(keys(target)).not.toContain("gen_ai.tool.call.arguments");
        expect(keys(target)).toContain("gen_ai.usage.input_tokens");
        expect(keys(target)).toContain("gen_ai.usage.output_tokens");
        expect(keys(target)).toContain("gen_ai.request.model");
      });

      /** @scenario Each content category is dropped independently */
      it("drops only the requested category, leaving the others untouched", () => {
        const target = span([
          { key: "gen_ai.input.messages", value: { stringValue: "hello" } },
          { key: "gen_ai.output.messages", value: { stringValue: "hi" } },
          { key: "gen_ai.tool.call.arguments", value: { stringValue: "{}" } },
          { key: "gen_ai.tool.call.result", value: { stringValue: "ok" } },
        ]);

        pureDrop().stripSpanContent({
          span: target,
          policy: policy({ tools: "drop" }),
        });

        expect(keys(target)).toContain("gen_ai.input.messages");
        expect(keys(target)).toContain("gen_ai.output.messages");
        expect(keys(target)).not.toContain("gen_ai.tool.call.arguments");
        expect(keys(target)).not.toContain("gen_ai.tool.call.result");
      });

      it("removes the raw request body carried under gen_ai.prompt but keeps the completion", () => {
        const target = span([
          { key: "gen_ai.prompt", value: { stringValue: "FULL RAW REQUEST BODY" } },
          { key: "gen_ai.completion", value: { stringValue: "the answer" } },
        ]);

        pureDrop().stripSpanContent({
          span: target,
          policy: policy({ input: "drop" }),
        });

        expect(keys(target)).not.toContain("gen_ai.prompt");
        expect(keys(target)).toContain("gen_ai.completion");
      });

      /** @scenario "The drop marker names the dropped categories in catalog order" */
      it("stamps the marker with the categories comma-joined", () => {
        const target = span([{ key: "gen_ai.prompt", value: { stringValue: "secret" } }]);

        pureDrop().stripSpanContent({
          span: target,
          policy: policy({ tools: "drop", input: "drop" }),
        });

        expect(marker(target, PRIVACY_DROPPED_MARKER_ATTR)).toBe("input,tools");
      });

      /** @scenario "Claude Code's own span attributes follow the categories they hold" */
      it.each<[ContentCategory, string[]]>([
        ["input", ["output"]],
        ["output", ["full_command"]],
        ["system", ["full_command", "content", "output"]],
        ["tools", []],
      ])("removes the tool run's text that %s covers", (category, kept) => {
        const target = {
          ...span(
            [
              { key: "full_command", value: { stringValue: "made-up command" } },
              { key: "tool_name", value: { stringValue: "Bash" } },
            ],
            [
              {
                attributes: [
                  { key: "content", value: { stringValue: "made-up file" } },
                  { key: "output", value: { stringValue: "made-up result" } },
                ],
              },
            ],
          ),
          name: "claude_code.tool",
        };
        target.events[0]!.name = "tool.output";

        pureDrop().stripSpanContent({ span: target, policy: policy({ [category]: "drop" }) });

        const left = [...keys(target), ...target.events[0]!.attributes.map(({ key }) => key)];
        expect(left.filter((key) => key !== PRIVACY_DROPPED_MARKER_ATTR)).toEqual(
          ["full_command", "tool_name", "content", "output"].filter(
            (key) => key === "tool_name" || kept.includes(key),
          ),
        );
      });

      /** @scenario "Claude Code's own span attributes follow the categories they hold" */
      it("keeps the same attribute names on any other service's span", () => {
        const target = span([
          { key: "user_prompt", value: { stringValue: "a setting's name" } },
          { key: "error", value: { stringValue: "timeout" } },
        ]);

        pureDrop().stripSpanContent({
          span: target,
          policy: policy({ input: "drop", output: "drop", system: "drop", tools: "drop" }),
        });

        expect(keys(target)).toEqual(["user_prompt", "error", PRIVACY_DROPPED_MARKER_ATTR]);
      });

      /** @scenario "A conversation spread over numbered attributes is dropped" */
      it("removes a dropped key's numbered parts and keeps the other category's", () => {
        const target = span([
          { key: "gen_ai.prompt.0.content", value: { stringValue: "secret" } },
          { key: "llm.input_messages.0.message.content", value: { stringValue: "secret" } },
          { key: "gen_ai.completion.0.content", value: { stringValue: "kept" } },
          { key: "gen_ai.prompt_tokens", value: { stringValue: "12" } },
        ]);

        pureDrop().stripSpanContent({ span: target, policy: policy({ input: "drop" }) });

        expect(keys(target)).toEqual([
          "gen_ai.completion.0.content",
          "gen_ai.prompt_tokens",
          PRIVACY_DROPPED_MARKER_ATTR,
        ]);
      });

      /** @scenario "Numbered turns are dropped by their role" */
      it("removes a system turn and tool calls spelled out in numbered attributes", () => {
        const target = span([
          { key: "llm.input_messages.0.message.role", value: { stringValue: "system" } },
          { key: "llm.input_messages.0.message.content", value: { stringValue: "secret" } },
          { key: "llm.input_messages.1.message.content", value: { stringValue: "kept" } },
          { key: "gen_ai.completion.0.tool_calls.0.name", value: { stringValue: "secret" } },
        ]);

        pureDrop().stripSpanContent({
          span: target,
          policy: policy({ system: "drop", tools: "drop" }),
        });

        expect(keys(target)).toEqual([
          "llm.input_messages.1.message.content",
          PRIVACY_DROPPED_MARKER_ATTR,
        ]);
      });

      /** @scenario "A span event's attributes are dropped too" */
      it("strips the same keys from every event and link", () => {
        const target = span(
          [{ key: "gen_ai.usage.input_tokens", value: { stringValue: "12" } }],
          [{ attributes: [{ key: "gen_ai.prompt", value: { stringValue: "secret" } }] }],
        );
        target.links = [
          {
            traceId: "trace-2",
            spanId: "span-2",
            attributes: [
              { key: "gen_ai.prompt", value: { stringValue: "secret" } },
              { key: "user_prompt", value: { stringValue: "secret" } },
            ],
            droppedAttributesCount: 0,
          },
        ];

        target.name = "claude_code.interaction";

        const result = pureDrop().stripSpanContent({
          span: target,
          policy: policy({ input: "drop" }),
        });

        expect(target.events[0]!.attributes).toEqual([]);
        expect(target.links[0]!.attributes).toEqual([]);
        expect(result.droppedCount).toBe(3);
      });
    });
  });

  describe("given a policy dropping a role-based category", () => {
    describe("when the conversation still carries that role", () => {
      /**
       * @scenario "A dropped system category strips system turns from the conversation"
       * @scenario Dropping system instructions strips the system turn from the conversation
       *
       * Canonicalisation runs AFTER the drop and re-derives
       * `gen_ai.system_instructions` from the conversation, so removing only
       * the attribute would put the system prompt straight back.
       */
      it("removes the system messages from the chat array", () => {
        const target = span([
          {
            key: "langwatch.input",
            value: {
              stringValue: JSON.stringify([
                { role: "system", content: "you are a bank" },
                { role: "user", content: "hi" },
              ]),
            },
          },
        ]);

        const result = pureDrop().stripSpanContent({
          span: target,
          policy: policy({ system: "drop" }),
        });

        expect(marker(target, "langwatch.input")).toBe(
          JSON.stringify([{ role: "user", content: "hi" }]),
        );
        expect(result.droppedCount).toBe(1);
      });

      /**
       * @scenario "A dropped tools category strips tool turns and assistant tool_calls"
       * @scenario Dropping tool calls strips tool messages and assistant tool_calls
       */
      it("removes tool and function turns and the tool_calls key", () => {
        const target = span([
          {
            key: "langwatch.output",
            value: {
              stringValue: JSON.stringify({
                type: "chat_messages",
                value: [
                  { role: "assistant", content: "ok", tool_calls: [{ id: "1" }] },
                  { role: "tool", content: "result" },
                  { role: "function", content: "result" },
                  { role: "user", content: "hi" },
                ],
              }),
            },
          },
        ]);

        pureDrop().stripSpanContent({
          span: target,
          policy: policy({ tools: "drop" }),
        });

        expect(marker(target, "langwatch.output")).toBe(
          JSON.stringify({
            type: "chat_messages",
            value: [
              { role: "assistant", content: "ok" },
              { role: "user", content: "hi" },
            ],
          }),
        );
      });

      /** @scenario "A value that is not a conversation is left untouched" */
      it("leaves an unparseable chat-array value alone", () => {
        const target = span([{ key: "langwatch.input", value: { stringValue: "not json" } }]);

        pureDrop().stripSpanContent({
          span: target,
          policy: policy({ system: "drop" }),
        });

        expect(marker(target, "langwatch.input")).toBe("not json");
      });

      /** @scenario "Dropped system and tools categories remove matching messages from list and object attributes" */
      it("removes system, tool and function messages and tool_calls from OTLP list and object attributes while preserving scalar types", () => {
        const metadataEntry = {
          kvlistValue: {
            values: [
              { key: "role", value: { stringValue: "system" } },
              { key: "count", value: { intValue: 3 } },
              { key: "cached", value: { boolValue: true } },
            ],
          },
        };
        const nestedPayload = {
          key: "metadata",
          value: {
            kvlistValue: {
              values: [
                { key: "role", value: { stringValue: "system" } },
                { key: "content", value: { stringValue: "quoted" } },
                {
                  key: "tool_calls",
                  value: { arrayValue: { values: [{ stringValue: "keep" }] } },
                },
              ],
            },
          },
        };
        const wrapperToolCalls = {
          key: "tool_calls",
          value: { arrayValue: { values: [{ stringValue: "wrapper-keep" }] } },
        };
        const unrelatedJson = JSON.stringify({ role: "system", count: 3 });
        const unparseable = "not json {";

        const target = span(
          [
            {
              key: "gen_ai.input.messages",
              value: {
                arrayValue: {
                  values: [
                    {
                      kvlistValue: {
                        values: [
                          { key: "role", value: { stringValue: "system" } },
                          { key: "content", value: { stringValue: "secret instructions" } },
                        ],
                      },
                    },
                    metadataEntry,
                    {
                      kvlistValue: {
                        values: [
                          { key: "role", value: { stringValue: "assistant" } },
                          { key: "content", value: { stringValue: "working" } },
                          {
                            key: "tool_calls",
                            value: { arrayValue: { values: [{ stringValue: "call-1" }] } },
                          },
                          nestedPayload,
                          { key: "index", value: { intValue: 1 } },
                          { key: "confidence", value: { doubleValue: 0.9 } },
                          { key: "final", value: { boolValue: true } },
                        ],
                      },
                    },
                    {
                      kvlistValue: {
                        values: [
                          { key: "role", value: { stringValue: "tool" } },
                          { key: "content", value: { stringValue: "tool output" } },
                        ],
                      },
                    },
                    {
                      kvlistValue: {
                        values: [
                          { key: "role", value: { stringValue: "function" } },
                          { key: "content", value: { stringValue: "fn output" } },
                        ],
                      },
                    },
                    {
                      stringValue: JSON.stringify({ role: "tool", content: "serialized tool" }),
                    },
                    {
                      stringValue: JSON.stringify([
                        { role: "system", content: "encoded system" },
                        { role: "user", content: "encoded user" },
                      ]),
                    },
                    {
                      stringValue: JSON.stringify({
                        type: "chat_messages",
                        value: [
                          { role: "tool", content: "wrapped tool" },
                          { role: "assistant", content: "wrapped assistant" },
                        ],
                      }),
                    },
                    { stringValue: unrelatedJson },
                    { stringValue: unparseable },
                    {
                      kvlistValue: {
                        values: [
                          { key: "role", value: { stringValue: "user" } },
                          { key: "content", value: { stringValue: "hi" } },
                        ],
                      },
                    },
                  ],
                },
              },
            },
          ],
          [
            {
              attributes: [
                {
                  key: "langwatch.output",
                  value: {
                    kvlistValue: {
                      values: [
                        { key: "type", value: { stringValue: "chat_messages" } },
                        { key: "count", value: { intValue: 3 } },
                        wrapperToolCalls,
                        {
                          key: "value",
                          value: {
                            arrayValue: {
                              values: [
                                {
                                  kvlistValue: {
                                    values: [
                                      { key: "role", value: { stringValue: "tool" } },
                                      { key: "content", value: { stringValue: "evt tool" } },
                                    ],
                                  },
                                },
                                {
                                  kvlistValue: {
                                    values: [
                                      { key: "role", value: { stringValue: "assistant" } },
                                      { key: "content", value: { stringValue: "answer" } },
                                      { key: "tokens", value: { intValue: 7 } },
                                    ],
                                  },
                                },
                              ],
                            },
                          },
                        },
                      ],
                    },
                  },
                },
              ],
            },
          ],
        );

        const result = pureDrop().stripSpanContent({
          span: target,
          policy: policy({ system: "drop", tools: "drop" }),
        });

        const kept = target.attributes.find((attr) => attr.key === "gen_ai.input.messages")!.value
          .arrayValue!.values;
        expect(kept).toEqual([
          metadataEntry,
          {
            kvlistValue: {
              values: [
                { key: "role", value: { stringValue: "assistant" } },
                { key: "content", value: { stringValue: "working" } },
                nestedPayload,
                { key: "index", value: { intValue: 1 } },
                { key: "confidence", value: { doubleValue: 0.9 } },
                { key: "final", value: { boolValue: true } },
              ],
            },
          },
          { stringValue: JSON.stringify([{ role: "user", content: "encoded user" }]) },
          {
            stringValue: JSON.stringify({
              type: "chat_messages",
              value: [{ role: "assistant", content: "wrapped assistant" }],
            }),
          },
          { stringValue: unrelatedJson },
          { stringValue: unparseable },
          {
            kvlistValue: {
              values: [
                { key: "role", value: { stringValue: "user" } },
                { key: "content", value: { stringValue: "hi" } },
              ],
            },
          },
        ]);
        const eventWrapper = target.events[0]!.attributes[0]!.value.kvlistValue!.values;
        expect(eventWrapper[1]).toEqual({ key: "count", value: { intValue: 3 } });
        expect(eventWrapper[2]).toEqual(wrapperToolCalls);
        expect(eventWrapper[3]!.value.arrayValue!.values).toEqual([
          {
            kvlistValue: {
              values: [
                { key: "role", value: { stringValue: "assistant" } },
                { key: "content", value: { stringValue: "answer" } },
                { key: "tokens", value: { intValue: 7 } },
              ],
            },
          },
        ]);
        expect(result.droppedCount).toBe(8);
      });

      /** @scenario "Dropped system category alone removes system messages from list and object attributes while keeping tools" */
      it("removes only system messages when only system is dropped", () => {
        const toolCallsEntry = {
          key: "tool_calls",
          value: { arrayValue: { values: [{ stringValue: "call-1" }] } },
        };
        const toolMsg = {
          kvlistValue: {
            values: [
              { key: "role", value: { stringValue: "tool" } },
              { key: "content", value: { stringValue: "tool output" } },
            ],
          },
        };
        const fnMsg = {
          kvlistValue: {
            values: [
              { key: "role", value: { stringValue: "function" } },
              { key: "content", value: { stringValue: "fn output" } },
            ],
          },
        };
        const assistantMsg = {
          kvlistValue: {
            values: [
              { key: "role", value: { stringValue: "assistant" } },
              { key: "content", value: { stringValue: "working" } },
              toolCallsEntry,
            ],
          },
        };
        const target = span(
          [
            {
              key: "gen_ai.input.messages",
              value: {
                arrayValue: {
                  values: [
                    {
                      kvlistValue: {
                        values: [
                          { key: "role", value: { stringValue: "system" } },
                          { key: "content", value: { stringValue: "sys" } },
                        ],
                      },
                    },
                    assistantMsg,
                    toolMsg,
                    fnMsg,
                  ],
                },
              },
            },
          ],
          [
            {
              attributes: [
                {
                  key: "langwatch.output",
                  value: {
                    kvlistValue: {
                      values: [
                        { key: "type", value: { stringValue: "chat_messages" } },
                        {
                          key: "value",
                          value: {
                            arrayValue: {
                              values: [
                                {
                                  kvlistValue: {
                                    values: [
                                      { key: "role", value: { stringValue: "system" } },
                                      { key: "content", value: { stringValue: "evt sys" } },
                                    ],
                                  },
                                },
                                toolMsg,
                              ],
                            },
                          },
                        },
                      ],
                    },
                  },
                },
              ],
            },
          ],
        );

        const result = pureDrop().stripSpanContent({
          span: target,
          policy: policy({ system: "drop" }),
        });

        expect(
          target.attributes.find((attr) => attr.key === "gen_ai.input.messages")!.value.arrayValue!
            .values,
        ).toEqual([assistantMsg, toolMsg, fnMsg]);
        expect(
          target.events[0]!.attributes[0]!.value.kvlistValue!.values[1]!.value.arrayValue!.values,
        ).toEqual([toolMsg]);
        expect(result.droppedCount).toBe(2);
      });

      /** @scenario "Dropped tools category alone removes tool messages and tool_calls from list and object attributes while keeping system" */
      it("removes tool and function messages and tool_calls while keeping system messages when only tools is dropped", () => {
        const systemMsg = {
          kvlistValue: {
            values: [
              { key: "role", value: { stringValue: "system" } },
              { key: "content", value: { stringValue: "sys" } },
            ],
          },
        };
        const target = span(
          [
            {
              key: "gen_ai.input.messages",
              value: {
                arrayValue: {
                  values: [
                    systemMsg,
                    {
                      kvlistValue: {
                        values: [
                          { key: "role", value: { stringValue: "assistant" } },
                          { key: "content", value: { stringValue: "working" } },
                          {
                            key: "tool_calls",
                            value: { arrayValue: { values: [{ stringValue: "call-1" }] } },
                          },
                        ],
                      },
                    },
                    {
                      kvlistValue: {
                        values: [
                          { key: "role", value: { stringValue: "tool" } },
                          { key: "content", value: { stringValue: "tool output" } },
                        ],
                      },
                    },
                    {
                      kvlistValue: {
                        values: [
                          { key: "role", value: { stringValue: "function" } },
                          { key: "content", value: { stringValue: "fn output" } },
                        ],
                      },
                    },
                  ],
                },
              },
            },
          ],
          [
            {
              attributes: [
                {
                  key: "langwatch.output",
                  value: {
                    kvlistValue: {
                      values: [
                        { key: "type", value: { stringValue: "chat_messages" } },
                        {
                          key: "value",
                          value: {
                            arrayValue: {
                              values: [
                                systemMsg,
                                {
                                  kvlistValue: {
                                    values: [
                                      { key: "role", value: { stringValue: "tool" } },
                                      { key: "content", value: { stringValue: "evt tool" } },
                                    ],
                                  },
                                },
                              ],
                            },
                          },
                        },
                      ],
                    },
                  },
                },
              ],
            },
          ],
        );

        const result = pureDrop().stripSpanContent({
          span: target,
          policy: policy({ tools: "drop" }),
        });

        expect(
          target.attributes.find((attr) => attr.key === "gen_ai.input.messages")!.value.arrayValue!
            .values,
        ).toEqual([
          systemMsg,
          {
            kvlistValue: {
              values: [
                { key: "role", value: { stringValue: "assistant" } },
                { key: "content", value: { stringValue: "working" } },
              ],
            },
          },
        ]);
        expect(
          target.events[0]!.attributes[0]!.value.kvlistValue!.values[1]!.value.arrayValue!.values,
        ).toEqual([systemMsg]);
        expect(result.droppedCount).toBe(4);
      });
    });
  });

  describe("given a policy with custom attribute rules", () => {
    describe("when a matching attribute is stripped", () => {
      /**
       * @scenario "Custom attribute rules drop by wildcard and name the keys"
       * @scenario A wildcard attribute rule drops every matching key
       */
      it("removes matching keys and lists their names in the second marker", () => {
        const target = span([
          { key: "my.secret.token", value: { stringValue: "shhh" } },
          { key: "my.secret.id", value: { stringValue: "shhh" } },
          { key: "my.public", value: { stringValue: "fine" } },
        ]);

        const result = pureDrop().stripSpanContent({
          span: target,
          policy: policy({}, [{ pattern: "my.secret.*", disposition: "drop" }]),
        });

        expect(keys(target)).toEqual(["my.public", PRIVACY_DROPPED_ATTRIBUTES_MARKER_ATTR]);
        expect(marker(target, PRIVACY_DROPPED_ATTRIBUTES_MARKER_ATTR)).toBe(
          "my.secret.token,my.secret.id",
        );
        expect(result.droppedAttributeKeys).toEqual(["my.secret.token", "my.secret.id"]);
      });

      /** @scenario Extra blacklisted attribute keys are dropped */
      it("removes an exact custom key without touching captured categories", () => {
        const target = span([
          { key: "http.request.body", value: { stringValue: "secret payload" } },
          { key: "gen_ai.input.messages", value: { stringValue: "hello" } },
        ]);

        pureDrop().stripSpanContent({
          span: target,
          policy: policy({}, [{ pattern: "http.request.body", disposition: "drop" }]),
        });

        expect(keys(target)).not.toContain("http.request.body");
        expect(keys(target)).toContain("gen_ai.input.messages");
      });

      /**
       * @scenario "The dropped-keys marker is capped"
       *
       * The marker lists key NAMES, never values, and a runaway attribute
       * namespace would otherwise put thousands of them on every span.
       */
      it("lists at most twenty keys", () => {
        const target = span(
          Array.from({ length: 25 }, (_unused, index) => ({
            key: `drop.me.${index}`,
            value: { stringValue: "x" },
          })),
        );

        pureDrop().stripSpanContent({
          span: target,
          policy: policy({}, [{ pattern: "drop.me.*", disposition: "drop" }]),
        });

        expect(marker(target, PRIVACY_DROPPED_ATTRIBUTES_MARKER_ATTR)?.split(",")).toHaveLength(20);
      });

      /** @scenario "A restrict rule is not a drop rule" */
      it("keeps an attribute whose rule only restricts it", () => {
        const target = span([{ key: "my.secret.token", value: { stringValue: "shhh" } }]);

        const result = pureDrop().stripSpanContent({
          span: target,
          policy: policy({}, [{ pattern: "my.secret.*", disposition: "restrict" }]),
        });

        expect(keys(target)).toEqual(["my.secret.token"]);
        expect(result.droppedCount).toBe(0);
      });
    });
  });

  describe("given a policy that drops nothing", () => {
    describe("when a span is stripped", () => {
      /** @scenario "A policy with no drop leaves the span exactly as it arrived" */
      it("stamps no marker and removes nothing", () => {
        const target = span([{ key: "gen_ai.prompt", value: { stringValue: "kept" } }]);

        const result = pureDrop().stripSpanContent({
          span: target,
          policy: policy({}),
        });

        expect(keys(target)).toEqual(["gen_ai.prompt"]);
        expect(result).toEqual({
          droppedCount: 0,
          droppedCategories: [],
          droppedAttributeKeys: [],
        });
      });
    });
  });
});

describe("OtlpSpanContentDropService.dropSpanContent", () => {
  function service(options: {
    policy?: ResolvedDataPrivacy;
    throws?: Error;
    nativePolicyEnforced?: boolean;
  }): {
    drop: OtlpSpanContentDropService;
    getResolvedForProject: ReturnType<typeof vi.fn>;
  } {
    const getResolvedForProject = vi.fn(async (input: { projectId: string }) => {
      void input;
      if (options.throws) throw options.throws;
      return options.policy ?? policy({ input: "drop" });
    });
    return {
      drop: OtlpSpanContentDropService.create({
        dataPrivacy: resolverOf(getResolvedForProject),
        nativePolicyEnforced: options.nativePolicyEnforced ?? true,
      }),
      getResolvedForProject,
    };
  }

  describe("given enforcement is on", () => {
    describe("when a span is dropped for a project", () => {
      /** @scenario "The policy is resolved for the ingesting project" */
      it("resolves the project's own policy and applies it", async () => {
        const { drop, getResolvedForProject } = service({});
        const target = span([{ key: "gen_ai.prompt", value: { stringValue: "secret" } }]);

        const result = await drop.dropSpanContent({ span: target, projectId: "project-3" });

        expect(getResolvedForProject).toHaveBeenCalledWith({ projectId: "project-3" });
        expect(keys(target)).toEqual([PRIVACY_DROPPED_MARKER_ATTR]);
        expect(result.droppedCount).toBe(1);
      });
    });

    describe("when the policy cannot be resolved", () => {
      /**
       * @scenario "A policy that cannot be resolved fails open"
       *
       * Fail-open is the deliberate direction: the alternative is dropping a
       * customer's content on a guess, and the read path's visibility rules
       * still apply to whatever is stored.
       */
      it("keeps the span's content and reports nothing dropped", async () => {
        const { drop } = service({ throws: new Error("postgres is down") });
        const target = span([{ key: "gen_ai.prompt", value: { stringValue: "secret" } }]);

        const result = await drop.dropSpanContent({ span: target, projectId: "project-3" });

        expect(keys(target)).toEqual(["gen_ai.prompt"]);
        expect(result).toEqual({
          droppedCount: 0,
          droppedCategories: [],
          droppedAttributeKeys: [],
        });
      });
    });
  });

  describe("given enforcement is off", () => {
    describe("when a span is dropped for a project", () => {
      /**
       * @scenario "With enforcement off nothing is dropped and no policy is read"
       *
       * This is the operator's kill switch. A process that resolved the policy
       * anyway would remove content on a deployment that has not turned native
       * enforcement on.
       */
      it("never resolves a policy and leaves the span whole", async () => {
        const { drop, getResolvedForProject } = service({ nativePolicyEnforced: false });
        const target = span([{ key: "gen_ai.prompt", value: { stringValue: "secret" } }]);

        const result = await drop.dropSpanContent({ span: target, projectId: "project-3" });

        expect(getResolvedForProject).not.toHaveBeenCalled();
        expect(keys(target)).toEqual(["gen_ai.prompt"]);
        expect(result.droppedCount).toBe(0);
      });
    });
  });
});
