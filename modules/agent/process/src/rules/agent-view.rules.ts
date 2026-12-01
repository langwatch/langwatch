import {
  findLinkedWorkflowIds,
  type Agent,
  type AgentType,
  type AgentWithFields,
  type WorkflowAgentConfig,
  workflowAgentFieldsSchema,
} from "@langwatch/agent-contract";
import {
  parseScenarioParameterDefinitions,
  type ScenarioParameterDefinition,
} from "@langwatch/scenario-contract";

/**
 * The run parameters an agent declares: a connected agent's from its code, an authored agent's
 * from `runParameters` in its config. Read tolerantly, as a scenario's own are: a stored list this
 * version does not understand declares none. Voice agents declare none.
 */
export function declaredAgentParameters(agent: {
  type?: AgentType | null;
  config: unknown;
}): ScenarioParameterDefinition[] {
  if (agent.type === "voice" || !isRecord(agent.config)) return [];
  const declared =
    agent.type === "connected" ? agent.config.parameters : agent.config.runParameters;
  return parseScenarioParameterDefinitions(declared).filter(
    (definition) => definition.secret !== true,
  );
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
