import type { BoundApis } from "@langwatch/process";
import type { RedisConnection } from "@langwatch/redis-client";
import { WorkflowApi } from "@langwatch/workflow-contract";

import type { AgentChannels } from "../agent.channels.ts";
import { RedisConnectedAgentRelayChannel } from "./redis.connected-agent-relay.channel.ts";

/**
 * The relay's messages over Redis pub/sub, across every app replica. The code runner is bound, not
 * a peer (record §5), so workflow may keep depending on agent.
 */
export class RedisAgentChannels {
  static readonly requires = ["redis"] as const;
  static readonly binds = { codeRunner: WorkflowApi } as const;

  static create({
    redis,
    bound,
  }: {
    redis: RedisConnection;
    bound: BoundApis<typeof RedisAgentChannels.binds>;
  }): AgentChannels {
    return { relay: RedisConnectedAgentRelayChannel.create(redis), codeRunner: bound.codeRunner };
  }
}
