/**
 * Which of a capped suite run's targets hold a run's slot until its teardown reported.
 * Spec: modules/suite/specs/suite-run-max-parallel.feature
 */
import type { AgentOverview } from "@langwatch/agent-contract";
import type { SuiteTarget } from "@langwatch/suite-contract";
import { describe, expect, it } from "vitest";

import { SuiteRunTeardownService } from "../suite-run-teardown.service.ts";

const BLOCK = { language: "python", code: "def execute(input):\n    return {}\n" } as const;

/** What every agent read back carries, whatever its type. */
const OVERVIEW = {
  projectId: "project_1",
  name: "Agent",
  workflowId: null,
  copiedFromAgentId: null,
  environment: null,
  ownerUserId: null,
  hostLabel: null,
  identityKey: null,
  lastSeenAt: null,
  archivedAt: null,
  createdAt: new Date(0),
  updatedAt: new Date(0),
  inputFields: [],
  outputFields: [],
  fieldsResolved: true,
  parameters: [],
  owner: null,
  status: "offline" as const,
  instances: [],
  selectable: true,
  notSelectableReason: null,
};

function connectedWithTeardown(id: string): AgentOverview {
  return {
    ...OVERVIEW,
    id,
    type: "connected",
    config: {
      parameters: [],
      sdk: { name: "langwatch", version: "1.0.0", language: "python" },
      hooks: { setup: true, teardown: true },
    },
  };
}

function connector(id: string, withTeardown: boolean): AgentOverview {
  return {
    ...OVERVIEW,
    id,
    type: "connector",
    config: { call: BLOCK, secretNames: [], ...(withTeardown ? { teardown: BLOCK } : {}) },
  };
}

/** An agent directory that answers from a fixed list, refuses unknown ids and records each read. */
function agentDirectory(agents: AgentOverview[]) {
  const reads: string[] = [];
  return {
    reads,
    agents: {
      getById: async ({ id }: { id: string; projectId: string }): Promise<AgentOverview> => {
        reads.push(id);
        const agent = agents.find((candidate) => candidate.id === id);
        if (!agent) throw new Error(`Agent ${id} not found`);
        return agent;
      },
    },
  };
}

function target(type: SuiteTarget["type"], referenceId: string): SuiteTarget {
  return { type, referenceId };
}

describe("SuiteRunTeardownService", () => {
  describe("given connected and connector targets", () => {
    /** @scenario "A run holds its slot until its teardown reported" */
    it("names only the targets whose agent declares a teardown", async () => {
      const directory = agentDirectory([
        connectedWithTeardown("agent_connected"),
        connector("agent_connector_teardown", true),
        connector("agent_connector_plain", false),
      ]);
      const service = SuiteRunTeardownService.create(directory.agents);

      const declared = await service.resolve({
        projectId: "project_1",
        targets: [
          target("connected", "agent_connected"),
          target("connector", "agent_connector_teardown"),
          target("connector", "agent_connector_plain"),
        ],
      });

      expect([...declared].toSorted()).toEqual(["agent_connected", "agent_connector_teardown"]);
    });
  });

  describe("given targets that are not connected or connector agents", () => {
    /** @scenario "A run holds its slot until its teardown reported" */
    it("reads no agent for them and names none", async () => {
      const directory = agentDirectory([]);
      const service = SuiteRunTeardownService.create(directory.agents);

      const declared = await service.resolve({
        projectId: "project_1",
        targets: [target("http", "agent_http"), target("prompt", "prompt_1")],
      });

      expect(declared.size).toBe(0);
      expect(directory.reads).toEqual([]);
    });
  });

  describe("given the same agent targeted twice", () => {
    /** @scenario "A run holds its slot until its teardown reported" */
    it("reads it once", async () => {
      const directory = agentDirectory([connector("agent_connector", true)]);
      const service = SuiteRunTeardownService.create(directory.agents);

      const declared = await service.resolve({
        projectId: "project_1",
        targets: [target("connector", "agent_connector"), target("connector", "agent_connector")],
      });

      expect(directory.reads).toEqual(["agent_connector"]);
      expect([...declared]).toEqual(["agent_connector"]);
    });
  });

  describe("given an agent that cannot be read", () => {
    /** @scenario "A run holds its slot until its teardown reported" */
    it("counts it as declaring no teardown and still names the others", async () => {
      const directory = agentDirectory([connector("agent_connector", true)]);
      const service = SuiteRunTeardownService.create(directory.agents);

      const declared = await service.resolve({
        projectId: "project_1",
        targets: [target("connected", "agent_gone"), target("connector", "agent_connector")],
      });

      expect([...declared]).toEqual(["agent_connector"]);
    });
  });
});
