import type { Named } from "@langwatch/module";
import { z } from "zod";

import { codeAgentConfigSchema, workflowAgentConfigSchema } from "./code.ts";
import { connectedAgentConfigSchema } from "./connected.ts";
import { connectorAgentConfigSchema } from "./connector.ts";
import { httpAgentConfigSchema } from "./http.ts";
import { signatureAgentConfigSchema } from "./signature.ts";
import { voiceAgentConfigSchema } from "./voice.ts";

export * from "./code.ts";
export * from "./connected.ts";
export * from "./connector.ts";
export {
  CONNECTOR_FIXTURE_TYPES_MAX_BYTES,
  connectorFixtureTypeSchema,
  connectorFixtureTypesSchema,
  FIXTURE_SCHEMA_TYPES,
  fillFixture,
  fixtureJsonSchema,
  MAX_CONNECTOR_FIXTURE_TYPES,
  MAX_FIXTURE_SCHEMA_DEPTH,
  readConnectorFixtureTypes,
  type ConnectorFixtureType,
  type FillFixtureResult,
  type FixtureJsonSchema,
  type FixtureJsonValue,
  type FixtureSchemaType,
} from "./fixture-types.ts";
export * from "./http.ts";
export * from "./run-parameters.ts";
export * from "./signature.ts";
export * from "./voice.ts";

/**
 * The kinds of agent a project can hold: the four studio component types,
 * plus `connected` — an agent the SDK registered from a decorated function in
 * the customer's own code (ADR-128) — and `connector`, code blocks LangWatch hosts (ADR-194).
 */
export const agentTypeSchema = z.enum([
  "signature",
  "code",
  "workflow",
  "http",
  "connected",
  "voice",
  "connector",
]);
export type AgentType = z.infer<typeof agentTypeSchema>;

const agentConfigSchemaDefinition = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("signature"),
    config: signatureAgentConfigSchema,
  }),
  z.object({ type: z.literal("code"), config: codeAgentConfigSchema }),
  z.object({ type: z.literal("workflow"), config: workflowAgentConfigSchema }),
  z.object({ type: z.literal("http"), config: httpAgentConfigSchema }),
  z.object({ type: z.literal("connected"), config: connectedAgentConfigSchema }),
  z.object({ type: z.literal("voice"), config: voiceAgentConfigSchema }),
  z.object({ type: z.literal("connector"), config: connectorAgentConfigSchema }),
]);
export interface AgentConfigSchema extends Named<typeof agentConfigSchemaDefinition> {}
export const agentConfigSchema: AgentConfigSchema = agentConfigSchemaDefinition;

export type AgentConfig =
  | z.infer<typeof signatureAgentConfigSchema>
  | z.infer<typeof codeAgentConfigSchema>
  | z.infer<typeof workflowAgentConfigSchema>
  | z.infer<typeof httpAgentConfigSchema>
  | z.infer<typeof connectedAgentConfigSchema>
  | z.infer<typeof voiceAgentConfigSchema>
  | z.infer<typeof connectorAgentConfigSchema>;

export function parseAgentConfig(type: AgentType, config: unknown): AgentConfig {
  switch (type) {
    case "signature":
      return signatureAgentConfigSchema.parse(config);
    case "code":
      return codeAgentConfigSchema.parse(config);
    case "workflow":
      return workflowAgentConfigSchema.parse(config);
    case "http":
      return httpAgentConfigSchema.parse(config);
    case "connected":
      return connectedAgentConfigSchema.parse(config);
    case "voice":
      return voiceAgentConfigSchema.parse(config);
    case "connector":
      return connectorAgentConfigSchema.parse(config);
  }
}
