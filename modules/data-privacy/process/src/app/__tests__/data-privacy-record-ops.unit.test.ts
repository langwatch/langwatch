/**
 * Spec: modules/data-privacy/specs/record-content-drop.feature
 */
import type { AuthzApi } from "@langwatch/authz-contract";
import {
  type ContentCategory,
  type DataPrivacyApi,
  type DataPrivacyConfig,
  PRIVACY_DROPPED_MARKER_ATTR,
} from "@langwatch/data-privacy-contract";
import type { EntitlementApi } from "@langwatch/entitlement-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { createDataPrivacyTestApp, dataPrivacyTestGraph } from "./data-privacy.fixture.ts";

const { projectId, organizationId } = dataPrivacyTestGraph;
const EVERY_CATEGORY = ["input", "output", "system", "tools"] as const;

const PROMPT = "made-up prompt";
const ANSWER = "made-up answer";
const SYSTEM = "made-up system prompt";
const COMMAND = "made-up command";
const RESULT = "made-up tool result";
const EVERY_TEXT = [PROMPT, ANSWER, SYSTEM, COMMAND, RESULT];

type OtlpValue = Record<string, unknown>;
type Attribute = { key: string; value: OtlpValue };
type LogRecord = { body?: OtlpValue; eventName?: string; attributes: Attribute[] };

function otlp(value: unknown): OtlpValue {
  if (typeof value === "string") return { stringValue: value };
  if (typeof value === "boolean") return { boolValue: value };
  if (typeof value === "number") return { intValue: value };
  if (Array.isArray(value)) return { arrayValue: { values: value.map(otlp) } };

  return { kvlistValue: { values: attributesOf(value as Record<string, unknown>) } };
}

function attributesOf(record: Record<string, unknown>): Attribute[] {
  return Object.entries(record).map(([key, value]) => ({ key, value: otlp(value) }));
}

/** A Claude Code record: the event's name is an attribute, and the body repeats it. */
function claude(event: string, attributes: Record<string, unknown>): LogRecord {
  return {
    body: otlp(`claude_code.${event}`),
    attributes: attributesOf({ "event.name": event, "session.id": "session-1", ...attributes }),
  };
}

const CLAUDE_SCOPE = "com.anthropic.claude_code.events";
const REQUEST_BODY = {
  model: "claude-opus-5",
  max_tokens: 100,
  system: [{ type: "text", text: SYSTEM }],
  messages: [
    { role: "user", content: PROMPT },
    {
      role: "assistant",
      content: [
        { type: "text", text: ANSWER },
        { type: "tool_use", id: "t1", name: "Bash", input: { command: COMMAND } },
      ],
    },
    { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: RESULT }] },
  ],
};
const RESPONSE_BODY = {
  id: "msg_1",
  model: "claude-opus-5",
  role: "assistant",
  content: [
    { type: "text", text: ANSWER },
    { type: "tool_use", id: "t2", name: "Bash", input: { command: COMMAND } },
  ],
  usage: { input_tokens: 10, cache_creation: { ephemeral_1h_input_tokens: 7 } },
};

const claudeRecords = (): LogRecord[] => [
  claude("user_prompt", { prompt: PROMPT, prompt_text: PROMPT, prompt_length: 14 }),
  claude("assistant_response", { response: ANSWER, response_length: 14 }),
  claude("tool_result", {
    tool_name: "Bash",
    tool_input: COMMAND,
    tool_parameters: COMMAND,
    error: RESULT,
  }),
  claude("api_request_body", { body: JSON.stringify(REQUEST_BODY) }),
  claude("api_response_body", { body: JSON.stringify(RESPONSE_BODY) }),
  claude("system_prompt", { system_prompt: SYSTEM }),
  claude("api_error", { error: PROMPT, status_code: 400 }),
];

async function bootApp({ enforcement }: { enforcement?: string } = {}) {
  return createDataPrivacyTestApp({
    enforcement,
    dependencies: {
      permissions: createApiFixture<AuthzApi>({
        checkScopeLineage: async () => ({ kind: "consistent" }),
      }),
      featureFlags: createApiFixture<FeatureFlagApi>({ isEnabled: async () => false }),
      entitlements: createApiFixture<EntitlementApi>(),
    },
  });
}

function dropping(
  categories: readonly ContentCategory[],
  patterns: readonly string[] = [],
): DataPrivacyConfig {
  return {
    categories: Object.fromEntries(
      categories.map((category) => [category, { disposition: "drop" }]),
    ),
    ...(patterns.length > 0
      ? { customAttributes: patterns.map((pattern) => ({ pattern, disposition: "drop" as const })) }
      : {}),
  };
}

async function setProjectRule(app: DataPrivacyApi, config: DataPrivacyConfig): Promise<void> {
  await app.setForScope({
    organizationId,
    scope: { scopeType: "PROJECT", scopeId: projectId },
    personalOnly: false,
    config,
  });
}

function logsOf(scopeName: string, logRecords: LogRecord[]) {
  return [
    {
      resource: { attributes: attributesOf({ "service.name": "made-up-service" }) },
      scopeLogs: [{ scope: { name: scopeName }, logRecords }],
    },
  ];
}

/** The records after the project's rule ran on them. */
async function afterDrop({
  config,
  scopeName = CLAUDE_SCOPE,
  records,
}: {
  config: DataPrivacyConfig;
  scopeName?: string;
  records: LogRecord[];
}): Promise<LogRecord[]> {
  const app = await bootApp();
  await setProjectRule(app, config);
  await app.dropLogContent({ resourceLogs: logsOf(scopeName, records), projectId });

  return records;
}

function valueOf(record: LogRecord | undefined, key: string): unknown {
  const value = record?.attributes.find((attribute) => attribute.key === key)?.value;

  return value?.stringValue ?? value?.intValue ?? value?.boolValue;
}

describe("given a project that drops every content category", () => {
  const config = dropping(EVERY_CATEGORY);

  /** @scenario "Dropped content leaves no copy in a coding agent's log records" */
  it("leaves no copy of the text on any record, and marks each one", async () => {
    const records = await afterDrop({ config, records: claudeRecords() });

    for (const text of EVERY_TEXT) expect(JSON.stringify(records)).not.toContain(text);
    for (const record of records) {
      expect(valueOf(record, PRIVACY_DROPPED_MARKER_ATTR)).toBe("input,output,system,tools");
    }
  });

  /** @scenario "A dropped record keeps its counts, cost and model" */
  it("keeps the tokens, cost, model, ids and event names", async () => {
    const call = claude("api_request", {
      model: "claude-opus-5",
      cost_usd: "0.05",
      input_tokens: 10,
      output_tokens: 5,
    });
    const [kept, prompt, answer] = await afterDrop({
      config,
      records: [
        call,
        claude("user_prompt", { prompt: PROMPT, prompt_length: 14 }),
        claude("api_response_body", { body: JSON.stringify(RESPONSE_BODY) }),
      ],
    });

    expect(kept).toEqual(
      claude("api_request", {
        model: "claude-opus-5",
        cost_usd: "0.05",
        input_tokens: 10,
        output_tokens: 5,
      }),
    );
    expect(prompt?.body).toEqual(otlp("claude_code.user_prompt"));
    expect(valueOf(prompt, "session.id")).toBe("session-1");
    expect(valueOf(prompt, "prompt_length")).toBe(14);
    expect(JSON.parse(String(valueOf(answer, "body")))).toEqual({
      id: "msg_1",
      model: "claude-opus-5",
      role: "assistant",
      usage: RESPONSE_BODY.usage,
    });
  });

  /** @scenario "Every coding agent's records lose dropped content" */
  it.each([
    ["Codex", "codex_exec", { "event.name": "codex.user_prompt", prompt: PROMPT }],
    [
      "Codex's tool run",
      "codex_exec",
      { "event.name": "codex.tool_result", arguments: COMMAND, output: RESULT },
    ],
    [
      "Codex's stream error",
      "codex_exec",
      { "event.name": "codex.sse_event", "error.message": PROMPT },
    ],
    [
      "Gemini's request",
      "gemini-cli",
      { "event.name": "gemini_cli.api_request", request_text: PROMPT },
    ],
    [
      "Gemini's answer",
      "gemini-cli",
      { "event.name": "gemini_cli.api_response", response_text: ANSWER },
    ],
    [
      "Gemini's tool run",
      "gemini-cli",
      {
        "event.name": "gemini_cli.tool_call",
        function_args: COMMAND,
        metadata: { ask_user: RESULT },
      },
    ],
    [
      "Gemini's GenAI details",
      "gemini-cli",
      {
        "event.name": "gen_ai.client.inference.operation.details",
        "gen_ai.input.messages": [{ role: "user", parts: [{ type: "text", content: PROMPT }] }],
        "gen_ai.output.messages": JSON.stringify([{ role: "assistant", content: ANSWER }]),
      },
    ],
    ["Grok", "grok_code", { "event.name": "grok_code.tool_result", tool_output: RESULT }],
    ["opencode", "opencode", { "event.name": "commit", message: PROMPT }],
    [
      "the companion's session name",
      "langwatch",
      { "event.name": "langwatch.session_context", "langwatch.session.title": PROMPT },
    ],
  ])("removes the text %s sends under its own names", async (_, scopeName, attributes) => {
    const records = await afterDrop({
      config,
      scopeName,
      records: [{ attributes: attributesOf({ ...attributes, model: "made-up-model" }) }],
    });

    for (const text of EVERY_TEXT) expect(JSON.stringify(records)).not.toContain(text);
    expect(valueOf(records[0], "model")).toBe("made-up-model");
  });

  it("removes the text of an event named only in the record's own field", async () => {
    const [record] = await afterDrop({
      config,
      scopeName: "grok",
      records: [
        { eventName: "grok_code.user_prompt", attributes: attributesOf({ prompt: PROMPT }) },
      ],
    });

    expect(JSON.stringify(record)).not.toContain(PROMPT);
    expect(record?.eventName).toBe("grok_code.user_prompt");
  });

  /** @scenario "GenAI message events and Spring AI prompt logs lose their bodies" */
  it.each([
    ["a GenAI user message", "made-up.scope", "gen_ai.user.message", otlp({ content: PROMPT })],
    [
      "a Spring AI prompt",
      "org.springframework.ai.chat.observation.ChatModelPromptContentObservationHandler",
      "",
      otlp(`Chat Model Prompt Content:\n${PROMPT}`),
    ],
  ])("removes the body of %s", async (_, scopeName, eventName, body) => {
    const [record] = await afterDrop({
      config,
      scopeName,
      records: [{ body, attributes: attributesOf({ "event.name": eventName }) }],
    });

    expect(record?.body).toBeUndefined();
  });

  /** @scenario "An application's own log line keeps its text" */
  it("keeps the text of a log line", async () => {
    const line = (): LogRecord => ({
      body: otlp("payment accepted"),
      attributes: attributesOf({ message: "payment accepted", error: "none", "http.status": 200 }),
    });
    const [record] = await afterDrop({ config, scopeName: "checkout", records: [line()] });

    expect(record).toEqual(line());
  });
});

describe("given a project that captures every content category", () => {
  /** @scenario "Records are untouched where nothing is dropped" */
  it("leaves every record exactly as it was sent", async () => {
    const records = await afterDrop({
      config: { categories: { input: { disposition: "capture" } } },
      records: claudeRecords(),
    });

    expect(records).toEqual(claudeRecords());
  });
});

describe("given a project that drops one content category", () => {
  /** @scenario "Each category removes only its own part of a coding agent's record" */
  it.each<[ContentCategory, { gone: string[]; kept: string[] }]>([
    ["input", { gone: [PROMPT, SYSTEM, RESULT, COMMAND], kept: [ANSWER] }],
    ["output", { gone: [ANSWER], kept: [PROMPT, SYSTEM] }],
    ["system", { gone: [SYSTEM], kept: [PROMPT, ANSWER, COMMAND, RESULT] }],
    ["tools", { gone: [COMMAND, RESULT], kept: [PROMPT, ANSWER, SYSTEM] }],
  ])("removes only the text of %s", async (category, { gone, kept }) => {
    const records = await afterDrop({
      config: dropping([category]),
      records: [
        claude("user_prompt", { prompt: PROMPT }),
        claude("assistant_response", { response: ANSWER }),
        claude("api_request_body", { body: JSON.stringify(REQUEST_BODY) }),
      ],
    });

    const stored = JSON.stringify(records);
    for (const text of gone) expect(stored).not.toContain(text);
    for (const text of kept) expect(stored).toContain(text);
  });

  /** @scenario "A raw body that cannot be read is removed whole" */
  it("removes a request body that was cut off", async () => {
    const [record] = await afterDrop({
      config: dropping(["system"]),
      records: [
        claude("api_request_body", {
          body: JSON.stringify(REQUEST_BODY).slice(0, -20),
          model: "m",
        }),
      ],
    });

    expect(valueOf(record, "body")).toBeUndefined();
    expect(valueOf(record, "model")).toBe("m");
  });

  /** @scenario "Dropped content is found inside lists and objects" */
  it("removes dropped turns from a list and matching entries from an object", async () => {
    const [record] = await afterDrop({
      config: dropping(["system"], ["app.internal.*"]),
      scopeName: "made-up.scope",
      records: [
        {
          attributes: attributesOf({
            "gen_ai.input.messages": [
              { role: "system", content: SYSTEM },
              { role: "user", content: PROMPT },
            ],
            app: { internal: { note: RESULT }, attempts: 3, cached: true },
          }),
        },
      ],
    });

    const stored = JSON.stringify(record);
    expect(stored).not.toContain(SYSTEM);
    expect(stored).not.toContain(RESULT);
    expect(stored).toContain(PROMPT);
    expect(record?.attributes.find(({ key }) => key === "app")?.value).toEqual({
      kvlistValue: {
        values: [
          { key: "internal", value: { kvlistValue: { values: [] } } },
          { key: "attempts", value: { intValue: 3 } },
          { key: "cached", value: { boolValue: true } },
        ],
      },
    });
  });
});

describe("given an organization that drops input", () => {
  /** @scenario "A narrower rule that captures keeps the text of its own project" */
  it("keeps the prompt of a project whose own rule captures it", async () => {
    const app = await bootApp();
    await app.setForScope({
      organizationId,
      scope: { scopeType: "ORGANIZATION", scopeId: organizationId },
      personalOnly: false,
      config: dropping(["input"]),
    });
    await setProjectRule(app, { categories: { input: { disposition: "capture" } } });
    const records = [claude("user_prompt", { prompt: PROMPT })];

    await app.dropLogContent({ resourceLogs: logsOf(CLAUDE_SCOPE, records), projectId });

    expect(records).toEqual([claude("user_prompt", { prompt: PROMPT })]);
  });
});

describe("given a coding agent's metric", () => {
  /** @scenario "Metrics lose dropped attributes and keep their values" */
  it("removes the error text and the matching attribute, and keeps the value", async () => {
    const app = await bootApp();
    await setProjectRule(app, dropping(EVERY_CATEGORY, ["app.internal.*"]));
    const point = {
      asInt: 5,
      attributes: attributesOf({
        model: "made-up-model",
        "routing.error_message": PROMPT,
        "app.internal.note": RESULT,
      }),
      exemplars: [{ filteredAttributes: attributesOf({ "gen_ai.prompt": PROMPT, kind: "a" }) }],
    };
    const resourceMetrics = [
      {
        scopeMetrics: [
          {
            scope: { name: "gemini-cli" },
            metrics: [
              { name: "gemini_cli.model_routing.failure.count", sum: { dataPoints: [point] } },
            ],
          },
        ],
      },
    ];

    await app.dropMetricContent({ resourceMetrics, projectId });

    expect(point).toEqual({
      asInt: 5,
      attributes: attributesOf({ model: "made-up-model" }),
      exemplars: [{ filteredAttributes: attributesOf({ kind: "a" }) }],
    });
  });
});

describe("given a project whose privacy policy cannot be read", () => {
  /** @scenario "Records are refused when the drop rules cannot be read" */
  it("fails instead of letting the content through", async () => {
    const app = await bootApp();

    await expect(
      app.dropLogContent({ resourceLogs: logsOf(CLAUDE_SCOPE, []), projectId: "unknown" }),
    ).rejects.toThrow("Project not found");
    await expect(
      app.dropMetricContent({ resourceMetrics: [], projectId: "unknown" }),
    ).rejects.toThrow("Project not found");
  });
});

describe("given a deployment that turned enforcement off", () => {
  /** @scenario "The enforcement switch set to off leaves records whole" */
  it("leaves the record exactly as it was sent", async () => {
    const app = await bootApp({ enforcement: "off" });
    await setProjectRule(app, dropping(["input"]));
    const records = [claude("user_prompt", { prompt: PROMPT })];

    await app.dropLogContent({ resourceLogs: logsOf(CLAUDE_SCOPE, records), projectId });

    expect(records).toEqual([claude("user_prompt", { prompt: PROMPT })]);
  });
});
