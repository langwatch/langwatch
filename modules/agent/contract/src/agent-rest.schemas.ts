import type { Named } from "@langwatch/module";
import { z } from "zod";

import {
  agentPersonViewSchema,
  agentVersionSchema,
  agentVersionSelectorSchema,
} from "./agent-version.ts";
import { connectedParameterDefinitionSchema } from "./config/connected.ts";
import { agentTypeSchema, connectorFixtureTypeSchema } from "./config/index.ts";
import { CONNECTED_AGENT_NOT_SELECTABLE_REASONS } from "./connected-agent.selectable.ts";
import { connectedAgentInstanceSchema } from "./connected-agent.view.ts";

const agentRestParamsSchemaDefinition = z.object({
  id: z.string().min(1).describe("The agent id."),
});
export interface AgentRestParamsSchema extends Named<typeof agentRestParamsSchemaDefinition> {}
export const agentRestParamsSchema: AgentRestParamsSchema = agentRestParamsSchemaDefinition;

/** `?label=` or `?version=` on a single read; the `id:label` address is the shorthand. */
const agentRestGetQuerySchemaDefinition = z.object({
  label: agentVersionSelectorSchema.shape.label.describe(
    "A deploy label, for example production. Omit both to read the latest version.",
  ),
  version: agentVersionSelectorSchema.shape.version.describe("A version number."),
});
export interface AgentRestGetQuerySchema extends Named<typeof agentRestGetQuerySchemaDefinition> {}
export const agentRestGetQuerySchema: AgentRestGetQuerySchema = agentRestGetQuerySchemaDefinition;

const agentRestQuerySchemaDefinition = z.object({
  page: z.coerce.number().int().positive().optional().default(1),
  limit: z.coerce.number().int().positive().max(1000).optional().default(50),
});
export interface AgentRestQuerySchema extends Named<typeof agentRestQuerySchemaDefinition> {}
export const agentRestQuerySchema: AgentRestQuerySchema = agentRestQuerySchemaDefinition;

const agentResponseSchemaDefinition = z.object({
  id: z.string(),
  name: z.string(),
  type: agentTypeSchema.describe(
    "The kind of agent. A connected agent is registered from code by the SDK and cannot be created or reconfigured through this API.",
  ),
  config: z.record(z.string(), z.unknown()).nullable(),
  environment: z
    .string()
    .nullable()
    .describe(
      "The environment a connected agent registered with, for example production or development. Null for every other kind.",
    ),
  ownerUserId: z
    .string()
    .nullable()
    .describe(
      "The user a personal development agent belongs to. Only that user can run simulations against it. Null when the agent is shared.",
    ),
  hostLabel: z
    .string()
    .nullable()
    .describe(
      "The machine a development agent registered from with a project or service key. Null when the agent is personal or shared.",
    ),
  lastSeenAt: z
    .date()
    .nullable()
    .describe(
      "When an instance of a connected agent was last connected. Null for every other kind.",
    ),
  parameters: z
    .array(connectedParameterDefinitionSchema)
    .describe(
      "The run parameters the agent declares: a connected agent from its function signature, any other kind except voice from runParameters in its config. Each has a name, type, options, default and description. Empty when it declares none.",
    ),
  fixtureTypes: z
    .array(connectorFixtureTypeSchema)
    .optional()
    .describe(
      "The fixture entity types a Scenario Connector declares, each with a JSON Schema whose defaults fill the fields a scenario leaves out. Empty for every other kind.",
    ),
  owner: z
    .object({ userId: z.string(), name: z.string().nullable() })
    .nullable()
    .describe(
      "The person a personal development agent belongs to. Null when the agent is shared or host-scoped.",
    ),
  status: z
    .enum(["online", "offline"])
    .describe(
      "online while at least one process running the connected agent is connected; offline otherwise, and always for every other kind.",
    ),
  instances: z
    .array(connectedAgentInstanceSchema)
    .describe(
      "The processes currently connected for a connected agent: hostname, user, pid, SDK and how many calls each has in flight. Empty for every other kind.",
    ),
  selectable: z
    .boolean()
    .describe(
      "Whether the credential making this request can run simulations against the agent. False for a personal development agent that belongs to somebody else, which is listed all the same so it can be told apart from the other agents of the same name.",
    ),
  notSelectableReason: z
    .enum(CONNECTED_AGENT_NOT_SELECTABLE_REASONS)
    .nullable()
    .describe("Why the agent cannot be run by this credential. Null when it can."),
  version: z
    .number()
    .int()
    .positive()
    .nullable()
    .describe(
      "The version this response shows: the latest, unless a label or a version was asked for. Null for connected agents, which are versioned by their code.",
    ),
  labels: z
    .array(z.object({ label: z.string(), version: z.number().int().positive() }))
    .describe(
      "The deploy labels the agent carries, such as production, and the version each points at.",
    ),
  createdBy: agentPersonViewSchema
    .nullable()
    .describe(
      "The user who created the agent. Null when an API key created it, or it predates creators being recorded.",
    ),
  updatedBy: agentPersonViewSchema
    .nullable()
    .describe("The user who changed the agent last. Null when an API key changed it."),
  createdAt: z.date(),
  updatedAt: z.date(),
  platformUrl: z.string().url(),
});
export interface AgentResponseSchema extends Named<typeof agentResponseSchemaDefinition> {}
export const agentResponseSchema: AgentResponseSchema = agentResponseSchemaDefinition;

const agentListResponseSchemaDefinition = z.object({
  data: z.array(agentResponseSchema),
  pagination: z.object({
    page: z.number().int(),
    limit: z.number().int(),
    total: z.number().int(),
    totalPages: z.number().int(),
  }),
});
export interface AgentListResponseSchema extends Named<typeof agentListResponseSchemaDefinition> {}
export const agentListResponseSchema: AgentListResponseSchema = agentListResponseSchemaDefinition;

const archiveResultSchemaDefinition = z.object({
  id: z.string(),
  name: z.string(),
  type: agentTypeSchema,
  archivedAt: z.date().nullable(),
});
export interface ArchiveResultSchema extends Named<typeof archiveResultSchemaDefinition> {}
export const archiveResultSchema: ArchiveResultSchema = archiveResultSchemaDefinition;

/** A version as REST shows it: the config is the one that version holds, secrets withheld. */
const agentVersionListResponseSchemaDefinition = z.object({
  data: z.array(agentVersionSchema),
  labels: z.array(z.object({ label: z.string(), version: z.number().int().positive() })),
});
export interface AgentVersionListResponseSchema extends Named<
  typeof agentVersionListResponseSchemaDefinition
> {}
export const agentVersionListResponseSchema: AgentVersionListResponseSchema =
  agentVersionListResponseSchemaDefinition;

const agentLabelResponseSchemaDefinition = z.object({
  label: z.string(),
  version: z.number().int().positive(),
  versionId: z.string(),
});
export interface AgentLabelResponseSchema extends Named<
  typeof agentLabelResponseSchemaDefinition
> {}
export const agentLabelResponseSchema: AgentLabelResponseSchema =
  agentLabelResponseSchemaDefinition;
