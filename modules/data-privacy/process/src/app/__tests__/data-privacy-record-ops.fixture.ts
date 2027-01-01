/**
 * OTLP log builders and a data-privacy app with one project rule, for the record drop tests.
 */
import type { AuthzApi } from "@langwatch/authz-contract";
import type {
  ContentCategory,
  DataPrivacyApi,
  DataPrivacyConfig,
} from "@langwatch/data-privacy-contract";
import type { EntitlementApi } from "@langwatch/entitlement-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";

import { createDataPrivacyTestApp, dataPrivacyTestGraph } from "./data-privacy.fixture.ts";

export const { projectId, organizationId } = dataPrivacyTestGraph;
export const EVERY_CATEGORY = ["input", "output", "system", "tools"] as const;

export const PROMPT = "made-up prompt";
export const ANSWER = "made-up answer";
export const SYSTEM = "made-up system prompt";
export const COMMAND = "made-up command";
export const RESULT = "made-up tool result";
export const EVERY_TEXT = [PROMPT, ANSWER, SYSTEM, COMMAND, RESULT];

export type OtlpValue = Record<string, unknown>;
export type Attribute = { key: string; value: OtlpValue };
export type LogRecord = { body?: OtlpValue; eventName?: string; attributes: Attribute[] };

export function otlp(value: unknown): OtlpValue {
  if (typeof value === "string") return { stringValue: value };
  if (typeof value === "boolean") return { boolValue: value };
  if (typeof value === "number") return { intValue: value };
  if (Array.isArray(value)) return { arrayValue: { values: value.map(otlp) } };

  return { kvlistValue: { values: attributesOf(value as Record<string, unknown>) } };
}

export function attributesOf(record: Record<string, unknown>): Attribute[] {
  return Object.entries(record).map(([key, value]) => ({ key, value: otlp(value) }));
}

/** A Claude Code record: the event's name is an attribute, and the body repeats it. */
export function claude(event: string, attributes: Record<string, unknown>): LogRecord {
  return {
    body: otlp(`claude_code.${event}`),
    attributes: attributesOf({ "event.name": event, "session.id": "session-1", ...attributes }),
  };
}

export const CLAUDE_SCOPE = "com.anthropic.claude_code.events";
export const REQUEST_BODY = {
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
export const RESPONSE_BODY = {
  id: "msg_1",
  model: "claude-opus-5",
  role: "assistant",
  content: [
    { type: "text", text: ANSWER },
    { type: "tool_use", id: "t2", name: "Bash", input: { command: COMMAND } },
  ],
  usage: { input_tokens: 10, cache_creation: { ephemeral_1h_input_tokens: 7 } },
};

export const claudeRecords = (): LogRecord[] => [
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

export async function bootApp({ enforcement }: { enforcement?: string } = {}) {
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

export function dropping(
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

export async function setProjectRule(
  app: DataPrivacyApi,
  config: DataPrivacyConfig,
): Promise<void> {
  await app.setForScope({
    organizationId,
    scope: { scopeType: "PROJECT", scopeId: projectId },
    personalOnly: false,
    config,
  });
}

export function logsOf(scopeName: string, logRecords: LogRecord[]) {
  return [
    {
      resource: { attributes: attributesOf({ "service.name": "made-up-service" }) },
      scopeLogs: [{ scope: { name: scopeName }, logRecords }],
    },
  ];
}

/** The records after the project's rule ran on them. */
export async function afterDrop({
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

export function valueOf(record: LogRecord | undefined, key: string): unknown {
  const value = record?.attributes.find((attribute) => attribute.key === key)?.value;

  return value?.stringValue ?? value?.intValue ?? value?.boolValue;
}
