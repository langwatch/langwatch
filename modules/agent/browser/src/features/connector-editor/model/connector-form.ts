import {
  CONNECTOR_TIMEOUT_MIN_MS,
  connectorAgentConfigSchema,
  MAX_CALL_TIMEOUT_MS,
  type ConnectorAgentConfig,
} from "@langwatch/agent-contract";
import { FrontendFlags } from "@langwatch/feature-flag-contract";

import {
  NO_RUN_PARAMETERS,
  runParameterRowsFrom,
  runParametersToSave,
  type RunParameterErrors,
  type RunParameterRows,
} from "../../../model/run-parameter-rows.ts";
import { CALL_STARTER } from "./connector-starters.ts";
import {
  fixtureTypeRowsFrom,
  fixtureTypesToSave,
  NO_FIXTURE_TYPES,
  rowIssueMessage,
  type FixtureTypeErrors,
  type FixtureTypeRows,
} from "./fixture-type-rows.ts";

/** The release flag the connector card and editor read; runs check the same flag (ADR-194). */
export const SCENARIO_CONNECTOR_FLAG_KEY = FrontendFlags.release_scenario_connector_steps;

export type ConnectorForm = {
  name: string;
  callCode: string;
  /** Null while the agent has no setup block. */
  setupCode: string | null;
  /** Null while the agent has no teardown block. */
  teardownCode: string | null;
  secretNames: readonly string[];
  /** Seconds as typed; empty keeps the default budget. */
  timeoutSeconds: string;
  /** Left out of the save while untouched, so the stored list is kept. */
  runParameters: RunParameterRows;
  /** The stored list is saved back unchanged while untouched. */
  fixtureTypes: FixtureTypeRows;
  /** Stored config fields this editor does not show, written back unchanged. */
  kept: Readonly<Record<string, unknown>>;
};

export const EMPTY_CONNECTOR_FORM: ConnectorForm = {
  name: "",
  callCode: CALL_STARTER,
  setupCode: null,
  teardownCode: null,
  secretNames: [],
  timeoutSeconds: "",
  runParameters: NO_RUN_PARAMETERS,
  fixtureTypes: NO_FIXTURE_TYPES,
  kept: {},
};

/** The form a saved agent seeds; a config that no longer parses seeds what it still holds. */
export function formFromAgent(agent: { name?: string | null; config?: unknown }): ConnectorForm {
  const name = agent.name ?? "";
  const parsed = connectorAgentConfigSchema.safeParse(agent.config ?? {});
  if (!parsed.success) return { ...formFromRawConfig({ config: agent.config }), name };
  const { call, setup, teardown, secretNames, timeoutMs, runParameters, fixtureTypes, ...kept } =
    parsed.data;
  return {
    name,
    callCode: call.code,
    setupCode: setup?.code ?? null,
    teardownCode: teardown?.code ?? null,
    secretNames,
    timeoutSeconds: timeoutMs === undefined ? "" : String(timeoutMs / 1000),
    runParameters: runParameterRowsFrom({ stored: runParameters }),
    fixtureTypes: fixtureTypeRowsFrom({ stored: fixtureTypes }),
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

export type ConnectorFormErrors = Partial<Record<ConnectorFormField, string>> & {
  runParameters?: RunParameterErrors;
  fixtureTypes?: FixtureTypeErrors;
};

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

function candidateConfigOf(
  form: ConnectorForm,
  lists: Record<string, unknown>,
): Record<string, unknown> {
  const timeoutMs = timeoutMsOf(form.timeoutSeconds);
  return {
    ...form.kept,
    ...lists,
    call: blockOf(form.callCode),
    ...(form.setupCode === null ? {} : { setup: blockOf(form.setupCode) }),
    ...(form.teardownCode === null ? {} : { teardown: blockOf(form.teardownCode) }),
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
  const runParameters = runParametersToSave({ state: form.runParameters });
  if (!runParameters.ok) errors.runParameters = runParameters.errors;
  const fixtureTypes = fixtureTypesToSave({
    state: form.fixtureTypes,
    runParameterNames: new Set(form.runParameters.rows.map((row) => row.name.trim())),
  });
  if (!fixtureTypes.ok) errors.fixtureTypes = fixtureTypes.errors;
  const parsed = connectorAgentConfigSchema.safeParse(
    candidateConfigOf(form, {
      ...(runParameters.ok ? runParameters.patch : {}),
      ...(fixtureTypes.ok ? fixtureTypes.patch : {}),
    }),
  );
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
    if (issue.path[0] === "fixtureTypes") {
      errors.fixtureTypes = withFixtureTypeIssue({ errors: errors.fixtureTypes, issue });
      continue;
    }
    const field = FIELD_BY_KEY[String(issue.path[0])] ?? "config";
    errors[field] ??= field === "timeoutMs" ? TIMEOUT_MESSAGE : issue.message;
  }
}

/** A config-level issue at `fixtureTypes`, such as a name a run parameter also declares. */
function withFixtureTypeIssue({
  errors,
  issue,
}: {
  errors: FixtureTypeErrors | undefined;
  issue: { path: readonly PropertyKey[]; message: string };
}): FixtureTypeErrors {
  const [, index] = issue.path;
  const current = errors ?? { rows: [] };
  if (typeof index !== "number") return { ...current, list: current.list ?? issue.message };
  const rows = [...current.rows];
  rows[index] ??= rowIssueMessage({ path: issue.path.slice(1), message: issue.message });
  return { ...current, rows };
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
  const { call, setup, teardown, secretNames, timeoutMs, runParameters, fixtureTypes, ...kept } =
    config;
  return {
    callCode: blockCode({ block: call }) ?? "",
    setupCode: blockCode({ block: setup }),
    teardownCode: blockCode({ block: teardown }),
    secretNames: Array.isArray(secretNames)
      ? secretNames.filter((secret): secret is string => typeof secret === "string")
      : [],
    timeoutSeconds: typeof timeoutMs === "number" ? String(timeoutMs / 1000) : "",
    runParameters: runParameterRowsFrom({ stored: runParameters }),
    fixtureTypes: fixtureTypeRowsFrom({ stored: fixtureTypes }),
    kept,
  };
}
