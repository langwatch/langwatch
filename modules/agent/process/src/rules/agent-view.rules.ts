import {
  agentInputSchemaOf,
  findLinkedWorkflowIds,
  inputSchemaFixtureTypes,
  inputSchemaParameters,
  type Agent,
  type AgentInputSchema,
  type AgentType,
  type AgentWithFields,
  type ConnectedAgentConfig,
  type ConnectedParameterDefinition,
  type ConnectorFixtureType,
  type InputSchemaDocument,
  type WorkflowAgentConfig,
  readConnectorFixtureTypes,
  registeredInputSchemaOf,
  workflowAgentFieldsSchema,
} from "@langwatch/agent-contract";
import {
  isFixtureValue,
  MAX_SCENARIO_PARAMETER_DEFINITIONS,
  scenarioParameterDefinitionSchema,
} from "@langwatch/scenario-contract";

type StoredAgent = { type?: AgentType | null; config: unknown };

/**
 * Every input an agent declares, as one schema (ADR-226): a connected agent's as its code
 * registered it, else its run parameters and a connector's fixture types. Runs still read those.
 * @see modules/agent/specs/agent-input-schema.feature
 */
export function readAgentInputSchema(agent: StoredAgent): InputSchemaDocument {
  if (agent.type !== "connected") return declaredInputSchema(agent);
  const registered = registeredInputSchemaOf(agent.config);
  return registered.registered ? registered.schema : declaredInputSchema(agent);
}

/** Today's declarations as one input schema, whatever the agent registered. */
function declaredInputSchema(agent: StoredAgent): AgentInputSchema {
  return agentInputSchemaOf({
    parameters: storedAgentParameters(agent),
    fixtureTypes: agent.type === "connector" ? readConnectorFixtureTypes(agent.config) : [],
  });
}

/** The run parameters an agent declares, read through its input schema. */
export function declaredAgentParameters(agent: StoredAgent): ConnectedParameterDefinition[] {
  return inputSchemaParameters(declaredInputSchema(agent));
}

/**
 * The run parameters as stored: a connected agent's from its code, as stored, an authored agent's
 * from `runParameters` in its config, read per entry: one this version cannot read (its config
 * holds only scalar defaults), a repeated name or a secret is dropped. Voice declares none.
 */
function storedAgentParameters(agent: StoredAgent): ConnectedParameterDefinition[] {
  if (agent.type === "voice" || !isRecord(agent.config)) return [];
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
    const { defaultValue, ...definition } = parsed.data;
    if (defaultValue !== undefined && isFixtureValue(defaultValue)) return [];
    names.add(definition.name);
    return [defaultValue === undefined ? definition : { ...definition, defaultValue }];
  });
  return readable.slice(0, MAX_SCENARIO_PARAMETER_DEFINITIONS);
}

/**
 * The fixture types a Scenario Connector declares, read through its input schema: an unreadable
 * entry, a repeated name or one its run parameters also declare is dropped. Other kinds have none.
 */
export function declaredAgentFixtureTypes(agent: StoredAgent): ConnectorFixtureType[] {
  return inputSchemaFixtureTypes(declaredInputSchema(agent));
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
