/**
 * @see specs/experiments-v3/workflow-agent-target-fields.feature
 * @see specs/scenarios/scenario-run-parameters.feature
 * @see modules/agent/specs/scenario-connector-agent.feature
 */
import { describe, expect, it } from "vitest";

import { agentFixture } from "../../app/__tests__/agent.fixture.ts";
import {
  agentWithResolvedFields,
  declaredAgentFixtureTypes,
  declaredAgentParameters,
  runParametersKeepingStored,
} from "../agent-view.rules.ts";

describe("given a code agent whose config declares its own fields", () => {
  describe("when the agent is read", () => {
    /** @scenario "A code agent keeps reporting the fields saved on its own config" */
    it("reports the fields off the config, resolved, with no graph consulted", () => {
      const agent = agentFixture({
        type: "code",
        config: {
          name: "scorer",
          inputs: [{ identifier: "text", type: "str" }],
          outputs: [{ identifier: "answer", type: "str" }],
          parameters: [{ identifier: "code", type: "code", value: "pass" }],
        },
      });

      const read = agentWithResolvedFields(agent);

      expect(read.inputFields).toEqual([{ identifier: "text", type: "str" }]);
      expect(read.outputFields).toEqual([{ identifier: "answer", type: "str" }]);
      expect(read.fieldsResolved).toBe(true);
    });
  });
});

const WORLD = {
  name: "world",
  description: "Which project state the run starts from",
  defaultValue: "no-recent-traces",
  options: ["no-recent-traces", "busy-project"],
};

const CALL_BLOCK = {
  language: "python",
  code: "def execute(input):\n    return {'reply': 'hi'}\n",
} as const;

describe("declaredAgentParameters", () => {
  describe("given a Scenario Connector whose config declares world", () => {
    /** @scenario "A Scenario Connector declares run parameters in its config" */
    it("reads world with its options and its default", () => {
      const agent = agentFixture({
        type: "connector",
        config: { call: CALL_BLOCK, secretNames: [], runParameters: [WORLD] },
      });

      expect(declaredAgentParameters(agent)).toEqual([WORLD]);
    });
  });

  describe("given each authored agent type declaring world", () => {
    /** @scenario "Every authored agent type but voice reads its declared parameters from its config" */
    it.each([
      { type: "http", config: { url: "https://agent.test/chat", runParameters: [WORLD] } },
      {
        type: "code",
        config: {
          parameters: [{ identifier: "code", type: "code", value: "pass" }],
          runParameters: [WORLD],
        },
      },
      { type: "workflow", config: { workflow_id: "workflow_1", runParameters: [WORLD] } },
      { type: "signature", config: { prompt: "Help the user", runParameters: [WORLD] } },
    ] as const)("reads world off a $type agent's config", ({ type, config }) => {
      expect(declaredAgentParameters({ type, config })).toEqual([WORLD]);
    });

    it("reads none off a voice agent", () => {
      expect(
        declaredAgentParameters({
          type: "voice",
          config: { transport: "elevenlabs_convai", agentId: "el_1", runParameters: [WORLD] },
        }),
      ).toEqual([]);
    });
  });

  describe("given a connected agent", () => {
    /** @scenario "A connected agent keeps declaring its parameters from its code" */
    it("reads the parameters its code declared and nothing from runParameters", () => {
      expect(
        declaredAgentParameters({
          type: "connected",
          config: {
            parameters: [{ name: "model", type: "string", defaultValue: "gpt-5" }],
            runParameters: [WORLD],
          },
        }),
      ).toEqual([{ name: "model", type: "string", defaultValue: "gpt-5" }]);
    });
  });

  describe("given a stored list with one entry this version does not understand", () => {
    /** @scenario "A stored declaration the platform cannot read hides only that entry" */
    it("drops that entry and keeps the rest", () => {
      expect(
        declaredAgentParameters({
          type: "connector",
          config: {
            call: CALL_BLOCK,
            runParameters: [{ name: "not a name" }, { name: "world", defaultValue: "busy" }],
          },
        }),
      ).toEqual([{ name: "world", defaultValue: "busy" }]);
    });
  });

  describe("given a stored entry whose default is a fixture", () => {
    /** @scenario "An authored agent's stored fixture default hides only that entry" */
    it.each([
      { shape: "an entity list", defaultValue: [{ name: "Anna" }] },
      { shape: "a single entity", defaultValue: { name: "Acme" } },
    ])("drops the entry holding $shape and keeps the rest", ({ defaultValue }) => {
      expect(
        declaredAgentParameters({
          type: "connector",
          config: {
            call: CALL_BLOCK,
            runParameters: [{ name: "customers", defaultValue }, WORLD],
          },
        }),
      ).toEqual([WORLD]);
    });
  });

  describe("given a connected agent declaring past the scenario's limits", () => {
    /** @scenario "A connected agent's stored declarations are read as stored" */
    it("still declares a parameter with a 501 character description", () => {
      const model = { name: "model", description: "d".repeat(501) };

      const declared = declaredAgentParameters({
        type: "connected",
        config: { parameters: [model] },
      });

      expect(declared).toEqual([model]);
    });
  });

  describe("given a stored value that is not a list", () => {
    it("declares none", () => {
      expect(
        declaredAgentParameters({
          type: "connector",
          config: { call: CALL_BLOCK, runParameters: {} },
        }),
      ).toEqual([]);
    });
  });
});

describe("runParametersKeepingStored", () => {
  const stored = { call: CALL_BLOCK, secretNames: [], runParameters: [WORLD] };

  describe("given an edit that leaves the run parameters out", () => {
    /** @scenario "An edit that leaves the declared parameters out keeps them" */
    it("keeps the stored declarations", () => {
      const incoming = { call: CALL_BLOCK, secretNames: ["SHOP_KEY"] };

      expect(runParametersKeepingStored({ stored, incoming })).toEqual({
        ...incoming,
        runParameters: [WORLD],
      });
    });
  });

  describe("given an edit with an empty list", () => {
    /** @scenario "An edit with an empty list clears the declared parameters" */
    it("clears them", () => {
      const incoming = { call: CALL_BLOCK, secretNames: [], runParameters: [] };

      expect(runParametersKeepingStored({ stored, incoming })).toEqual(incoming);
    });
  });
});

describe("declaredAgentFixtureTypes", () => {
  const users = {
    name: "users",
    list: true,
    schema: { type: "object", properties: { role: { type: "string", default: "MEMBER" } } },
  };

  describe("given a stored connector config with readable, unreadable, repeated and clashing types", () => {
    /** @scenario "A connector's declared fixture types are read per entry" */
    it("returns only the readable one", () => {
      const config = {
        call: { language: "python", code: "def execute(input):\n    return {}\n" },
        runParameters: [{ name: "world" }],
        fixtureTypes: [
          users,
          { name: "broken", list: "yes", schema: { type: "object" } },
          { ...users, description: "a second users" },
          { name: "world", list: false, schema: { type: "object" } },
        ],
      };

      expect(declaredAgentFixtureTypes({ type: "connector", config })).toEqual([users]);
    });
  });

  describe("given an agent that is not a connector", () => {
    /** @scenario "A connector's declared fixture types are read per entry" */
    it("declares none, whatever its config holds", () => {
      expect(
        declaredAgentFixtureTypes({ type: "code", config: { fixtureTypes: [users] } }),
      ).toEqual([]);
    });
  });
});
