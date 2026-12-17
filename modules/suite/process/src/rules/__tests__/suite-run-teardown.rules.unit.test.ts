/**
 * Which agents make a capped suite run hold a run's slot until its teardown reported.
 * Spec: modules/suite/specs/suite-run-max-parallel.feature
 */
import type { Agent } from "@langwatch/agent-contract";
import { describe, expect, it } from "vitest";

import { agentDeclaresTeardown } from "../suite-run-teardown.rules.ts";

const BLOCK = { language: "python", code: "def execute(input):\n    return {}\n" } as const;

const RECORD = {
  id: "agent_1",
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
};

const SDK = { name: "langwatch", version: "1.0.0", language: "python" };

function connected(hooks?: { setup: boolean; teardown: boolean }): Agent {
  return {
    ...RECORD,
    type: "connected",
    config: { parameters: [], sdk: SDK, ...(hooks ? { hooks } : {}) },
  };
}

function connector(withTeardown: boolean): Agent {
  return {
    ...RECORD,
    type: "connector",
    config: { call: BLOCK, secretNames: [], ...(withTeardown ? { teardown: BLOCK } : {}) },
  };
}

describe("agentDeclaresTeardown", () => {
  describe("given a connected agent", () => {
    /** @scenario "A run holds its slot until its teardown reported" */
    it("declares one only when its SDK declared the teardown hook", () => {
      expect(agentDeclaresTeardown(connected({ setup: false, teardown: true }))).toBe(true);
      expect(agentDeclaresTeardown(connected({ setup: true, teardown: false }))).toBe(false);
      expect(agentDeclaresTeardown(connected())).toBe(false);
    });
  });

  describe("given a connector agent", () => {
    /** @scenario "A run holds its slot until its teardown reported" */
    it("declares one only when it carries a teardown block", () => {
      expect(agentDeclaresTeardown(connector(true))).toBe(true);
      expect(agentDeclaresTeardown(connector(false))).toBe(false);
    });
  });

  describe("given any other agent", () => {
    /** @scenario "A run holds its slot until its teardown reported" */
    it("declares none", () => {
      const http: Agent = {
        ...RECORD,
        type: "http",
        config: { url: "https://agent.test/chat", method: "POST" },
      };

      expect(agentDeclaresTeardown(http)).toBe(false);
    });
  });
});
