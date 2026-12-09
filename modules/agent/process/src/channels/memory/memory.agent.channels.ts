import type { BoundApis } from "@langwatch/process";
import { WorkflowApi } from "@langwatch/workflow-contract";

import type { AgentChannels } from "../agent.channels.ts";
import { MemoryConnectedAgentRelayChannel } from "./memory.connected-agent-relay.channel.ts";

/**
 * The relay's messages heard inside one process. The code runner is bound, not a peer (record §5),
 * so workflow may keep depending on agent.
 */
export class MemoryAgentChannels {
  static readonly requires = [] as const;
  static readonly binds = { codeRunner: WorkflowApi } as const;

  static create({ bound }: { bound: BoundApis<typeof MemoryAgentChannels.binds> }): AgentChannels {
    return { relay: MemoryConnectedAgentRelayChannel.create(), codeRunner: bound.codeRunner };
  }
}
