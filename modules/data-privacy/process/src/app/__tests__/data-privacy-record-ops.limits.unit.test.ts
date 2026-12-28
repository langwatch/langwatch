/**
 * Which records the drop leaves alone, and which odd ones it still has to read.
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
  bootApp,
  claude,
  CLAUDE_SCOPE,
  COMMAND,
  dropping,
  EVERY_CATEGORY,
  EVERY_TEXT,
  type LogRecord,
  otlp,
  projectId,
  PROMPT,
  RESULT,
  setProjectRule,
  SYSTEM,
  valueOf,
} from "./data-privacy-record-ops.fixture.ts";

const config = dropping(EVERY_CATEGORY);

/**
 * One metric's point attributes after a drop of input and `app.internal.*`; `later` are
 * sent as a second entry of the metric.
 */
async function pointsAfterDrop(
  points: readonly Record<string, unknown>[],
  scopeName: string,
  later: readonly Record<string, unknown>[] = [],
) {
  const app = await bootApp();
  await setProjectRule(app, dropping(["input"], ["app.internal.*"]));
  const entries = structuredClone([points, later]) as { attributes: { key: string }[] }[][];
  const metrics = entries.map((dataPoints) => ({ name: "failures", sum: { dataPoints } }));
  await app.dropMetricContent({
    resourceMetrics: [{ scopeMetrics: [{ scope: { name: scopeName }, metrics }] }],
    projectId,
  });

  return entries.flat().map(({ attributes }) => attributes);
}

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

describe("given metric points that only a dropped attribute told apart", () => {
  const point = (note: string) => ({
    asInt: 1,
    timeUnixNano: "1700000000000000000",
    attributes: attributesOf({ model: "m", "app.internal.note": note }),
  });

  /** @scenario "Points that only dropped text told apart stay separate" */
  it("numbers the later ones, and leaves a point sent twice alone", async () => {
    const points = await pointsAfterDrop([point("a"), point("b"), point("a")], "checkout");

    const model = attributesOf({ model: "m" });
    expect(points).toEqual([
      model,
      [...model, ...attributesOf({ "langwatch.privacy.point": "2" })],
      model,
    ]);
  });

  /** @scenario "Points that only dropped text told apart stay separate" */
  it("gives a series one number at every time and in every entry of its metric", async () => {
    const noted = (note: string, time: string) => ({ ...point(note), timeUnixNano: time });
    const points = await pointsAfterDrop(
      [noted("a", "1"), noted("b", "2"), noted("a", "3"), noted("b", "4")],
      "checkout",
      [noted("b", "5"), noted("a", "6")],
    );

    const model = attributesOf({ model: "m" });
    const second = [...model, ...attributesOf({ "langwatch.privacy.point": "2" })];
    expect(points).toEqual([model, second, model, second, second, model]);
  });

  /** @scenario "Points that only dropped text told apart stay separate" */
  it("takes the same attributes written in another order for one series", async () => {
    const { attributes, ...rest } = point("a");
    const reordered = attributes.toReversed().map(({ key, value }) => ({ value, key }));
    const points = await pointsAfterDrop(
      [point("a"), { ...rest, attributes: reordered }],
      "checkout",
    );

    expect(points).toEqual([attributesOf({ model: "m" }), [reordered[1]]]);
  });

  /** @scenario "Points that only dropped text told apart stay separate" */
  it("leaves metrics of one name alone when their unit tells them apart", async () => {
    const app = await bootApp();
    await setProjectRule(app, dropping([], ["app.internal.*"]));
    const inUnit = (unit: string, note: string) => ({
      name: "duration",
      unit,
      gauge: { dataPoints: [point(note)] },
    });
    const metrics = [inUnit("s", "a"), inUnit("ms", "b")];
    await app.dropMetricContent({
      resourceMetrics: [{ scopeMetrics: [{ scope: { name: "checkout" }, metrics }] }],
      projectId,
    });

    const kept = metrics.map(({ gauge }) => gauge.dataPoints[0]?.attributes);
    expect(kept).toEqual([attributesOf({ model: "m" }), attributesOf({ model: "m" })]);
  });

  /** @scenario "Points that only dropped text told apart stay separate" */
  it("numbers a series whose resource or scope alone told it apart", async () => {
    const app = await bootApp();
    await setProjectRule(app, dropping([], ["host.name", "app.internal.*"]));
    const model = attributesOf({ model: "m" });
    const metric = () => ({
      name: "failures",
      sum: { dataPoints: [{ asInt: 1, attributes: model }] },
    });
    const from = (host: string, note: string) => ({
      resource: { attributes: attributesOf({ "host.name": host }) },
      scopeMetrics: [
        {
          scope: { name: "checkout", attributes: attributesOf({ "app.internal.note": note }) },
          metrics: [metric()],
        },
      ],
    });
    const resourceMetrics = [from("a", "x"), from("b", "x"), from("a", "y"), from("a", "x")];
    await app.dropMetricContent({ resourceMetrics, projectId });

    const numbered = (number: string) => [
      ...model,
      ...attributesOf({ "langwatch.privacy.point": number }),
    ];
    const kept = resourceMetrics.map(
      ({ scopeMetrics }) => scopeMetrics[0]?.metrics[0]?.sum.dataPoints[0]?.attributes,
    );
    expect(kept).toEqual([model, numbered("2"), numbered("3"), model]);
  });

  /** @scenario "A logger named after an AI library is not a coding agent" */
  it("keeps an application metric's own error and input attributes", async () => {
    const attributes = attributesOf({ "error.message": "timeout", input: "queue" });
    const points = await pointsAfterDrop([{ asInt: 1, attributes }], "app.services.gemini_client");

    expect(points).toEqual([attributes]);
  });
});
