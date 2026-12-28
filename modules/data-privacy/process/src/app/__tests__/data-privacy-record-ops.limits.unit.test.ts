/**
 * Which records the drop leaves alone, and what a coding agent's own events lose.
 * Spec: modules/data-privacy/specs/record-content-drop.feature
 */
import {
  PRIVACY_DROPPED_ATTRIBUTES_MARKER_ATTR,
  PRIVACY_DROPPED_MARKER_ATTR,
} from "@langwatch/data-privacy-contract";
import { describe, expect, it } from "vitest";

import {
  afterDrop,
  ANSWER,
  attributesOf,
  claude,
  COMMAND,
  dropping,
  EVERY_CATEGORY,
  EVERY_TEXT,
  type LogRecord,
  otlp,
  PROMPT,
  RESULT,
  SYSTEM,
  valueOf,
} from "./data-privacy-record-ops.fixture.ts";

const config = dropping(EVERY_CATEGORY);

describe("given an application whose names resemble a coding agent's", () => {
  /** @scenario "A logger named after an AI library is not a coding agent" */
  it.each([
    ["app.services.gemini_client", "application.error"],
    ["anthropic._base_client", ""],
    ["opentelemetry.instrumentation.anthropic", "application.error"],
    ["support-copilot", "order.paid"],
    ["checkout", "checkout.api_request_body"],
    ["checkout", "slash_command"],
    ["checkout", "tool_call"],
    ["checkout", "constructor"],
    ["checkout", "__proto__"],
  ])("keeps the text a logger named %s sends as '%s'", async (scopeName, eventName) => {
    const line = (): LogRecord => ({
      eventName,
      body: otlp("Order 4711 paid"),
      attributes: attributesOf({ message: "Order 4711 paid", error: "none", body: "paid" }),
    });
    const [record] = await afterDrop({ config, scopeName, records: [line()] });

    expect(record).toEqual(line());
  });

  /** @scenario "Records are untouched where nothing is dropped" */
  it.each([
    ["captures everything", dropping([])],
    ["drops only an attribute the log does not carry", dropping([], ["app.internal.*"])],
  ])("keeps its text whole when the project %s", async (_, rule) => {
    const line = (): LogRecord => ({
      body: otlp("Order 4711 paid"),
      attributes: attributesOf({ message: "Order 4711 paid", input: "3 items", error: "none" }),
    });
    const [record] = await afterDrop({
      config: rule,
      scopeName: "app.services.gemini_client",
      records: [line()],
    });

    expect(record).toEqual(line());
  });

  /** @scenario "An application's own input and output fields are kept" */
  it("keeps plain input and output fields, and drops the namespaced ones", async () => {
    const [record] = await afterDrop({
      config,
      scopeName: "checkout",
      records: [
        {
          body: otlp({ msg: "priced", input: "3 items", output: "12 EUR" }),
          attributes: attributesOf({ input: "3 items", "gen_ai.input.messages": PROMPT }),
        },
      ],
    });

    expect(record?.body).toEqual(otlp({ msg: "priced", input: "3 items", output: "12 EUR" }));
    expect(valueOf(record, "input")).toBe("3 items");
    expect(valueOf(record, "gen_ai.input.messages")).toBeUndefined();
  });
});

describe("given an application's plain fields that look like a conversation", () => {
  /** @scenario "An application's own input and output fields are kept" */
  it("keeps a cut-off JSON input, a list with roles and numbered fields", async () => {
    const attributes = attributesOf({
      input: '[{"role":"system","sku":"47',
      messages: [{ role: "system", content: "restarted" }],
      "input.0.role": "system",
      "input.0.content": "restarted",
    });
    const [record] = await afterDrop({
      config,
      scopeName: "checkout",
      records: [{ attributes: structuredClone(attributes) }],
    });

    expect(record?.attributes).toEqual(attributes);
  });
});

describe("given a coding agent's record", () => {
  /** @scenario "A tool's output is not read as a conversation" */
  it("keeps a tool's output of one JSON object per line when only system is dropped", async () => {
    const output = '{"a":1}\n{"b":2}';
    const [record] = await afterDrop({
      config: dropping(["system"]),
      scopeName: "codex_otel.log_only",
      records: [{ attributes: attributesOf({ "event.name": "codex.tool_result", output }) }],
    });

    expect(valueOf(record, "output")).toBe(output);
  });

  /** @scenario "A name that says nothing about content does not widen the drop" */
  it("keeps Codex's prompt when only output is dropped", async () => {
    const [record] = await afterDrop({
      config: dropping(["output"]),
      scopeName: "codex_otel.log_only",
      records: [
        {
          eventName: "event otel/src/events/session_telemetry.rs:236",
          attributes: attributesOf({ "event.name": "codex.user_prompt", prompt: PROMPT }),
        },
      ],
    });

    expect(valueOf(record, "prompt")).toBe(PROMPT);
  });

  /** @scenario "A name that says nothing about content does not widen the drop" */
  it("removes an agent's error text whichever of the names is known", async () => {
    const [record] = await afterDrop({
      config: dropping(["output"]),
      scopeName: "codex_otel.log_only",
      records: [
        {
          eventName: "event otel/src/events/session_telemetry.rs:236",
          attributes: attributesOf({
            "event.name": "gen_ai.user.message",
            "error.message": RESULT,
          }),
        },
      ],
    });

    expect(JSON.stringify(record)).not.toContain(RESULT);
  });

  /** @scenario "A name that says nothing about content does not widen the drop" */
  it("removes every content field when neither name is known", async () => {
    const [record] = await afterDrop({
      config: dropping(["output"]),
      scopeName: "codex_otel.log_only",
      records: [
        {
          eventName: "event otel/src/events/session_telemetry.rs:236",
          attributes: attributesOf({ "event.name": "codex.made_up", prompt: PROMPT }),
        },
      ],
    });

    expect(valueOf(record, "prompt")).toBeUndefined();
  });

  /** @scenario "An event named twice loses what either name implies" */
  it("removes a raw answer that its own field calls a prompt", async () => {
    const [record] = await afterDrop({
      config: dropping(["output"]),
      records: [
        {
          eventName: "claude_code.user_prompt",
          attributes: attributesOf({
            "event.name": "api_response_body",
            body: JSON.stringify({ content: [{ type: "text", text: ANSWER }] }),
          }),
        },
      ],
    });

    expect(JSON.stringify(record)).not.toContain(ANSWER);
  });

  /** @scenario "Only the event's own name is kept as a body" */
  it("removes a body that merely ends with the event's name", async () => {
    const [record] = await afterDrop({
      config,
      records: [
        { ...claude("user_prompt", {}), body: otlp(`${PROMPT}.user_prompt`) },
        claude("user_prompt", {}),
      ],
    });

    expect(record?.body).toBeUndefined();
  });

  /** @scenario "Every coding agent's records lose dropped content" */
  it("removes an error that quotes the prompt, and hook definitions", async () => {
    const records = await afterDrop({
      config,
      scopeName: "codex_exec",
      records: [
        { eventName: "codex.api_request", attributes: attributesOf({ "error.message": PROMPT }) },
        claude("hook_execution_start", { hook_definitions: COMMAND, num_hooks: 1 }),
      ],
    });

    for (const text of EVERY_TEXT) expect(JSON.stringify(records)).not.toContain(text);
    expect(valueOf(records[1], "num_hooks")).toBe(1);
  });

  /** @scenario "Each category removes only its own part of a coding agent's record" */
  it("cuts a system reminder out of the person's turn", async () => {
    const reminder = `<system-reminder>${SYSTEM}</system-reminder>\n${PROMPT}`;
    const messages = [
      { role: "user", content: reminder },
      { role: "user", content: [{ type: "text", text: reminder.replace(">", ' source="hook">') }] },
      {
        role: "user",
        content: [
          { type: "tool_result", content: reminder },
          { type: "tool_result", content: [{ type: "text", text: reminder }] },
        ],
      },
    ];
    const [record] = await afterDrop({
      config: dropping(["system"]),
      records: [claude("api_request_body", { body: JSON.stringify({ messages }) })],
    });

    const body = String(valueOf(record, "body"));
    expect(body).not.toContain(SYSTEM);
    expect(body.split(PROMPT)).toHaveLength(5);
  });

  /** @scenario "A custom rule's removals are named on the record" */
  it("names the attribute a custom rule removed, never what was under it", async () => {
    const [record] = await afterDrop({
      config: dropping([], ["app.internal.*"]),
      records: [claude("commit", { "app.internal.note": RESULT, app: { internal: { a: 1 } } })],
    });

    expect(valueOf(record, PRIVACY_DROPPED_ATTRIBUTES_MARKER_ATTR)).toBe("app.internal.note,app");
    expect(valueOf(record, PRIVACY_DROPPED_MARKER_ATTR)).toBeUndefined();
  });
});
