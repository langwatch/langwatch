/**
 * Conversations in unusual shapes, which the drop still has to read.
 * Spec: modules/data-privacy/specs/record-content-drop.feature
 */
import { PRIVACY_DROPPED_MARKER_ATTR } from "@langwatch/data-privacy-contract";
import { describe, expect, it } from "vitest";

import {
  afterDrop,
  ANSWER,
  attributesOf,
  claude,
  CLAUDE_SCOPE,
  COMMAND,
  dropping,
  type LogRecord,
  otlp,
  PROMPT,
  SYSTEM,
} from "./data-privacy-record-ops.fixture.ts";

describe("given a conversation in an unusual shape", () => {
  /** @scenario "Dropped content is found inside lists and objects" */
  it("applies a nested rule as well as the roles, and keeps whole numbers", async () => {
    const turns = [
      { role: "system", content: SYSTEM },
      { role: "user", content: PROMPT, attempts: 30 },
    ];
    const conversation = { "gen_ai.input.messages": turns };
    const long = { low: 30, high: 0, unsigned: false };
    const attributes = JSON.parse(
      JSON.stringify(attributesOf(conversation)).replace(
        '"intValue":30',
        `"intValue":${JSON.stringify(long)}`,
      ),
    ) as LogRecord["attributes"];
    const [kept] = await afterDrop({
      config: dropping(["system"]),
      scopeName: "made-up.scope",
      records: [{ attributes }],
    });
    const [cut] = await afterDrop({
      config: dropping(["system"], ["gen_ai.input.messages.*.content"]),
      scopeName: "made-up.scope",
      records: [{ attributes: attributesOf(conversation) }],
    });

    expect(kept?.attributes[0]?.value).toEqual({
      arrayValue: {
        values: [
          {
            kvlistValue: {
              values: attributesOf({ role: "user", content: PROMPT }).concat({
                key: "attempts",
                value: { intValue: long },
              }),
            },
          },
        ],
      },
    });
    expect(JSON.stringify(cut)).not.toContain(PROMPT);
    expect(JSON.stringify(cut)).not.toContain(SYSTEM);
  });

  /** @scenario "A role is read before a rule removes it" */
  it("drops the system turn of a conversation whose roles a custom rule removes", async () => {
    const turns = [
      { role: "system", content: SYSTEM },
      { role: "user", content: ANSWER },
    ];
    const [record] = await afterDrop({
      config: dropping(["system"], ["gen_ai.input.messages.*.role"]),
      scopeName: "made-up.scope",
      records: [{ attributes: attributesOf({ "gen_ai.input.messages": turns }) }],
    });

    expect(record?.attributes[0]?.value).toEqual(otlp([{ content: ANSWER }]));
  });

  /** @scenario "A custom rule finds a turn at the number it was sent with" */
  it("does not apply a rule for the first turn to the one that is left", async () => {
    const turns = [
      { role: "system", content: SYSTEM },
      { role: "user", content: ANSWER },
    ];
    const [record] = await afterDrop({
      config: dropping(["system"], ["gen_ai.input.messages.0.content"]),
      scopeName: "made-up.scope",
      records: [{ attributes: attributesOf({ "gen_ai.input.messages": turns }) }],
    });

    expect(record?.attributes[0]?.value).toEqual(otlp([turns[1]]));
  });

  /** @scenario "Numbered turns are dropped by their role" */
  it("removes a system turn whose role and content are nested differently", async () => {
    const [record] = await afterDrop({
      config: dropping(["system"]),
      scopeName: "made-up.scope",
      records: [
        {
          attributes: attributesOf({
            "gen_ai.prompt.0.role": "system",
            gen_ai: { "prompt.0.content": SYSTEM, "prompt.1.role": "system" },
            "gen_ai.prompt.1.content": SYSTEM,
          }),
        },
      ],
    });

    expect(JSON.stringify(record)).not.toContain(SYSTEM);
  });

  /** @scenario "A role is read before a rule removes it" */
  it("drops the system turn of a wrapped conversation whose roles a rule removes", async () => {
    const value = [
      { role: "system", content: SYSTEM },
      { role: "user", content: ANSWER },
    ];
    const [record] = await afterDrop({
      config: dropping(["system"], ["gen_ai.input.messages.*.role"]),
      scopeName: "made-up.scope",
      records: [{ attributes: attributesOf({ "gen_ai.input.messages": { value } }) }],
    });

    expect(record?.attributes[0]?.value).toEqual(otlp({ value: [{ content: ANSWER }] }));
  });

  /** @scenario "Numbered turns are dropped by their role" */
  it("removes a system turn numbered inside an object", async () => {
    const [record] = await afterDrop({
      config: dropping(["system"]),
      scopeName: "made-up.scope",
      records: [
        {
          attributes: attributesOf({
            gen_ai: {
              "prompt.0.role": "system",
              "prompt.0.content": SYSTEM,
              prompt: { "1": { role: "system", content: SYSTEM } },
              "prompt.2.role": "user",
            },
          }),
        },
      ],
    });

    expect(record?.attributes[0]?.value).toEqual(
      otlp({ prompt: { "1": {} }, "prompt.2.role": "user" }),
    );
  });

  /** @scenario "Numbered turns are dropped by their role" */
  it("removes a system turn and tool calls spread over numbered attributes", async () => {
    const [record] = await afterDrop({
      config: dropping(["system", "tools"]),
      scopeName: "made-up.scope",
      records: [
        {
          attributes: attributesOf({
            "gen_ai.prompt.0.role": "system",
            "gen_ai.prompt.0.content": SYSTEM,
            "gen_ai.prompt.1.role": "user",
            "gen_ai.prompt.1.content": PROMPT,
            "gen_ai.completion.0.tool_calls.0.arguments": COMMAND,
            "llm.input_messages.0.message.function_call_name": "made_up_tool",
            "llm.input_messages.0.message.function_call_arguments_json": COMMAND,
          }),
        },
      ],
    });

    expect(record?.attributes.map(({ key }) => key)).toEqual([
      "gen_ai.prompt.1.role",
      "gen_ai.prompt.1.content",
      PRIVACY_DROPPED_MARKER_ATTR,
    ]);
  });

  /** @scenario "Numbered turns are dropped by their role" */
  it("reads past a very long key that holds a line break", async () => {
    const key = `${"a.".repeat(100_000)}\n`;
    const [record] = await afterDrop({
      config: dropping(["system"]),
      scopeName: "made-up.scope",
      records: [{ attributes: attributesOf({ [key]: "x", "gen_ai.prompt.0.role": "system" }) }],
    });

    expect(record?.attributes.map((attribute) => attribute.key)).toEqual([
      key,
      PRIVACY_DROPPED_MARKER_ATTR,
    ]);
  });

  /** @scenario "Tool calls are dropped from a message sent as JSON text" */
  it.each([
    ["gen_ai.assistant.message", { content: ANSWER, tool_calls: [{ arguments: COMMAND }] }],
    ["gen_ai.choice", { message: { content: ANSWER, tool_calls: [{ arguments: COMMAND }] } }],
  ])("removes them from the text body of %s", async (eventName, message) => {
    const text = JSON.stringify(message);
    const records = await afterDrop({
      config: dropping(["tools"]),
      scopeName: "made-up.scope",
      records: [
        { eventName, body: otlp(text), attributes: [] },
        { eventName, body: otlp(text.slice(0, -4)), attributes: [] },
        { eventName, body: otlp(ANSWER), attributes: [] },
      ],
    });

    expect(JSON.stringify(records)).not.toContain(COMMAND);
    expect(JSON.stringify(records[0])).toContain(ANSWER);
    expect(records[1]?.body).toBeUndefined();
    expect(records[2]?.body).toEqual(otlp(ANSWER));
  });

  /** @scenario "A malformed entry does not refuse the other records" */
  it("reads past an entry whose key is not a text", async () => {
    const sent = `[{ "key": "gen_ai.input.messages", "value": { "kvlistValue": { "values": [
      { "key": { "toString": 0 }, "value": { "stringValue": "${PROMPT}" } }
    ] } } }]`;
    const records = await afterDrop({
      config: dropping(["system"]),
      scopeName: CLAUDE_SCOPE,
      records: [
        { attributes: JSON.parse(sent) as LogRecord["attributes"] },
        claude("system_prompt", { system_prompt: SYSTEM }),
      ],
    });

    expect(JSON.stringify(records)).not.toContain(SYSTEM);
  });
});
