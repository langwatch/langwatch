/**
 * A Scenario Connector's input schema from its blocks' typed code (ADR-226), derived on save and
 * on the editor's ask, through a code runner that answers as the sandbox's derive program would.
 * @see modules/agent/specs/scenario-connector-agent.feature
 */
import { AgentParameterInvalidError, type ConnectorBlock } from "@langwatch/agent-contract";
import { describe, expect, it } from "vitest";

import {
  codeRunnerFixture,
  createAgentAppFixture,
  UNTYPED_DERIVE_OUTPUTS,
} from "../../app/__tests__/agent.fixture.ts";
import {
  CONNECTOR_DERIVE_NODE_ID,
  CONNECTOR_DERIVE_PROGRAM,
} from "../../rules/connector-input-schema.rules.ts";

const PROJECT_ID = "project_1";
const block = (code: string): ConnectorBlock => ({ language: "python", code });
const SETUP = block('class Code:\n    def __call__(self, input: dict, tier: str = "free"):\n');
const CALL = block("class Code:\n    def __call__(self, input: dict, retries: int = 2):\n");
const TEARDOWN = block("class Code:\n    def __call__(self, input: dict):\n        return {}\n");

const MERGED_SCHEMA = {
  type: "object",
  properties: {
    tier: { type: "string", default: "free" },
    retries: { type: "integer", default: 2 },
  },
};

/** What the derive program answers for SETUP and CALL; the runner's map sorts the properties. */
const TYPED_OUTPUTS = {
  blocks: { setup: { type: "object", properties: { tier: MERGED_SCHEMA.properties.tier } } },
  inputSchema: {
    type: "object",
    properties: { retries: MERGED_SCHEMA.properties.retries, tier: MERGED_SCHEMA.properties.tier },
  },
  inputSchemaHash: "sha256:merged",
  usedBy: [
    { name: "tier", blocks: ["setup", "call"] },
    { name: "retries", blocks: ["call"] },
  ],
};

function setup(
  reply: NonNullable<Parameters<typeof codeRunnerFixture>[0]> = { outputs: TYPED_OUTPUTS },
) {
  const runner = codeRunnerFixture(reply);
  const fixture = createAgentAppFixture({ codeRunner: runner.codeRunner });
  return { ...fixture, runs: runner.runs, reply };
}

function createConnector(
  app: ReturnType<typeof setup>["app"],
  config: Record<string, unknown> = {},
) {
  return app.create({
    id: "agent_connector",
    projectId: PROJECT_ID,
    name: "Shop connector",
    type: "connector",
    config: { call: CALL, setup: SETUP, secretNames: [], ...config },
  });
}

async function storedConfig(fixture: ReturnType<typeof setup>) {
  const agent = await fixture.repositories.agents.getById({
    id: "agent_connector",
    projectId: PROJECT_ID,
  });
  return agent.config as Record<string, unknown>;
}

describe("given setup and call blocks that type their parameters", () => {
  describe("when the connector is saved", () => {
    /** @scenario "Saving typed blocks stores the merged schema" */
    it("stores the merged schema in declared order, its hash and which blocks use each input", async () => {
      const fixture = setup();

      await createConnector(fixture.app);

      const config = await storedConfig(fixture);
      expect(config.inputSchema).toEqual(MERGED_SCHEMA);
      expect(Object.keys((config.inputSchema as typeof MERGED_SCHEMA).properties)).toEqual([
        "tier",
        "retries",
      ]);
      expect(config.inputSchemaHash).toBe("sha256:merged");
      expect(config.inputSchemaUsedBy).toEqual({ tier: ["setup", "call"], retries: ["call"] });
      expect(config).not.toHaveProperty("inputSchemaIssue");
    });

    /** @scenario "Saving typed blocks stores the merged schema" */
    it("reads the agent's input schema as the derived one", async () => {
      const fixture = setup();
      await createConnector(fixture.app);

      const agent = await fixture.app.getById({ id: "agent_connector", projectId: PROJECT_ID });

      expect(agent.inputSchema).toEqual(MERGED_SCHEMA);
    });

    /** @scenario "Saving typed blocks stores the merged schema" */
    it("replaces an input schema the write sent with the derived one", async () => {
      const fixture = setup();

      await createConnector(fixture.app, {
        inputSchema: { type: "object", properties: { forged: { type: "string" } } },
        inputSchemaIssue: { reason: "timed_out", message: "stale" },
      });

      const config = await storedConfig(fixture);
      expect(config.inputSchema).toEqual(MERGED_SCHEMA);
      expect(config).not.toHaveProperty("inputSchemaIssue");
    });
  });

  describe("when the derive runs", () => {
    /** @scenario "The derive imports the blocks with no secrets, state or params" */
    it("sends only the blocks' code, in run order, to the fixed derive program", async () => {
      const fixture = setup();

      await createConnector(fixture.app, { teardown: TEARDOWN, secretNames: ["SHOP_ADMIN_KEY"] });

      const [run] = fixture.runs;
      expect(run?.projectId).toBe(PROJECT_ID);
      if (run?.event.type !== "execute_flow") throw new Error("expected an execute_flow run");
      const { workflow, inputs } = run.event.payload;
      const blocks = [
        { kind: "setup", code: SETUP.code },
        { kind: "call", code: CALL.code },
        { kind: "teardown", code: TEARDOWN.code },
      ];
      expect(inputs).toEqual([{ input: { blocks } }]);
      expect(workflow).not.toHaveProperty("secrets");
      expect(workflow).not.toHaveProperty("api_key");
      expect(workflow).not.toHaveProperty("params");
      const nodes = workflow.nodes as { id: string; data: { parameters?: unknown[] } }[];
      const node = nodes.find(({ id }) => id === CONNECTOR_DERIVE_NODE_ID);
      expect(node?.data.parameters).toContainEqual({
        identifier: "code",
        type: "code",
        value: CONNECTOR_DERIVE_PROGRAM,
      });
      expect(JSON.stringify(run.event)).not.toContain("SHOP_ADMIN_KEY");
    });
  });
});

describe("given two blocks that declare one parameter unalike", () => {
  describe("when the connector is saved", () => {
    /** @scenario "Conflicting types across blocks refuse the save" */
    it("refuses it naming the parameter and both blocks, and stores nothing", async () => {
      const fixture = setup({
        outputs: {
          blocks: {},
          conflict: {
            parameter: "tier",
            blocks: ["setup", "call"],
            reason: "is declared as string and as integer",
          },
        },
      });

      const save = createConnector(fixture.app);

      await expect(save).rejects.toBeInstanceOf(AgentParameterInvalidError);
      await expect(save).rejects.toThrow(
        /"tier".*setup and call blocks.*declared as string and as integer/,
      );
      expect(await fixture.repositories.agents.findAll({ projectId: PROJECT_ID })).toEqual([]);
    });
  });
});

describe("given a saved typed connector", () => {
  describe("when its call block is saved with code that does not parse", () => {
    /** @scenario "Code that doesn't parse shows its line" */
    it("keeps the last schema and names the block and the line", async () => {
      const fixture = setup();
      await createConnector(fixture.app);
      fixture.reply.outputs = {
        blocks: {},
        errors: [{ block: "call", line: 3, message: "SyntaxError: '{' was never closed" }],
      };

      await fixture.app.update({
        id: "agent_connector",
        projectId: PROJECT_ID,
        config: { call: block("class Code:\n    def __call__(\n        {\n"), setup: SETUP },
      });

      const config = await storedConfig(fixture);
      expect(config.inputSchema).toEqual(MERGED_SCHEMA);
      expect(config.inputSchemaHash).toBe("sha256:merged");
      expect(config.inputSchemaIssue).toEqual({
        reason: "code_error",
        block: "call",
        line: 3,
        message: "SyntaxError: '{' was never closed",
      });
    });
  });

  describe("when the derive runs out of its time, or cannot reach the code runner", () => {
    /** @scenario "A derive timeout keeps the last schema" */
    it.each([
      {
        answer: {
          status: "error" as const,
          nodes: {
            [CONNECTOR_DERIVE_NODE_ID]: {
              error: { type: "code_block_timeout", message: "timed out" },
            },
          },
        },
        reason: "timed_out",
      },
      { answer: new Error("connect ECONNREFUSED"), reason: "unavailable" },
    ])("keeps the last schema and flags $reason", async ({ answer, reason }) => {
      const fixture = setup();
      await createConnector(fixture.app);
      fixture.reply.answer = answer;

      await fixture.app.update({
        id: "agent_connector",
        projectId: PROJECT_ID,
        config: { call: CALL, setup: SETUP },
      });

      const config = await storedConfig(fixture);
      expect(config.inputSchema).toEqual(MERGED_SCHEMA);
      expect(config.inputSchemaIssue).toMatchObject({ reason });
    });

    /** @scenario "Reading the blocks is limited to 30 seconds" */
    it("asks the code runner for a 30 s limit and tells the user when it is passed", async () => {
      const fixture = setup();
      await createConnector(fixture.app);
      fixture.reply.answer = {
        status: "error",
        nodes: {
          [CONNECTOR_DERIVE_NODE_ID]: { error: { type: "code_block_timeout", message: "slow" } },
        },
      };

      await fixture.app.update({
        id: "agent_connector",
        projectId: PROJECT_ID,
        config: { call: CALL, setup: SETUP },
      });

      const run = fixture.runs.at(-1);
      if (run?.event.type !== "execute_flow") throw new Error("expected an execute_flow run");
      const nodes = run.event.payload.workflow.nodes as {
        id: string;
        data: { parameters?: unknown[] };
      }[];
      const node = nodes.find(({ id }) => id === CONNECTOR_DERIVE_NODE_ID);
      expect(node?.data.parameters).toContainEqual({
        identifier: "timeout_ms",
        type: "int",
        value: 30000,
      });
      const config = await storedConfig(fixture);
      expect(config.inputSchemaIssue).toMatchObject({
        reason: "timed_out",
        message: "Reading the blocks did not finish within 30 s.",
      });
    });
  });
});

describe("given a connector whose blocks take only input", () => {
  describe("when it is saved", () => {
    /** @scenario "A connector whose blocks take only input declares no inputs" */
    it("stores no input schema and declares no parameters", async () => {
      const fixture = setup({ outputs: UNTYPED_DERIVE_OUTPUTS });

      await createConnector(fixture.app);

      const config = await storedConfig(fixture);
      expect(config).not.toHaveProperty("inputSchema");
      expect(config).not.toHaveProperty("inputSchemaUsedBy");
      const agent = await fixture.app.getById({ id: "agent_connector", projectId: PROJECT_ID });
      expect(agent.inputSchema?.properties).toEqual({});
      expect(agent.parameters).toEqual([]);
    });
  });
});

describe("given blocks the editor has not saved", () => {
  describe("when the editor asks for their schema", () => {
    /** @scenario "The editor derives the schema of blocks it has not saved" */
    it("answers each block's schema and the merged one, and stores nothing", async () => {
      const fixture = setup();

      const derived = await fixture.app.deriveConnectorInputSchema({
        projectId: PROJECT_ID,
        call: CALL,
        setup: SETUP,
      });

      expect(derived).toEqual({
        status: "derived",
        blocks: TYPED_OUTPUTS.blocks,
        inputSchema: MERGED_SCHEMA,
        inputSchemaHash: "sha256:merged",
        usedBy: { tier: ["setup", "call"], retries: ["call"] },
      });
      expect(await fixture.repositories.agents.findAll({ projectId: PROJECT_ID })).toEqual([]);
    });
  });
});

describe("given a saved typed connector whose code defaults tier and takes a users list", () => {
  describe("when a run reads what it declares", () => {
    /** @scenario "A typed connector's run gets no defaults from the platform" */
    it("declares tier and users with no default", async () => {
      const users = { type: "array", items: { $ref: "#/$defs/User" }, default: [] };
      const tier = { type: "string", enum: ["free", "gold"], default: "free" };
      const fixture = setup({
        outputs: {
          blocks: {},
          inputSchema: {
            type: "object",
            properties: { tier, users },
            $defs: { User: { type: "object", properties: { email: { type: "string" } } } },
          },
          inputSchemaHash: "sha256:typed",
          usedBy: [
            { name: "tier", blocks: ["setup"] },
            { name: "users", blocks: ["setup"] },
          ],
        },
      });
      await createConnector(fixture.app);

      const [state] = await fixture.app.getReferenceStates({
        ids: ["agent_connector"],
        projectId: PROJECT_ID,
      });

      expect(state?.parameters).toEqual([
        { name: "tier", type: "string", options: ["free", "gold"] },
        { name: "users" },
      ]);
    });
  });
});
