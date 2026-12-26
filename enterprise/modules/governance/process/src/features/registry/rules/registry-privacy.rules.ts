// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
/** What the registry shows of an agent in a closed personal project (ADR-272). */
import type { AgentRegistryEntry } from "@langwatch/enterprise-governance-contract";

/** Its name, owner, kind and status stay; what it does, and with what, is blank. */
export function withoutAgentDetails(entry: AgentRegistryEntry): AgentRegistryEntry {
  return {
    ...entry,
    description: null,
    labels: {},
    endpoints: [],
    model: null,
    instructions: null,
    // An agent's capabilities list its tools by name; its kind is the one that is no detail.
    capabilities: [entry.kind],
    tools: [],
  };
}

/** The same events, in order, without the details of agents in the closed projects. */
export function withoutClosedDetails<
  Event extends { agent: AgentRegistryEntry; tool: string | null },
>({ events, closed }: { events: readonly Event[]; closed: ReadonlySet<string> }): Event[] {
  return events.map((event) =>
    event.agent.project_id !== null && closed.has(event.agent.project_id)
      ? { ...event, tool: null, agent: withoutAgentDetails(event.agent) }
      : event,
  );
}
