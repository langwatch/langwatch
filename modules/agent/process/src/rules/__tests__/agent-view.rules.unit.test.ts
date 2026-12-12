/**
 * @see specs/experiments-v3/workflow-agent-target-fields.feature
 * @see specs/scenarios/scenario-run-parameters.feature
 * @see modules/agent/specs/scenario-connector-agent.feature
 */
import { resolveRunParameters } from "@langwatch/scenario-contract";
import { describe, expect, it } from "vitest";

import { agentFixture } from "../../app/__tests__/agent.fixture.ts";
import {
  agentWithResolvedFields,
  declaredAgentParameters,
  runParametersKeepingStored,
  shownAgentParameters,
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

const HTTP_URL = "https://agent.test/chat";

const CALL_BLOCK = {
  language: "python",
  code: "def execute(input):\n    return {'reply': 'hi'}\n",
} as const;

describe("declaredAgentParameters", () => {
  describe("given a Scenario Connector whose stored config holds run parameters", () => {
    /** @scenario "A Scenario Connector declares no run parameters in its config" */
    it("declares none", () => {
      expect(
        declaredAgentParameters({
          type: "connector",
          config: { call: CALL_BLOCK, secretNames: [], runParameters: [WORLD] },
        }),
      ).toEqual([]);
    });
  });

  describe("given each authored agent type declaring world", () => {
    /** @scenario "Every authored agent type but voice reads its declared parameters from its config" */
    it.each([
      { type: "http", config: { url: HTTP_URL, runParameters: [WORLD] } },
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
          type: "http",
          config: {
            url: HTTP_URL,
            runParameters: [{ name: "not a name" }, { name: "world", defaultValue: "busy" }],
          },
        }),
      ).toEqual([{ name: "world", defaultValue: "busy" }]);
    });
  });

  describe("given a stored entry whose default is an object or a list", () => {
    /** @scenario "An authored agent's stored object default is declared with it" */
    it.each([
      { shape: "a list", defaultValue: [{ name: "Anna" }] },
      { shape: "an object", defaultValue: { name: "Acme" } },
    ])("declares the entry holding $shape with its default", ({ defaultValue }) => {
      expect(
        declaredAgentParameters({
          type: "http",
          config: {
            url: HTTP_URL,
            runParameters: [{ name: "customers", defaultValue }, WORLD],
          },
        }),
      ).toEqual([{ name: "customers", defaultValue }, WORLD]);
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
          type: "http",
          config: { url: HTTP_URL, runParameters: {} },
        }),
      ).toEqual([]);
    });
  });
});

describe("given a typed connector whose code defaults tier and leaves region open", () => {
  const typedConnector = {
    type: "connector",
    config: {
      call: CALL_BLOCK,
      secretNames: [],
      inputSchema: {
        type: "object",
        properties: {
          tier: { type: "string", enum: ["free", "gold"], default: "free" },
          region: { type: "string" },
        },
        required: ["region"],
      },
    },
  } as const;

  describe("when the agent view reads its parameters", () => {
    /** @scenario "The agent view shows a typed connector's code defaults" */
    it("shows tier with its options and code default, and region required with none", () => {
      expect(shownAgentParameters(typedConnector)).toEqual([
        { name: "tier", type: "string", defaultValue: "free", options: ["free", "gold"] },
        { name: "region", type: "string", required: true },
      ]);
    });
  });

  describe("when a run reads its parameters", () => {
    it("declares tier with its options but no default", () => {
      expect(declaredAgentParameters(typedConnector)).toEqual([
        { name: "tier", type: "string", options: ["free", "gold"] },
        { name: "region", type: "string", required: true },
      ]);
    });
  });
});

describe("given a typed connector whose code takes a model with a default", () => {
  it("shows the model untyped with its JSON default, and a run reads it with none", () => {
    const customer = { name: "Anna", tier: "gold" };
    const connector = {
      type: "connector",
      config: {
        call: CALL_BLOCK,
        secretNames: [],
        inputSchema: {
          type: "object",
          properties: { customer: { $ref: "#/$defs/Customer", default: customer } },
          $defs: { Customer: { type: "object", properties: { name: { type: "string" } } } },
        },
      },
    } as const;

    expect(shownAgentParameters(connector)).toEqual([{ name: "customer", defaultValue: customer }]);
    expect(declaredAgentParameters(connector)).toEqual([{ name: "customer" }]);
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

describe("given a connector config stored with fixture types", () => {
  /** @scenario "A connector config declares no run parameters or fixture types" */
  it("declares no parameter for the stored types", () => {
    const config = {
      call: CALL_BLOCK,
      fixtureTypes: [{ name: "users", list: true, schema: { type: "object" } }],
    };

    expect(declaredAgentParameters({ type: "connector", config })).toEqual([]);
  });
});

describe("given a connector stored with a users fixture type and a scenario users default", () => {
  /** @scenario "A connector's stored fixture types shape no run" */
  it("resolves the users exactly as the scenario set them, with no role filled", async () => {
    const config = {
      call: CALL_BLOCK,
      fixtureTypes: [
        {
          name: "users",
          list: true,
          schema: {
            type: "object",
            properties: { role: { type: "string", default: "MEMBER" }, email: { type: "string" } },
            required: ["email"],
          },
        },
      ],
    };
    const users = [{ name: "Anna" }];
    const scenario = {
      id: "scenario_1",
      name: "Refund",
      version: 1,
      situation: "A customer asks for a refund",
      criteria: [],
      parameters: [{ name: "users", defaultValue: users }],
    };

    const resolved = await resolveRunParameters({
      scenarios: [scenario],
      targetDefinitions: declaredAgentParameters({ type: "connector", config }),
    });

    expect(resolved.get("scenario_1")?.parameters).toEqual({ users });
  });
});
