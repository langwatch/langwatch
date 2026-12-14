import {
  CONNECTOR_TIMEOUT_MIN_MS,
  connectorAgentConfigSchema,
  MAX_CALL_TIMEOUT_MS,
  type ConnectorAgentConfig,
} from "@langwatch/agent-contract";
import { FrontendFlags } from "@langwatch/feature-flag-contract";

import {
  CALL_STARTER,
  isUntouchedBlock,
  SETUP_STARTER,
  TEARDOWN_STARTER,
} from "./connector-starters.ts";

/** The release flag the connector card and editor read; runs check the same flag (ADR-194). */
export const SCENARIO_CONNECTOR_FLAG_KEY = FrontendFlags.release_scenario_connector_steps;

export type ConnectorForm = {
  name: string;
  callCode: string;
  /** The pass-through starter while the agent has no setup block. */
  setupCode: string;
  /** The pass-through starter while the agent has no teardown block. */
  teardownCode: string;
  secretNames: readonly string[];
  /** Seconds as typed; empty keeps the default budget. */
  timeoutSeconds: string;
  /**
   * Stored config fields this editor does not edit, written back unchanged: the derived input
   * schema among them. Run parameters and fixture types are not read, carried or saved.
   */
  kept: Readonly<Record<string, unknown>>;
};

export const EMPTY_CONNECTOR_FORM: ConnectorForm = {
  name: "",
  callCode: CALL_STARTER,
  setupCode: SETUP_STARTER,
  teardownCode: TEARDOWN_STARTER,
  secretNames: [],
  timeoutSeconds: "",
  kept: {},
};

/** The form a saved agent seeds; a config that no longer parses seeds what it still holds. */
export function formFromAgent(agent: { name?: string | null; config?: unknown }): ConnectorForm {
  const name = agent.name ?? "";
  const parsed = connectorAgentConfigSchema.safeParse(agent.config ?? {});
  if (!parsed.success) return { ...formFromRawConfig({ config: agent.config }), name };
  const { call, setup, teardown, secretNames, timeoutMs, ...kept } = parsed.data;
  return {
    name,
    callCode: call.code,
    setupCode: setup?.code ?? SETUP_STARTER,
    teardownCode: teardown?.code ?? TEARDOWN_STARTER,
    secretNames,
    timeoutSeconds: timeoutMs === undefined ? "" : String(timeoutMs / 1000),
    kept,
  };
}

export type ConnectorFormField =
  | "name"
  | "call"
  | "setup"
  | "teardown"
  | "secretNames"
  | "timeoutMs"
  | "config";

export type ConnectorFormErrors = Partial<Record<ConnectorFormField, string>>;

export type ConnectorFormCheck =
  | { ok: true; config: ConnectorAgentConfig }
  | { ok: false; errors: ConnectorFormErrors };

const TIMEOUT_MESSAGE = `The timeout is a number of seconds from ${CONNECTOR_TIMEOUT_MIN_MS / 1000} to ${MAX_CALL_TIMEOUT_MS / 1000}.`;

/** Whitespace alone is no code, so it meets the schema's "needs code" refusal. */
function blockOf(code: string) {
  return { language: "python" as const, code: code.trim() === "" ? "" : code };
}

function timeoutMsOf(seconds: string): number | undefined {
  if (seconds.trim() === "") return void 0;
  return Math.round(Number(seconds) * 1000);
}

/** An untouched pass-through is left out, so a run never starts a sandbox for a no-op. */
function optionalBlock({ kind, code }: { kind: "setup" | "teardown"; code: string }) {
  return isUntouchedBlock({ kind, code }) ? {} : { [kind]: blockOf(code) };
}

function candidateConfigOf(form: ConnectorForm): Record<string, unknown> {
  const timeoutMs = timeoutMsOf(form.timeoutSeconds);
  return {
    ...form.kept,
    call: blockOf(form.callCode),
    ...optionalBlock({ kind: "setup", code: form.setupCode }),
    ...optionalBlock({ kind: "teardown", code: form.teardownCode }),
    secretNames: [...form.secretNames],
    ...(timeoutMs === void 0 ? {} : { timeoutMs }),
  };
}

const FIELD_BY_KEY: Readonly<Record<string, ConnectorFormField>> = {
  call: "call",
  setup: "setup",
  teardown: "teardown",
  secretNames: "secretNames",
  timeoutMs: "timeoutMs",
};

/** The stored config the form makes, checked by the connector schema the server checks with. */
export function checkConnectorForm(form: ConnectorForm): ConnectorFormCheck {
  const errors: ConnectorFormErrors = {};
  if (form.name.trim().length === 0) errors.name = "Name is required";
  const parsed = connectorAgentConfigSchema.safeParse(candidateConfigOf(form));
  if (!parsed.success) addConfigIssues({ errors, issues: parsed.error.issues });
  if (!parsed.success || Object.keys(errors).length > 0) return { ok: false, errors };
  return { ok: true, config: parsed.data };
}

/** Each connector-schema issue onto the field it belongs to; a field keeps its first message. */
function addConfigIssues({
  errors,
  issues,
}: {
  errors: ConnectorFormErrors;
  issues: readonly { path: readonly PropertyKey[]; message: string }[];
}): void {
  for (const issue of issues) {
    const field = FIELD_BY_KEY[String(issue.path[0])] ?? "config";
    errors[field] ??= field === "timeoutMs" ? TIMEOUT_MESSAGE : issue.message;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function blockCode({ block }: { block: unknown }): string | null {
  return isRecord(block) && typeof block.code === "string" ? block.code : null;
}

/**
 * A stored config the schema now refuses (for example one saved before a cap) keeps its blocks and
 * picks in the form, so a save shows what to fix instead of replacing them with the starter code.
 */
function formFromRawConfig({ config }: { config: unknown }): Omit<ConnectorForm, "name"> {
  if (!isRecord(config)) return EMPTY_CONNECTOR_FORM;
  const {
    call,
    setup,
    teardown,
    secretNames,
    timeoutMs,
    runParameters: _dropped,
    fixtureTypes: _alsoDropped,
    ...kept
  } = config;
  return {
    callCode: blockCode({ block: call }) ?? "",
    setupCode: blockCode({ block: setup }) ?? SETUP_STARTER,
    teardownCode: blockCode({ block: teardown }) ?? TEARDOWN_STARTER,
    secretNames: Array.isArray(secretNames)
      ? secretNames.filter((secret): secret is string => typeof secret === "string")
      : [],
    timeoutSeconds: typeof timeoutMs === "number" ? String(timeoutMs / 1000) : "",
    kept,
  };
}
