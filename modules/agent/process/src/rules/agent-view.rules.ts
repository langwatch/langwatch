import {
  agentInputSchemaOf,
  findLinkedWorkflowIds,
  inputSchemaParameters,
  type Agent,
  type AgentInputSchema,
  type AgentType,
  type AgentWithFields,
  type ConnectedAgentConfig,
  type ConnectedParameterDefinition,
  type InputSchemaDocument,
  type RegisteredInputSchema,
  type WorkflowAgentConfig,
  paramValueSchema,
  registeredInputSchemaOf,
  workflowAgentFieldsSchema,
} from "@langwatch/agent-contract";
import {
  MAX_SCENARIO_PARAMETER_DEFINITIONS,
  scenarioParameterDefinitionSchema,
} from "@langwatch/scenario-contract";

type StoredAgent = { type?: AgentType | null; config: unknown };

/**
 * Every input an agent declares, as one schema (ADR-226): a connected agent's or a connector's
 * as its code declares it, else the run parameters its config declares.
 * @see modules/agent/specs/agent-input-schema.feature
 */
export function readAgentInputSchema(agent: StoredAgent): InputSchemaDocument {
  const fromCode = codeInputSchemaOf(agent);
  return fromCode.registered ? fromCode.schema : declaredInputSchema(agent);
}

/** What the SDK registered, or what a connector's blocks derived on save. */
function codeInputSchemaOf(agent: StoredAgent): RegisteredInputSchema {
  if (agent.type !== "connected" && agent.type !== "connector") return { registered: false };
  return registeredInputSchemaOf(agent.config);
}

/**
 * A typed connector's inputs: names, types, options, required and the defaults its code holds. A
 * model, object or list input is untyped and takes any JSON (ADR-230); its default is kept.
 */
function typedConnectorParameters(schema: InputSchemaDocument): ConnectedParameterDefinition[] {
  const required = new Set(schema.required ?? []);
  return Object.entries(schema.properties).map(([name, node]) => ({
    name,
    ...(isParameterType(node.type) ? { type: node.type } : {}),
    ...(typeof node.description === "string" ? { description: node.description } : {}),
    ...codeDefaultOf(node.default),
    ...(Array.isArray(node.enum) ? { options: node.enum.filter(isScalar) } : {}),
    ...(required.has(name) ? { required: true } : {}),
  }));
}

function codeDefaultOf(value: unknown): Pick<ConnectedParameterDefinition, "defaultValue"> {
  if (value === undefined) return {};
  const parsed = paramValueSchema.safeParse(value);
  return parsed.success ? { defaultValue: parsed.data } : {};
}

function isParameterType(type: unknown): type is "string" | "number" | "boolean" {
  return type === "string" || type === "number" || type === "boolean";
}

function isScalar(value: unknown): value is string | number | boolean {
  return typeof value === "string" || typeof value === "number" || typeof value === "boolean";
}

/** The run parameters an agent declares in its config as one input schema. */
function declaredInputSchema(agent: StoredAgent): AgentInputSchema {
  return agentInputSchemaOf({ parameters: storedAgentParameters(agent) });
}

/**
 * The run parameters as the agent view shows them, a typed connector's with its code defaults,
 * so a run dialog can show, read-only, what the code would use.
 */
export function shownAgentParameters(agent: StoredAgent): ConnectedParameterDefinition[] {
  if (agent.type === "connector") {
    const fromCode = codeInputSchemaOf(agent);
    return fromCode.registered ? typedConnectorParameters(fromCode.schema) : [];
  }
  return inputSchemaParameters(declaredInputSchema(agent));
}

/**
 * The run parameters as a run reads them: a typed connector's carry no default, since only its
 * block's code fills what a scenario leaves out (ADR-226).
 */
export function declaredAgentParameters(agent: StoredAgent): ConnectedParameterDefinition[] {
  const shown = shownAgentParameters(agent);
  if (agent.type !== "connector") return shown;
  return shown.map(({ defaultValue: _codeDefault, ...definition }) => definition);
}

/**
 * The run parameters as stored: a connected agent's from its code, an authored agent's from its
 * config's `runParameters` per entry, dropping an unreadable one, a repeated name or a secret. An
 * object or list default is kept. Voice and a connector declare none here.
 */
function storedAgentParameters(agent: StoredAgent): ConnectedParameterDefinition[] {
  if (agent.type === "voice" || agent.type === "connector" || !isRecord(agent.config)) return [];
  if (agent.type === "connected") {
    const { parameters } = agent.config as Partial<ConnectedAgentConfig>;
    return Array.isArray(parameters) ? parameters : [];
  }
  const declared = agent.config.runParameters;
  if (!Array.isArray(declared)) return [];
  const names = new Set<string>();
  const readable = declared.flatMap((entry: unknown): ConnectedParameterDefinition[] => {
    const parsed = scenarioParameterDefinitionSchema.safeParse(entry);
    if (!parsed.success || parsed.data.secret === true || names.has(parsed.data.name)) return [];
    names.add(parsed.data.name);
    return [parsed.data];
  });
  return readable.slice(0, MAX_SCENARIO_PARAMETER_DEFINITIONS);
}

/**
 * An edited authored agent keeps the run parameters it declared when the write leaves them out,
 * so an editor that does not show them never drops them; an empty list clears them.
 */
export function runParametersKeepingStored<Config extends object>({
  stored,
  incoming,
}: {
  stored: unknown;
  incoming: Config;
}): Config {
  if ("runParameters" in incoming && incoming.runParameters !== undefined) return incoming;
  if (!isRecord(stored) || stored.runParameters === undefined) return incoming;
  return { ...incoming, runParameters: stored.runParameters };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The agent with its workflow's input and output fields folded in, where it has one. */
export function agentWithResolvedFields(agent: Agent): AgentWithFields {
  if (agent.type !== "workflow") {
    return {
      ...agent,
      inputFields: "inputs" in agent.config ? (agent.config.inputs ?? []) : [],
      outputFields: "outputs" in agent.config ? (agent.config.outputs ?? []) : [],
      fieldsResolved: true,
    };
  }

  const [workflowId] = findLinkedWorkflowIds(agent);
  const stored = workflowAgentFieldsSchema.safeParse(
    (agent.config as WorkflowAgentConfig).workflowFields,
  ).data;
  if (workflowId && stored) {
    const { inputFields, outputFields, fieldsResolved } = stored;
    return { ...agent, inputFields, outputFields, fieldsResolved };
  }

  return {
    ...agent,
    inputFields: [],
    outputFields: [],
    fieldsResolved: false,
  };
}

/** An edited workflow agent's config keeps the fields workflow recorded while its graph stays. */
export function workflowFieldsKeepingStored({
  stored,
  incoming,
}: {
  stored: WorkflowAgentConfig;
  incoming: WorkflowAgentConfig;
}): WorkflowAgentConfig {
  const { workflowFields: _ignored, ...config } = incoming;
  return stored.workflow_id === incoming.workflow_id && stored.workflowFields
    ? { ...config, workflowFields: stored.workflowFields }
    : config;
}
