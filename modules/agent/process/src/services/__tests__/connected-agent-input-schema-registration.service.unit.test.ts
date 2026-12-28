/**
 * @see modules/agent/specs/agent-input-schema.feature
 */
import {
  type ConnectedAgentConfig,
  INPUT_SCHEMA_MAX_BYTES,
  PROTOCOL_VERSION,
  type RegisterFrame,
} from "@langwatch/agent-contract";
import { describe, expect, it } from "vitest";

import { MemoryConnectedAgentRelayChannel } from "../../channels/memory/memory.connected-agent-relay.channel.ts";
import { MemoryAgentRepository } from "../../repositories/memory/memory.agent.repository.ts";
import { MemoryConnectedAgentStateRepository } from "../../repositories/memory/memory.connected-agent-state.repository.ts";
import { AgentService } from "../agent.service.ts";
import { ConnectedAgentRegistrationService } from "../connected-agent-registration.service.ts";
import { ConnectedAgentRuntimeService } from "../connected-agent-runtime.service.ts";

const INPUT_SCHEMA = {
  type: "object",
  properties: { users: { type: "array", items: { $ref: "#/$defs/User" } } },
  $defs: { User: { type: "object", properties: { tier: { type: "string", default: "gold" } } } },
};
const INPUT_SCHEMA_HASH = `sha256:${"a".repeat(64)}`;

function frameWith(agent: Partial<RegisterFrame["agents"][number]>): RegisterFrame {
  return {
    type: "register",
    protocol: PROTOCOL_VERSION,
    sdk: { name: "langwatch", version: "1", language: "python" },
    instance: {
      id: "instance",
      hostname: "laptop",
      username: "dev",
      pid: 1,
      startedAt: "2026-12-07T00:00:00Z",
      inFlightCallIds: [],
    },
    agents: [
      {
        name: "support",
        environment: "development",
        parameters: { type: "object", properties: { region: { type: "string" } } },
        ...agent,
      },
    ],
  };
}

function fixture() {
  const agents = AgentService.create(MemoryAgentRepository.create());
  const runtime = ConnectedAgentRuntimeService.create({
    state: MemoryConnectedAgentStateRepository.create(),
    relay: MemoryConnectedAgentRelayChannel.create(),
    podId: "pod-a",
  });
  const registration = ConnectedAgentRegistrationService.create({
    runtime,
    agents,
    publicBaseUrl: "https://example.test",
    now: () => Date.now(),
  });
  const register = (frame: RegisterFrame) =>
    registration.registerInstance({
      frame,
      resolved: {
        principalId: "alice",
        userId: "alice",
        project: { id: "project", slug: "project" },
      },
      heartbeatIntervalMs: 1000,
    });
  const storedConfig = async () => {
    const [row] = await agents.getAll({ projectId: "project" });
    return row?.config as ConnectedAgentConfig | undefined;
  };
  return { agents, register, storedConfig };
}

describe("registering a connected agent's input schema", () => {
  describe("given a frame whose agent carries an input schema with $defs and its hash", () => {
    /** @scenario "Register stores the input schema and its hash as the SDK sent them" */
    it("stores both on the agent's config unchanged", async () => {
      const { register, storedConfig } = fixture();

      await register(frameWith({ inputSchema: INPUT_SCHEMA, inputSchemaHash: INPUT_SCHEMA_HASH }));

      const config = await storedConfig();
      expect(config?.inputSchema).toEqual(INPUT_SCHEMA);
      expect(config?.inputSchemaHash).toBe(INPUT_SCHEMA_HASH);
    });
  });

  describe("given a frame whose agent carries no input schema", () => {
    /** @scenario "An SDK that sends no input schema registers as before" */
    it("stores no input schema and the parameters as before", async () => {
      const { register, storedConfig } = fixture();

      await register(frameWith({}));

      const config = await storedConfig();
      expect(config?.inputSchema).toBeUndefined();
      expect(config?.inputSchemaHash).toBeUndefined();
      expect(config?.parameters).toEqual([{ name: "region", type: "string" }]);
    });
  });

  describe("given a frame whose agent's input schema is over 64 KiB", () => {
    /** @scenario "Register refuses an input schema over 64 KiB" */
    it("refuses the frame as parameters_invalid and writes no agent", async () => {
      const { agents, register } = fixture();
      const oversized = {
        type: "object",
        properties: {
          notes: { type: "string", description: "x".repeat(INPUT_SCHEMA_MAX_BYTES) },
        },
      };

      await expect(register(frameWith({ inputSchema: oversized }))).rejects.toMatchObject({
        meta: { reason: "parameters_invalid" },
      });
      expect(await agents.getAll({ projectId: "project" })).toEqual([]);
    });
  });
});
