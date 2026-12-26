/**
 * What a viewer outside the tools audience is shown of content whose shape says nothing about a
 * tool: hidden unless it is known to be safe. A viewer inside reads all of it as captured.
 * @see modules/trace/specs/trace-viewer-protection.feature
 */
import type {
  CategoryVisibility,
  Event,
  Protections,
  Span,
  Trace,
} from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { traceReadMapperPorts } from "../../../../rules/trace-read-mapper-ports.rules.ts";
import {
  gateTraceLogVisibility,
  mapSpansToDetailDtos,
  redactTraceLogContent,
  redactV2Content,
} from "../../../../rules/trace-read-mappers.rules.ts";
import {
  applyDerivedTraceEventProtections,
  applyTraceProtections,
  mayReadAttributeKey,
} from "../trace-read-redaction.rules.ts";

const SECRET = "4471";
const P = "[REDACTED] (visible to Admins)";
const visible: CategoryVisibility = { canSee: true, restrictVisibleTo: null };

function viewerWith(tools: CategoryVisibility): Protections {
  return {
    canSeeCapturedInput: true,
    canSeeCapturedOutput: true,
    contentCategories: { input: visible, output: visible, system: visible, tools },
  };
}

const outsider = viewerWith({ canSee: false, restrictVisibleTo: "Admins" });
const insider = viewerWith({ canSee: true, restrictVisibleTo: "Admins" });

/** A model call, which no field ties to a tool. */
function spanWith(overrides: Record<string, unknown>): Span {
  return {
    span_id: "span-1",
    trace_id: "trace-1",
    type: "llm",
    timestamps: { started_at: 1_000, finished_at: 2_000 },
    ...overrides,
  } as Span;
}

function traceWith(overrides: Partial<Trace>): Trace {
  return {
    trace_id: "trace-1",
    project_id: "project-1",
    metadata: {},
    timestamps: { started_at: 1_000, inserted_at: 2_000, updated_at: 2_000 },
    spans: [],
    ...overrides,
  };
}

const spanRead = (span: Span, protections: Protections): Span | undefined =>
  applyTraceProtections(traceWith({ spans: [span] }), protections).spans?.[0];

const detailRead = (span: Span, protections: Protections) =>
  mapSpansToDetailDtos({ spans: [span], protections, ports: traceReadMapperPorts })[0];

const text = (value: string) => ({ type: "text", value });
const reply = (content: string) => ({
  type: "chat_messages",
  value: [{ role: "assistant", content }],
});

/** Each output as captured, and what a viewer outside the tools audience reads of it. */
const UNKNOWN_SHAPES: [shape: string, captured: unknown, shown: unknown][] = [
  [
    "text under a bracketed label",
    text(`Let me look.\n[tool_use: Bash]\n{"command":"cat ${SECRET}"}`),
    text(`Let me look.\n${P}`),
  ],
  [
    "an agent's list of steps",
    {
      type: "json",
      value: {
        steps: [
          {
            action: { tool: "lookup", toolInput: { account: SECRET }, log: `Invoking ${SECRET}` },
            observation: `balance ${SECRET}`,
          },
        ],
        log: `finished ${SECRET}`,
      },
    },
    text(P),
  ],
  [
    "a request cut short in its list of tools",
    text(`{"model":"gpt-5","tools":[{"name":"pay","description":"Pays from ${SECRET}`),
    text(P),
  ],
  [
    "a list of tools printed into a sentence",
    text(`Sent it.\nWith "tools": [{"name":"pay","description":"Pays from ${SECRET}"}]`),
    text(`Sent it.\n${P}`),
  ],
  [
    "a call format invented for this test",
    text(`<function=x>{"a":"${SECRET}"}</function>`),
    text(P),
  ],
  ["that format in a reply", reply(`<function=x>{"a":"${SECRET}"}</function>`), reply(P)],
];

describe("given content whose shape is not recognised", () => {
  describe.each(UNKNOWN_SHAPES)("when a span recorded %s", (_shape, captured, shown) => {
    const span = spanWith({ output: captured });

    /** @scenario "Content of an unknown shape is hidden" */
    it("hides it from a viewer who cannot see tool calls", () => {
      expect(spanRead(span, outsider)?.output).toEqual(shown);
      expect(JSON.stringify(detailRead(span, outsider))).not.toContain(SECRET);
    });

    /** @scenario "Content of an unknown shape is hidden" */
    it("shows a viewer who can see tool calls what was captured", () => {
      expect(spanRead(span, insider)?.output).toEqual(captured);
      expect(JSON.stringify(detailRead(span, insider))).toContain(SECRET);
    });
  });
});

describe("given a model call whose tool calls sit only in its messages", () => {
  const messages = [
    { role: "assistant", tool_calls: [{ id: "c1", function: { name: "pay", arguments: "{}" } }] },
  ];
  const error = { has_error: true as const, message: `no account ${SECRET}`, stacktrace: [SECRET] };
  const captured = traceWith({
    error,
    spans: [spanWith({ input: { type: "chat_messages", value: messages }, error })],
  });

  describe("when the call failed", () => {
    /** @scenario "A failed span's error text is hidden whatever its type" */
    it("hides the error text and that alone from a viewer who cannot see tool calls", () => {
      const shown = applyTraceProtections(captured, outsider);
      const hiddenError = { has_error: true, message: P, stacktrace: [] };

      expect(shown.error).toEqual(hiddenError);
      expect(shown.spans?.[0]?.error).toEqual(hiddenError);
    });

    /** @scenario "A failed span's error text is hidden whatever its type" */
    it("shows a viewer who can see tool calls the error as captured", () => {
      const shown = applyTraceProtections(captured, insider);

      expect(shown.error).toEqual(error);
      expect(shown.spans?.[0]?.error).toEqual(error);
    });
  });
});

/** Ordinary content, and what each viewer reads of it in the drawer. */
const ORDINARY: [content: string, captured: Record<string, unknown>, shown: object][] = [
  [
    "a plain chat message",
    { input: { type: "chat_messages", value: [{ role: "user", content: "hello" }] } },
    { input: { type: "chat_messages", value: [{ role: "user", content: "hello" }] } },
  ],
  [
    "an assistant's JSON answer",
    { output: reply('{"greeting":"Hallo"}') },
    { output: reply('{"greeting":"Hallo"}') },
  ],
  [
    "retrieved passages",
    {
      type: "rag",
      contexts: [
        { document_id: "doc-1", chunk_id: "chunk-1", content: "plain context" },
        { document_id: "doc-2", chunk_id: "chunk-2", content: { title: "structured context" } },
      ],
    },
    {
      contexts: [
        { document_id: P, chunk_id: P, content: "plain context" },
        { document_id: P, chunk_id: P, content: P },
      ],
    },
  ],
  [
    "a custom input",
    { input: { type: "json", value: { question: "What is 2+2?", ledger: "4471" } } },
    { input: { type: "json", value: { question: "What is 2+2?", ledger: P } } },
  ],
];

describe("given ordinary content on a span", () => {
  describe.each(ORDINARY)("when it is %s", (_content, captured, shown) => {
    /** @scenario "Plain chat text and retrieved text stay visible" */
    it("shows a viewer who cannot see tool calls its plain text alone", () => {
      expect(spanRead(spanWith(captured), outsider)).toMatchObject(shown);
    });

    /** @scenario "Plain chat text and retrieved text stay visible" */
    it("shows a viewer who can see tool calls all of it", () => {
      expect(spanRead(spanWith(captured), insider)).toEqual(spanWith(captured));
    });
  });
});

describe("given a tool call that retrieved passages", () => {
  const span = spanWith({
    type: "tool",
    contexts: [{ document_id: "doc-1", chunk_id: "chunk-1", content: `balance ${SECRET}` }],
  });

  /** @scenario "Passages a tool retrieved are hidden" */
  it("hides their text and ids from a viewer who cannot see tool calls", () => {
    expect(spanRead(span, outsider)).toMatchObject({
      contexts: [{ document_id: P, chunk_id: P, content: P }],
    });
  });

  /** @scenario "Passages a tool retrieved are hidden" */
  it("shows them as captured to a viewer who can see tool calls", () => {
    expect(spanRead(span, insider)).toEqual(span);
  });
});

describe.each(["llm", "tool"])("given a trace row whose root span is type %s", (rootSpanType) => {
  const row = {
    rootSpanType,
    status: "error",
    input: "hello",
    output: `balance ${SECRET}`,
    error: `no account ${SECRET}`,
  };
  const rowRead = (protections: Protections) =>
    redactV2Content(row, protections, traceReadMapperPorts.contentPrivacy);

  /** @scenario "A trace's input and output are hidden on every list, header and share" */
  it("reads the placeholder and the flag, and that it failed, without sight of tool calls", () => {
    expect(rowRead(outsider)).toMatchObject({
      status: "error",
      input: P,
      output: P,
      error: P,
      inputRedacted: true,
      outputRedacted: true,
      inputVisibleTo: "Admins",
      outputVisibleTo: "Admins",
    });
  });

  /** @scenario "A trace's input and output are hidden on every list, header and share" */
  it("reads as captured for a viewer who can see tool calls", () => {
    expect(rowRead(insider)).toMatchObject({ ...row, inputRedacted: false, outputRedacted: false });
  });
});

describe("given an attribute key that is not known to carry no content", () => {
  const unlisted = [
    { key: "pydantic_ai.all_messages", isEventAttribute: false },
    { key: "app.release_channel", isEventAttribute: false },
    { key: "message", isEventAttribute: true },
  ];

  /** @scenario "Facet values under an unlisted attribute are withheld" */
  it.each(unlisted)("keeps $key from a viewer who cannot see tool calls", (attribute) => {
    expect(mayReadAttributeKey({ ...attribute, protections: outsider })).toBe(false);
  });

  /** @scenario "Facet values under an unlisted attribute are withheld" */
  it.each(unlisted)("lets a viewer who can see tool calls read $key", (attribute) => {
    expect(mayReadAttributeKey({ ...attribute, protections: insider })).toBe(true);
  });
});

describe("given a record of attributes whose own keys are data", () => {
  const params = {
    ledger: { [`account ${SECRET}`]: "open" },
    gen_ai: { request: { model: "gpt-5" }, tool: { definitions: { [SECRET]: "pays" } } },
  };

  /** @scenario "Content of an unknown shape is hidden" */
  it("hides the record whole and keeps the attributes beside it", () => {
    expect(spanRead(spanWith({ params }), outsider)?.params).toEqual({
      ledger: P,
      gen_ai: { request: { model: "gpt-5" }, tool: { definitions: P } },
    });
  });

  /** @scenario "Content of an unknown shape is hidden" */
  it("shows a viewer who can see tool calls the record as captured", () => {
    expect(spanRead(spanWith({ params }), insider)?.params).toEqual(params);
  });
});

describe("given a trace whose metadata mixes LangWatch's own fields with custom ones", () => {
  const own = {
    user_id: "ana",
    thread_id: "thread-1",
    customer_id: "acme",
    labels: ["billing"],
    sdk_name: "langwatch-python",
    "service.name": "support",
  };
  const custom = { [`account ${SECRET}`]: "open", decision: `pay ${SECRET}` };
  const metadata = { ...own, prompt_ids: [SECRET], ...custom };
  const attributes = {
    "langwatch.user_id": "ana",
    "sdk.name": "langwatch-python",
    [`metadata.account ${SECRET}`]: "open",
  };
  const metadataRead = (protections: Protections) =>
    applyTraceProtections(traceWith({ metadata }), protections).metadata;
  const headerRead = (protections: Protections) =>
    redactV2Content({ attributes }, protections, traceReadMapperPorts.contentPrivacy).attributes;

  /** @scenario "Custom metadata is hidden with its names" */
  it("keeps the own fields alone for a viewer who cannot see tool calls", () => {
    expect(metadataRead(outsider)).toEqual({ ...own, prompt_ids: [P], "[REDACTED]": P });
    expect(headerRead(outsider)).toEqual({
      "langwatch.user_id": "ana",
      "sdk.name": "langwatch-python",
      "metadata.[REDACTED]": P,
    });
  });

  /** @scenario "Custom metadata is hidden with its names" */
  it("shows a viewer who can see tool calls all of it", () => {
    expect(metadataRead(insider)).toEqual(metadata);
    expect(headerRead(insider)).toEqual(attributes);
  });
});

/** The event a trace carries over REST, and the same one on the drawer's timeline. */
function eventReads({
  name,
  metrics,
  protections,
}: {
  name: string;
  metrics: Event["metrics"];
  protections: Protections;
}) {
  const event: Event = {
    event_id: "event-1",
    event_type: name,
    project_id: "project-1",
    trace_id: "trace-1",
    metrics,
    event_details: { feedback: `wrong, it is ${SECRET}` },
    timestamps: { started_at: 1_000, inserted_at: 1_000, updated_at: 1_000 },
  };
  const attributes = {
    ...Object.fromEntries(
      Object.entries(metrics).map(([key, value]) => [`event.metrics.${key}`, String(value)]),
    ),
    "event.details.feedback": `wrong, it is ${SECRET}`,
  };
  const row = { spanId: "span-1", timestamp: 1_000, name, attributes };

  return {
    rest: applyTraceProtections(traceWith({ events: [event] }), protections).events?.[0],
    timeline: applyDerivedTraceEventProtections([row], protections)[0]?.attributes,
  };
}

describe("given feedback on a trace", () => {
  /** @scenario "A feedback vote stays visible and its text does not" */
  it.each([-1, 0, 1])("shows a vote of %s to a viewer who cannot see tool calls", (vote) => {
    const metrics = { vote, balance: Number(SECRET) };
    const shown = eventReads({ name: "thumbs_up_down", metrics, protections: outsider });

    expect(shown.rest).toMatchObject({ event_details: { feedback: P } });
    expect(shown.rest?.metrics).toEqual({ vote });
    expect(shown.timeline).toEqual({
      "event.metrics.vote": String(vote),
      "event.metrics.balance": P,
      "event.details.feedback": P,
    });
  });

  /** @scenario "A feedback vote stays visible and its text does not" */
  it.each([
    ["a vote that is no vote", "thumbs_up_down", Number(SECRET)],
    ["a fraction of a vote", "thumbs_up_down", 0.5],
    ["another event's vote", "ballot", 1],
  ])("hides %s", (_case, name, vote) => {
    const shown = eventReads({ name, metrics: { vote }, protections: outsider });

    expect(shown.rest?.metrics).toEqual({});
    expect(shown.timeline?.["event.metrics.vote"]).toBe(P);
  });

  /** @scenario "A feedback vote stays visible and its text does not" */
  it("shows a viewer who can see tool calls the feedback as sent", () => {
    const metrics = { vote: 1, balance: Number(SECRET) };
    const shown = eventReads({ name: "thumbs_up_down", metrics, protections: insider });

    expect(shown.rest).toMatchObject({
      metrics,
      event_details: { feedback: `wrong, it is ${SECRET}` },
    });
    expect(shown.timeline?.["event.details.feedback"]).toContain(SECRET);
  });
});

/** An attribute that says how a call failed, as captured, and whether it says only that. */
const FAILURES: [key: string, value: string | number, isShown: boolean][] = [
  ["error.type", "TimeoutError", true],
  ["exception.type", "openai.RateLimitError", true],
  ["exception.type", "httpx.ReadTimeout", true],
  ["error.type", "httpx.AccountTimeout", false],
  ["error.type", "504", true],
  ["error.type", "600", false],
  ["error.type", `Account${SECRET}Error`, false],
  ["exception.type", `no account ${SECRET}`, false],
  ["http.response.status_code", 504, true],
  ["http.status_code", "404", true],
  ["http.status_code", Number(SECRET), false],
  ["http.response.status_code", `504 for ${SECRET}`, false],
];

describe("given a failed span that names its error", () => {
  describe.each(FAILURES)("when its %s is %s", (key, value, isShown) => {
    const read = (protections: Protections) => ({
      param: (
        spanRead(spanWith({ params: { [key]: value } }), protections)?.params as
          | Record<string, unknown>
          | undefined
      )?.[key],
      onEvent: applyDerivedTraceEventProtections(
        [
          {
            spanId: "span-1",
            timestamp: 1_000,
            name: "exception",
            attributes: { [key]: String(value) },
          },
        ],
        protections,
      )[0]?.attributes[key],
    });

    /** @scenario "Only a standard error type or an HTTP status code is shown" */
    it(`${isShown ? "shows" : "hides"} it without sight of tool calls`, () => {
      expect(read(outsider)).toEqual(
        isShown ? { param: value, onEvent: String(value) } : { param: P, onEvent: P },
      );
    });

    /** @scenario "Only a standard error type or an HTTP status code is shown" */
    it("shows it as captured to a viewer who can see tool calls", () => {
      expect(read(insider)).toEqual({ param: value, onEvent: String(value) });
    });
  });

  /** @scenario "Only a standard error type or an HTTP status code is shown" */
  it("hides an evaluation event's own error type the same way", () => {
    const [event] = applyDerivedTraceEventProtections(
      [
        {
          spanId: "span-1",
          timestamp: 1_000,
          name: "gen_ai.evaluation.result",
          attributes: { "error.type": `no account ${SECRET}` },
        },
      ],
      outsider,
    );

    expect(event?.attributes).toEqual({ "error.type": P });
  });
});

describe("given a coding agent's log records", () => {
  const read = ({
    attributes,
    protections,
  }: {
    attributes: Record<string, string>;
    protections: Protections;
  }) =>
    redactTraceLogContent({
      row: {
        spanId: "span-1",
        timeUnixMs: 1_000,
        body: attributes["event.name"] ?? "",
        attributes,
        resourceAttributes: {},
        scopeName: "com.anthropic.claude_code.events",
        scopeVersion: null,
      },
      protections,
      derivedAttrPrefixes: {
        input: "langwatch.gen_ai.input.",
        output: "langwatch.gen_ai.output.",
      },
    }).attributes;
  const modelCall = {
    "event.name": "claude_code.api_request",
    cost_usd: "0.0421",
    ttft_ms: "310",
    duration_ms: "1200",
    input_tokens: "900",
  };
  const unproven = {
    "event.name": "claude_code.tool_result",
    cost_usd: SECRET,
    duration_ms: `took ${SECRET}`,
  };

  /** @scenario "A coding agent's own figures stay visible on its log records" */
  it("shows a model call's figures to a viewer who cannot see tool calls", () => {
    expect(read({ attributes: modelCall, protections: outsider })).toEqual(modelCall);
  });

  /** @scenario "A coding agent's own figures stay visible on its log records" */
  it("hides a figure that is text, and a cost on a record that is no model call", () => {
    expect(read({ attributes: unproven, protections: outsider })).toEqual({
      "event.name": "claude_code.tool_result",
      cost_usd: P,
      duration_ms: P,
    });
  });

  /** @scenario "A coding agent's own figures stay visible on its log records" */
  it("shows a viewer who can see tool calls every record as captured", () => {
    expect(read({ attributes: unproven, protections: insider })).toEqual(unproven);
  });
});

describe("given a log record whose resource carries custom metadata", () => {
  const captured = {
    "service.name": "support",
    [`langwatch.metadata.account ${SECRET}`]: "open",
    "langwatch.metadata.order": JSON.stringify({ note: SECRET }),
  };
  const read = ({
    protections,
    visibilityCutoffMs = null,
  }: {
    protections: Protections;
    visibilityCutoffMs?: number | null;
  }) =>
    gateTraceLogVisibility({
      row: {
        spanId: "span-1",
        timeUnixMs: 1_000,
        body: "",
        attributes: {},
        resourceAttributes: captured,
        scopeName: "support",
        scopeVersion: null,
      },
      protections,
      visibilityCutoffMs,
      derivedAttrPrefixes: {
        input: "langwatch.gen_ai.input.",
        output: "langwatch.gen_ai.output.",
      },
    }).resourceAttributes;

  /** @scenario "A log record's resource attributes follow the same rules" */
  it("hides the metadata with its names from a viewer who cannot see tool calls", () => {
    const hidden = { "service.name": "support", "langwatch.metadata.[REDACTED]": P };

    expect(read({ protections: outsider })).toEqual(hidden);
    expect(read({ protections: outsider, visibilityCutoffMs: 2_000 })).toEqual(hidden);
  });

  /** @scenario "A log record's resource attributes follow the same rules" */
  it("applies a custom attribute rule to the resource, whatever the record's age", () => {
    const protections: Protections = {
      ...insider,
      hiddenAttributes: [{ pattern: "langwatch.metadata.order", visibleTo: "Admins" }],
    };
    const hidden = { ...captured, "langwatch.metadata.order": P };

    expect(read({ protections })).toEqual(hidden);
    expect(read({ protections, visibilityCutoffMs: 2_000 })).toEqual(hidden);
  });

  /** @scenario "A log record's resource attributes follow the same rules" */
  it("shows a viewer who can see tool calls the resource as captured", () => {
    expect(read({ protections: insider })).toEqual(captured);
  });
});

describe("given custom attributes shaped like a conversation", () => {
  const forged = { role: "user", content: SECRET };
  const params = {
    last_call: forged,
    history: JSON.stringify([forged]),
    app: { state: { messages: [forged] } },
    "app.request": JSON.stringify({ messages: [forged], tools: [{ name: SECRET }] }),
    last_call_params: { name: SECRET, id: SECRET },
    langwatch: { input: JSON.stringify([{ role: "user", content: "hello" }]) },
  };

  /** @scenario "Tool data shaped like a chat message is hidden" */
  it("hides each whole and keeps the messages of the attribute known to hold them", () => {
    expect(spanRead(spanWith({ params }), outsider)?.params).toEqual({
      last_call: P,
      history: P,
      app: P,
      "app.request": P,
      last_call_params: P,
      langwatch: params.langwatch,
    });
    expect(JSON.stringify(detailRead(spanWith({ params }), outsider))).not.toContain(SECRET);
  });

  /** @scenario "Tool data shaped like a chat message is hidden" */
  it("shows a viewer who can see tool calls all of them as captured", () => {
    expect(spanRead(spanWith({ params }), insider)?.params).toEqual(params);
  });
});
