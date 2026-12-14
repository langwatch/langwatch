/**
 * The run parameters an authored agent declares in its own config: the shape a connected agent
 * declares from its code, without `secret`, which stays scenario-declared.
 * @see specs/scenarios/scenario-run-parameters.feature
 */

import type { Named } from "@langwatch/module";
import { z } from "zod";

import { objectParamValueSchema } from "../connected-agent.protocol.ts";

/** The limits match the scenario's own declarations; the run reads both the same way. */
export const MAX_AGENT_RUN_PARAMETERS = 20;
const MAX_NAME_LENGTH = 64;
const MAX_DESCRIPTION_LENGTH = 500;
const MAX_VALUE_LENGTH = 4096;
const MAX_OPTIONS = 50;
const NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;
const RESERVED_NAMES = new Set(["__proto__", "constructor", "prototype"]);

const runParameterValueSchema = z.union([
  z.string().max(MAX_VALUE_LENGTH),
  z.number(),
  z.boolean(),
]);

const agentRunParameterDefinitionSchemaDefinition = z
  .object({
    name: z
      .string()
      .min(1)
      .max(MAX_NAME_LENGTH)
      .regex(
        NAME_PATTERN,
        "Parameter names start with a letter or underscore and may contain only letters, digits and underscores",
      )
      .refine((name) => !RESERVED_NAMES.has(name), {
        message: `Parameter names cannot be ${[...RESERVED_NAMES].join(", ")}`,
      }),
    description: z.string().max(MAX_DESCRIPTION_LENGTH).optional(),
    // A scalar, or a JSON object or list kept from a stored config (ADR-230).
    defaultValue: z.union([runParameterValueSchema, objectParamValueSchema]).optional(),
    type: z.enum(["string", "number", "boolean"]).optional(),
    options: z
      .array(runParameterValueSchema)
      .max(MAX_OPTIONS, `A parameter can list at most ${MAX_OPTIONS} options`)
      .optional(),
    required: z.boolean().optional(),
  })
  .strict();
export interface AgentRunParameterDefinitionSchema extends Named<
  typeof agentRunParameterDefinitionSchemaDefinition
> {}
export const agentRunParameterDefinitionSchema: AgentRunParameterDefinitionSchema =
  agentRunParameterDefinitionSchemaDefinition;
export type AgentRunParameterDefinition = z.infer<typeof agentRunParameterDefinitionSchema>;

const agentRunParametersSchemaDefinition = z
  .array(agentRunParameterDefinitionSchema)
  .max(
    MAX_AGENT_RUN_PARAMETERS,
    `An agent can declare at most ${MAX_AGENT_RUN_PARAMETERS} run parameters`,
  )
  .superRefine((definitions, context) => {
    const names = new Set<string>();
    for (const [index, definition] of definitions.entries()) {
      if (names.has(definition.name)) {
        context.addIssue({
          code: "custom",
          path: [index, "name"],
          message: `Duplicate parameter name "${definition.name}"`,
        });
      }
      names.add(definition.name);
      const { defaultValue, options } = definition;
      if (
        defaultValue !== undefined &&
        options &&
        !options.some((option) => option === defaultValue)
      ) {
        context.addIssue({
          code: "custom",
          path: [index, "defaultValue"],
          message: "A default must be one of the parameter's options",
        });
      }
    }
  });
export interface AgentRunParametersSchema extends Named<
  typeof agentRunParametersSchemaDefinition
> {}
export const agentRunParametersSchema: AgentRunParametersSchema =
  agentRunParametersSchemaDefinition;
