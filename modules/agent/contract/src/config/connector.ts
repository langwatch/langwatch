/**
 * The Scenario Connector agent (ADR-194): hosted setup, call and teardown blocks whose inputs are
 * derived from their typed code (ADR-226).
 * @see modules/agent/specs/scenario-connector-agent.feature
 */

import type { Named } from "@langwatch/module";
import { SECRET_NAME_PATTERN } from "@langwatch/secret-contract";
import { z } from "zod";

import { MAX_CALL_TIMEOUT_MS } from "../connected-agent.constants.ts";
import { baseAgentConfigSchema } from "./code.ts";

/** UTF-8 size without TextEncoder, which this isomorphic package's lib does not declare. */
function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (const char of text) {
    const point = char.codePointAt(0) ?? 0;
    bytes += 1 + Number(point >= 0x80) + Number(point >= 0x800) + Number(point >= 0x10000);
  }
  return bytes;
}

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

/** A connector's blocks, in the order a run calls them. */
export const CONNECTOR_BLOCK_KINDS = ["setup", "call", "teardown"] as const;
export type ConnectorBlockKind = (typeof CONNECTOR_BLOCK_KINDS)[number];

/**
 * Why the last derive did not replace a connector's input schema, which stays as it was: a block
 * that does not import (named with its line), a derive past its time, or no code runner.
 */
const connectorInputSchemaIssueSchemaDefinition = z.object({
  reason: z.enum(["code_error", "timed_out", "unavailable"]),
  block: z.enum(CONNECTOR_BLOCK_KINDS).optional(),
  line: z.number().int().positive().optional(),
  message: z.string(),
});
export interface ConnectorInputSchemaIssueSchema extends Named<
  typeof connectorInputSchemaIssueSchemaDefinition
> {}
export const connectorInputSchemaIssueSchema: ConnectorInputSchemaIssueSchema =
  connectorInputSchemaIssueSchemaDefinition;
export type ConnectorInputSchemaIssue = z.infer<typeof connectorInputSchemaIssueSchema>;

/** The blocks each input is a parameter of, by input name. */
const connectorInputSchemaUsedBySchema = z.record(
  z.string(),
  z.array(z.enum(CONNECTOR_BLOCK_KINDS)),
);

/**
 * What deriving a connector's blocks found (ADR-226): each block's schema and the merged one, a
 * name two blocks declare unalike, or why it could not be read. `inputSchema` is null when no
 * block takes a parameter after `input`, so the connector declares no inputs.
 */
const connectorInputSchemaDerivationSchemaDefinition = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("derived"),
    blocks: z.partialRecord(z.enum(CONNECTOR_BLOCK_KINDS), z.record(z.string(), z.unknown())),
    inputSchema: z.record(z.string(), z.unknown()).nullable(),
    inputSchemaHash: z.string().optional(),
    usedBy: connectorInputSchemaUsedBySchema,
  }),
  z.object({
    status: z.literal("conflict"),
    parameter: z.string(),
    blocks: z.array(z.enum(CONNECTOR_BLOCK_KINDS)),
    message: z.string(),
  }),
  z.object({ status: z.literal("failed"), issue: connectorInputSchemaIssueSchema }),
]);
export interface ConnectorInputSchemaDerivationSchema extends Named<
  typeof connectorInputSchemaDerivationSchemaDefinition
> {}
export const connectorInputSchemaDerivationSchema: ConnectorInputSchemaDerivationSchema =
  connectorInputSchemaDerivationSchemaDefinition;
export type ConnectorInputSchemaDerivation = z.infer<typeof connectorInputSchemaDerivationSchema>;

/** The blocks the editor asks a schema of, saved or not. */
const deriveConnectorInputSchemaInputSchemaDefinition = z.object({
  projectId: z.string(),
  call: connectorBlockSchema,
  setup: connectorBlockSchema.optional(),
  teardown: connectorBlockSchema.optional(),
});
export interface DeriveConnectorInputSchemaInputSchema extends Named<
  typeof deriveConnectorInputSchemaInputSchemaDefinition
> {}
export const deriveConnectorInputSchemaInputSchema: DeriveConnectorInputSchemaInputSchema =
  deriveConnectorInputSchemaInputSchemaDefinition;
export type DeriveConnectorInputSchemaInput = z.infer<typeof deriveConnectorInputSchemaInputSchema>;

// A connector's inputs come from its blocks' typed code (ADR-226): it declares no run parameters.
const { runParameters: _declaredElsewhere, ...baseConfigShape } = baseAgentConfigSchema.shape;

const connectorAgentConfigSchemaDefinition = z.object({
  ...baseConfigShape,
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
  /** Derived on save from the blocks' typed `__call__`, never written by hand (ADR-226). */
  inputSchema: z.record(z.string(), z.unknown()).optional(),
  inputSchemaHash: z.string().optional(),
  inputSchemaUsedBy: connectorInputSchemaUsedBySchema.optional(),
  /** Set when the last save's derive kept the schema before it; cleared by the next good one. */
  inputSchemaIssue: connectorInputSchemaIssueSchema.optional(),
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
});
export interface ConnectorAgentConfigSchema extends Named<
  typeof connectorAgentConfigSchemaDefinition
> {}
export const connectorAgentConfigSchema: ConnectorAgentConfigSchema =
  connectorAgentConfigSchemaDefinition;
export type ConnectorAgentConfig = z.infer<typeof connectorAgentConfigSchema>;
