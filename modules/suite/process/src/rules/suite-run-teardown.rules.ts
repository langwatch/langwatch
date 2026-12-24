import type { Agent } from "@langwatch/agent-contract";

/**
 * Whether runs against this agent call a teardown hook: a connected agent's own (ADR-180), or a
 * connector agent's teardown block (ADR-194).
 */
export function agentDeclaresTeardown(agent: Agent): boolean {
  if (agent.type === "connected") return agent.config.hooks?.teardown === true;
  if (agent.type === "connector") return agent.config.teardown !== undefined;
  return false;
}
