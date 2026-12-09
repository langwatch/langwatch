import type { WorkflowApi } from "@langwatch/workflow-contract";

import type { ConnectedAgentRelayChannel } from "./connected-agent-relay.channel.ts";

/** Runs a Scenario Connector's derive program in the code runner, which workflow owns. */
export type ConnectorCodeRunnerChannel = Pick<WorkflowApi, "executeStudioEventSync">;

/** Every channel agent holds, as the container hands them to the module class. */
export interface AgentChannels {
  readonly relay: ConnectedAgentRelayChannel;
  readonly codeRunner: ConnectorCodeRunnerChannel;
}
