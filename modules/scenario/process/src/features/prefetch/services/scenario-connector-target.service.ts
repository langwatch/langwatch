/**
 * Reads what a Scenario Connector agent's run needs before its child starts (ADR-194): the
 * blocks, only the secrets the agent names, and whether the release is on.
 * @see modules/scenario/specs/scenario-run-hooks.feature
 */

import {
  AgentNotFoundError,
  CONNECTOR_SECRET_NAMES_MAX,
  DEFAULT_CALL_TIMEOUT_MS,
  MAX_CALL_TIMEOUT_MS,
  type AgentApi,
  type ConnectorAgentConfig,
} from "@langwatch/agent-contract";
import { type FeatureFlagApi, SCENARIO_CONNECTOR_FLAG_KEY } from "@langwatch/feature-flag-contract";
import { createLogger } from "@langwatch/observability";
import type { ProjectApi } from "@langwatch/project-contract";
import { type ConnectorAgentData, ScenarioTargetNotFoundError } from "@langwatch/scenario-contract";
import type { SecretApi } from "@langwatch/secret-contract";

const logger = createLogger("langwatch:scenarios:connector-target");

/** What every block of a connector agent records while the release is off for its project. */
const SCENARIO_CONNECTOR_NOT_RELEASED_MESSAGE =
  "Connector steps are not released for this project yet.";

type ConnectorTargetOptions = {
  agents: Pick<AgentApi, "getById">;
  secrets: Pick<SecretApi, "getValuesByName">;
  featureFlags: Pick<FeatureFlagApi, "isEnabled">;
  projects: Pick<ProjectApi, "findOrganizationId">;
};

/** What the target prefetch reads a connector agent through. */
export interface ConnectorTargetReader {
  /**
   * The run's connector data.
   * @throws ScenarioTargetNotFoundError when the agent is gone or is not a connector.
   */
  getConnectorTarget(input: {
    projectId: string;
    agentId: string;
    runSecretValues: Record<string, string>;
  }): Promise<ConnectorAgentData>;
}

export class ScenarioConnectorTargetService implements ConnectorTargetReader {
  static create(options: ConnectorTargetOptions): ScenarioConnectorTargetService {
    return new ScenarioConnectorTargetService(options);
  }

  private constructor(private readonly options: ConnectorTargetOptions) {}

  async getConnectorTarget({
    projectId,
    agentId,
    runSecretValues,
  }: {
    projectId: string;
    agentId: string;
    runSecretValues: Record<string, string>;
  }): Promise<ConnectorAgentData> {
    const agent = await this.tryGetAgent({ projectId, agentId });
    if (agent?.type !== "connector") {
      throw new ScenarioTargetNotFoundError({ targetType: "connector", referenceId: agentId });
    }
    const { config } = agent;
    const blocks: ConnectorAgentData = {
      type: "connector",
      agentId: agent.id,
      call: config.call,
      ...(config.setup ? { setup: config.setup } : {}),
      ...(config.teardown ? { teardown: config.teardown } : {}),
      secrets: {},
      timeoutMs: Math.min(config.timeoutMs ?? DEFAULT_CALL_TIMEOUT_MS, MAX_CALL_TIMEOUT_MS),
    };
    // Off, nothing the blocks would read is loaded: no secret value.
    if (!(await this.isReleased(projectId))) {
      return { ...blocks, refusal: SCENARIO_CONNECTOR_NOT_RELEASED_MESSAGE };
    }
    return { ...blocks, ...(await this.readable({ projectId, config, runSecretValues })) };
  }

  private async tryGetAgent({ projectId, agentId }: { projectId: string; agentId: string }) {
    try {
      return await this.options.agents.getById({ projectId, id: agentId });
    } catch (error) {
      if (error instanceof AgentNotFoundError) return null;
      throw error;
    }
  }

  /**
   * Asked with the project's organisation too, so an organisation rule releases the run as it
   * shows the card. A flag read that fails answers off: no block runs on a guess.
   */
  private async isReleased(projectId: string): Promise<boolean> {
    try {
      const organizationId = await this.options.projects.findOrganizationId(projectId);
      return await this.options.featureFlags.isEnabled(SCENARIO_CONNECTOR_FLAG_KEY, {
        kind: "project",
        projectId,
        ...(organizationId === undefined ? {} : { organizationId }),
      });
    } catch (error) {
      logger.warn({ error, projectId }, "Connector release flag read failed; treating it as off");
      return false;
    }
  }

  /** The named secrets (a run's own value of one wins), or why no block can run. */
  private async readable({
    projectId,
    config,
    runSecretValues,
  }: {
    projectId: string;
    config: ConnectorAgentConfig;
    runSecretValues: Record<string, string>;
  }): Promise<Pick<ConnectorAgentData, "secrets" | "refusal">> {
    const { secretNames } = config;
    // A config saved before the schema's cap could still name more.
    if (secretNames.length > CONNECTOR_SECRET_NAMES_MAX) {
      return {
        secrets: {},
        refusal: `The connector names ${secretNames.length} secrets; at most ${CONNECTOR_SECRET_NAMES_MAX} may be named.`,
      };
    }
    const projectValues =
      secretNames.length === 0
        ? {}
        : await this.options.secrets.getValuesByName({ projectId, names: secretNames });
    const runValues = Object.fromEntries(
      Object.entries(runSecretValues).filter(([name]) => secretNames.includes(name)),
    );
    const secrets = { ...projectValues, ...runValues };
    const missing = secretNames.filter((name) => !Object.hasOwn(secrets, name));
    if (missing.length > 0) {
      return {
        secrets: {},
        refusal: `The connector names project secrets that do not exist: ${missing.join(", ")}.`,
      };
    }
    return { secrets };
  }
}
