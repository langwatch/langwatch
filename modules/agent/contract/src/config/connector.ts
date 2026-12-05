/**
 * The Scenario Connector agent: code blocks LangWatch stores and runs in the code runner to reach
 * the customer's own API (ADR-194).
 * @see modules/agent/specs/scenario-connector-agent.feature
 */

import type { Named } from "@langwatch/module";
import { SECRET_NAME_PATTERN } from "@langwatch/secret-contract";
import { z } from "zod";

import { MAX_CALL_TIMEOUT_MS } from "../connected-agent.constants.ts";
import { baseAgentConfigSchema } from "./code.ts";
import { connectorFixtureTypesSchema, utf8ByteLength } from "./fixture-types.ts";

/** The languages the code runner offers for a block; JavaScript and TypeScript wait on ADR-183. */
export const CONNECTOR_BLOCK_LANGUAGES = ["python"] as const;
export type ConnectorBlockLanguage = (typeof CONNECTOR_BLOCK_LANGUAGES)[number];

/** A block's code, in bytes. */
export const CONNECTOR_BLOCK_MAX_BYTES = 64 * 1024;
/** All the secret values a setup block returns for its run, together, in bytes. */
export const CONNECTOR_SETUP_SECRETS_MAX_BYTES = 64 * 1024;

/**
 * The shortest call timeout: the block itself runs 5 s under its budget (ADR-194), so the
 * minimum sits above 5 s and leaves the block at least 1 s.
 */
export const CONNECTOR_TIMEOUT_MIN_MS = 6_000;

/** The most project secrets one connector may name; the prefetch refuses more before any read. */
export const CONNECTOR_SECRET_NAMES_MAX = 50;

const connectorBlockSchemaDefinition = z.object({
  language: z.enum(CONNECTOR_BLOCK_LANGUAGES),
  code: z
    .string()
    .min(1, "A connector block needs code.")
    .refine(
      (code) => utf8ByteLength(code) <= CONNECTOR_BLOCK_MAX_BYTES,
      `A connector block's code is at most ${CONNECTOR_BLOCK_MAX_BYTES / 1024} KiB.`,
    ),
});
export interface ConnectorBlockSchema extends Named<typeof connectorBlockSchemaDefinition> {}
export const connectorBlockSchema: ConnectorBlockSchema = connectorBlockSchemaDefinition;
export type ConnectorBlock = z.infer<typeof connectorBlockSchema>;

const connectorAgentConfigSchemaDefinition = z
  .object({
    ...baseAgentConfigSchema.shape,
    /** Runs each turn: sends the scenario's message to the customer's API, returns the reply. */
    call: connectorBlockSchema,
    /** Makes the run's test data and returns `{ state, secrets? }`. */
    setup: connectorBlockSchema.optional(),
    /** Removes the test data, given the state setup returned. */
    teardown: connectorBlockSchema.optional(),
    /** The project secrets the blocks may read; no other secret travels to them. */
    secretNames: z
      .array(
        z
          .string()
          .regex(
            SECRET_NAME_PATTERN,
            "A secret name is capital letters, digits and underscores, starting with a letter.",
          ),
      )
      .max(
        CONNECTOR_SECRET_NAMES_MAX,
        `A connector names at most ${CONNECTOR_SECRET_NAMES_MAX} secrets.`,
      )
      .default([]),
    fixturesDatasetId: z
      .string()
      .min(1)
      .optional()
      .describe("Deprecated and ignored. Kept so stored configs read and save unchanged."),
    /** The fixture entity types setup creates; each schema's defaults fill what scenarios omit. */
    fixtureTypes: connectorFixtureTypesSchema
      .optional()
      .describe(
        "The fixture entity types this connector's setup creates, up to 20: name, list, description and a JSON Schema whose defaults fill the fields a scenario leaves out.",
      ),
    /** The call block's budget per turn, in milliseconds. */
    timeoutMs: z
      .number()
      .int()
      .min(
        CONNECTOR_TIMEOUT_MIN_MS,
        `A connector's call timeout is at least ${CONNECTOR_TIMEOUT_MIN_MS / 1000} seconds.`,
      )
      .max(
        MAX_CALL_TIMEOUT_MS,
        `A connector's call timeout is at most ${MAX_CALL_TIMEOUT_MS / 1000} seconds.`,
      )
      .optional(),
  })
  .superRefine((config, context) => {
    const runParameterNames = new Set((config.runParameters ?? []).map(({ name }) => name));
    for (const [index, { name }] of (config.fixtureTypes ?? []).entries()) {
      if (!runParameterNames.has(name)) continue;
      context.addIssue({
        code: "custom",
        path: ["fixtureTypes", index, "name"],
        message: `"${name}" is declared as both a run parameter and a fixture type`,
      });
    }
  });
export interface ConnectorAgentConfigSchema extends Named<
  typeof connectorAgentConfigSchemaDefinition
> {}
export const connectorAgentConfigSchema: ConnectorAgentConfigSchema =
  connectorAgentConfigSchemaDefinition;
export type ConnectorAgentConfig = z.infer<typeof connectorAgentConfigSchema>;
