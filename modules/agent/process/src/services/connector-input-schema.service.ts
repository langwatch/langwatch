import { randomBytes } from "node:crypto";

import {
  AgentParameterInvalidError,
  connectorAgentConfigSchema,
  type ConnectorInputSchemaDerivation,
  type CreateAgentCommand,
  type DeriveConnectorInputSchemaInput,
  type UpdateAgentCommand,
} from "@langwatch/agent-contract";
import { generate } from "@langwatch/ksuid";
import { createLogger } from "@langwatch/observability";

import type { ConnectorCodeRunnerChannel } from "../channels/agent.channels.ts";
import { assertStorableInputSchema } from "../rules/connected-agent-input-schema.rules.ts";
import {
  type ConnectorBlocks,
  connectorConfigWithDerivation,
  connectorDerivationOf,
  connectorDeriveEvent,
  unavailable,
} from "../rules/connector-input-schema.rules.ts";
import type { AgentService } from "./agent.service.ts";

const logger = createLogger("langwatch:agent:connector-input-schema");

type ConnectorInputSchemaOptions = {
  codeRunner: ConnectorCodeRunnerChannel;
  agents: Pick<AgentService, "getById">;
};

/**
 * A Scenario Connector's input schema from its blocks' typed code (ADR-226), derived in the code
 * runner on every save and whenever the editor asks. Run on the blocks alone, never their secrets.
 * @see modules/agent/specs/scenario-connector-agent.feature
 */
export class ConnectorInputSchemaService {
  static create(options: ConnectorInputSchemaOptions): ConnectorInputSchemaService {
    return new ConnectorInputSchemaService(options);
  }

  private constructor(private readonly options: ConnectorInputSchemaOptions) {}

  /** What the blocks declare; a schema over the caps reads as a code error, never thrown. */
  async derive({
    projectId,
    ...blocks
  }: DeriveConnectorInputSchemaInput): Promise<ConnectorInputSchemaDerivation> {
    let derivation: ConnectorInputSchemaDerivation;
    try {
      const answer = await this.options.codeRunner.executeStudioEventSync({
        projectId,
        event: connectorDeriveEvent({
          blocks: blocks as ConnectorBlocks,
          workflowId: generate("connectorschema").toString(),
          traceId: randomBytes(16).toString("hex"),
        }),
        origin: "workflow",
      });
      derivation = connectorDerivationOf(answer);
    } catch (error) {
      logger.warn({ projectId, error }, "the code runner could not derive a connector's schema");
      return unavailable(error instanceof Error ? error.message : String(error));
    }
    if (derivation.status !== "derived" || derivation.inputSchema === null) return derivation;
    try {
      assertStorableInputSchema(derivation.inputSchema);
    } catch (error) {
      if (!(error instanceof AgentParameterInvalidError)) throw error;
      return { status: "failed", issue: { reason: "code_error", message: error.message } };
    }
    return derivation;
  }

  /** A connector create stores the schema its blocks derive. */
  async forCreate(command: CreateAgentCommand): Promise<CreateAgentCommand> {
    if (command.type !== "connector") return command;
    return this.withDerivation({ command, stored: undefined });
  }

  /** A connector edit re-derives; a failed derive keeps the stored schema. */
  async forUpdate(command: UpdateAgentCommand): Promise<UpdateAgentCommand> {
    if (!command.config) return command;
    const existing = await this.options.agents.getById({
      id: command.id,
      projectId: command.projectId,
    });
    if ((command.type ?? existing.type) !== "connector") return command;
    return this.withDerivation({ command, stored: existing.config });
  }

  /** A config the connector schema refuses is left for the save to refuse, underived. */
  private async withDerivation<Command extends { projectId: string; config?: unknown }>({
    command,
    stored,
  }: {
    command: Command;
    stored: unknown;
  }): Promise<Command> {
    const parsed = connectorAgentConfigSchema.safeParse(command.config);
    if (!parsed.success) return command;
    const { call, setup, teardown } = parsed.data;
    const derivation = await this.derive({ projectId: command.projectId, call, setup, teardown });
    return {
      ...command,
      config: connectorConfigWithDerivation({ incoming: parsed.data, stored, derivation }),
    };
  }
}
