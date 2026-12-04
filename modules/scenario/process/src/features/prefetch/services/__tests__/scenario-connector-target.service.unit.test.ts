/**
 * What a connector agent's run carries to its child (ADR-194): the blocks, only the named secrets,
 * or the refusal every block fails with.
 * @vitest-environment node
 * @see modules/scenario/specs/scenario-run-hooks.feature
 */
import { AgentNotFoundError, type Agent, type AgentApi } from "@langwatch/agent-contract";
import { type FeatureFlagApi, SCENARIO_CONNECTOR_FLAG_KEY } from "@langwatch/feature-flag-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import type { SecretApi } from "@langwatch/secret-contract";
import { describe, expect, it } from "vitest";

import { ScenarioConnectorTargetService } from "../scenario-connector-target.service.ts";

const PROJECT_ID = "project-1";
const ORGANIZATION_ID = "org-1";
const NOT_RELEASED = "Connector steps are not released for this project yet.";
const call = { language: "python" as const, code: "def execute(input):\n    return {}\n" };

function connectorAgent(
  config: Partial<Extract<Agent, { type: "connector" }>["config"]> = {},
): Agent {
  return {
    id: "agent-1",
    projectId: PROJECT_ID,
    name: "Shop connector",
    type: "connector",
    config: { call, secretNames: [], ...config },
    workflowId: null,
    copiedFromAgentId: null,
    archivedAt: null,
    createdAt: new Date(0),
    updatedAt: new Date(0),
  };
}

function serviceWith({
  agent = connectorAgent(),
  released = true,
  projectSecrets = {},
}: {
  agent?: Agent | "missing";
  /** "organization" answers on only for a context naming the project's organisation. */
  released?: boolean | "unreadable" | "organization";
  projectSecrets?: Record<string, string>;
}) {
  const reads = { secretNames: [] as string[][] };
  const agents: Pick<AgentApi, "getById"> = {
    getById: async () => {
      if (agent === "missing") throw new AgentNotFoundError("agent-1");
      return agent as Awaited<ReturnType<AgentApi["getById"]>>;
    },
  };
  const secrets: Pick<SecretApi, "getValuesByName"> = {
    getValuesByName: async ({ names }) => {
      reads.secretNames.push(names);
      return Object.fromEntries(
        Object.entries(projectSecrets).filter(([name]) => names.includes(name)),
      );
    },
  };
  const featureFlags: Pick<FeatureFlagApi, "isEnabled"> = {
    isEnabled: async (key, context) => {
      if (released === "unreadable") throw new Error("flag store unreachable");
      if (released === "organization") {
        return (
          key === SCENARIO_CONNECTOR_FLAG_KEY &&
          context?.kind === "project" &&
          context.organizationId === ORGANIZATION_ID
        );
      }
      return released;
    },
  };
  const projects: Pick<ProjectApi, "findOrganizationId"> = {
    findOrganizationId: async (projectId) =>
      projectId === PROJECT_ID ? ORGANIZATION_ID : undefined,
  };
  const service = ScenarioConnectorTargetService.create({
    agents,
    secrets,
    featureFlags,
    projects,
  });
  const read = (runSecretValues: Record<string, string> = {}) =>
    service.getConnectorTarget({ projectId: PROJECT_ID, agentId: "agent-1", runSecretValues });
  return { read, reads };
}

describe("ScenarioConnectorTargetService", () => {
  describe("given a released project and a connector agent naming one of two secrets", () => {
    /** @scenario "A connector agent's blocks receive only the secrets it names" */
    it("carries the named secret and not the other", async () => {
      const { read, reads } = serviceWith({
        agent: connectorAgent({ secretNames: ["SHOP_ADMIN_KEY"] }),
        projectSecrets: { SHOP_ADMIN_KEY: "admin-value", OTHER_KEY: "other-value" },
      });

      const data = await read();

      expect(data?.secrets).toEqual({ SHOP_ADMIN_KEY: "admin-value" });
      expect(reads.secretNames).toEqual([["SHOP_ADMIN_KEY"]]);
    });

    it("lets a run's own value of a named secret win, and drops one it does not name", async () => {
      const { read } = serviceWith({
        agent: connectorAgent({ secretNames: ["SHOP_ADMIN_KEY"] }),
        projectSecrets: { SHOP_ADMIN_KEY: "admin-value" },
      });

      const data = await read({ SHOP_ADMIN_KEY: "run-value", UNNAMED: "x" });

      expect(data?.secrets).toEqual({ SHOP_ADMIN_KEY: "run-value" });
    });
  });

  describe("given a released project and a connector agent with every block", () => {
    /** @scenario "With the release flag on a connector agent's blocks run" */
    it("carries the blocks, the capped call budget and no refusal", async () => {
      const setup = { language: "python" as const, code: "def execute(input): ..." };
      const { read } = serviceWith({
        agent: connectorAgent({ setup, teardown: setup, timeoutMs: 999_999 }),
      });

      await expect(read()).resolves.toEqual({
        type: "connector",
        agentId: "agent-1",
        call,
        setup,
        teardown: setup,
        secrets: {},
        timeoutMs: 300_000,
      });
    });
  });

  describe("given the release flag on for the project's organisation only", () => {
    /** @scenario "An organisation rule for the release flag releases a connector run" */
    it("an org-wide flag rule lets a connector run go through", async () => {
      const { read } = serviceWith({ released: "organization" });

      const data = await read();

      expect(data).not.toHaveProperty("refusal");
    });
  });

  describe("given the release flag switched off for the project", () => {
    /** @scenario "With the release flag switched off a connector agent runs no block and is not scored" */
    it("carries the refusal and reads no secret", async () => {
      const { read, reads } = serviceWith({
        released: false,
        agent: connectorAgent({ secretNames: ["SHOP_ADMIN_KEY"] }),
        projectSecrets: { SHOP_ADMIN_KEY: "admin-value" },
      });

      const data = await read();

      expect(data).toMatchObject({ refusal: NOT_RELEASED, secrets: {} });
      expect(reads).toEqual({ secretNames: [] });
    });

    it("reads an unreadable flag as off", async () => {
      const { read } = serviceWith({ released: "unreadable" });

      await expect(read()).resolves.toMatchObject({ refusal: NOT_RELEASED });
    });
  });

  describe("given a connector agent saved before the cap that names more than 50 secrets", () => {
    /** @scenario "A connector agent that names more than 50 secrets fails setup before any secret is read" */
    it("carries a refusal naming the limit and reads no secret", async () => {
      const secretNames = Array.from({ length: 51 }, (_, index) => `KEY_${index}`);
      const { read, reads } = serviceWith({ agent: connectorAgent({ secretNames }) });

      const data = await read();

      expect(data?.refusal).toContain("at most 50");
      expect(data?.secrets).toEqual({});
      expect(reads.secretNames).toEqual([]);
    });
  });

  describe("given a connector agent naming a secret the project does not have", () => {
    /** @scenario "A connector agent that names a missing secret fails setup before any block runs" */
    it("carries a refusal naming the secret and no secret value", async () => {
      const { read } = serviceWith({
        agent: connectorAgent({ secretNames: ["SHOP_ADMIN_KEY", "GONE_KEY"] }),
        projectSecrets: { SHOP_ADMIN_KEY: "admin-value" },
      });

      const data = await read();

      expect(data?.refusal).toContain("GONE_KEY");
      expect(data?.secrets).toEqual({});
    });
  });

  describe("given a connector saved with a fixtures dataset", () => {
    it("ignores the deprecated dataset and carries no fixture rows", async () => {
      const { read } = serviceWith({ agent: connectorAgent({ fixturesDatasetId: "dataset_1" }) });

      const data = await read();

      expect(data).not.toHaveProperty("rows");
      expect(data).not.toHaveProperty("refusal");
    });
  });

  describe("given an agent that is gone or is not a connector", () => {
    it("throws target not found", async () => {
      const notFound = { code: "scenario_target_not_found" };
      await expect(serviceWith({ agent: "missing" }).read()).rejects.toMatchObject(notFound);
      const http = { ...connectorAgent(), type: "http", config: { url: "u", method: "POST" } };
      await expect(serviceWith({ agent: http as Agent }).read()).rejects.toMatchObject(notFound);
    });
  });
});
