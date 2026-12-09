/**
 * A Scenario Connector's input schema from its blocks' typed code (ADR-226): the fixed program the
 * code runner imports the blocks with, how its answer reads, and how a save stores what it found.
 * @see modules/agent/specs/scenario-connector-agent.feature
 */

import {
  AgentParameterInvalidError,
  CONNECTOR_BLOCK_KINDS,
  type ConnectorBlock,
  type ConnectorBlockKind,
  type ConnectorInputSchemaDerivation,
  type ConnectorInputSchemaIssue,
} from "@langwatch/agent-contract";
import {
  type Code,
  type End,
  type Entry,
  type Field,
  LATEST_SPEC_VERSION,
  type StudioClientEvent,
  type StudioWorkflow,
  type WorkflowRunAnswer,
} from "@langwatch/workflow-contract";
import { z } from "zod";

/** The code node's id; its outputs are the derive's answer. */
export const CONNECTOR_DERIVE_NODE_ID = "connector_derive";

/** How long the code runner may import the blocks for, top-level statements included. */
const CONNECTOR_DERIVE_TIMEOUT_MS = 10_000;

/** The engine's error type for code stopped at its time limit. */
const CODE_BLOCK_TIMEOUT = "code_block_timeout";

/** Imports each block without calling it; the SDK it ships with reads and merges the signatures. */
export const CONNECTOR_DERIVE_PROGRAM = `from langwatch.agent._connector_block import derive_connector_schema


class Code:
    def __call__(self, input: dict):
        return derive_connector_schema(input["blocks"])
`;

export type ConnectorBlocks = Partial<Record<ConnectorBlockKind, ConnectorBlock>> & {
  call: ConnectorBlock;
};

/**
 * The `entry -> code -> end` run that derives a connector's schema. It carries the blocks' code
 * and nothing else: no secret, no state, no params and no run key, so no block can reach out as
 * the project.
 */
export function connectorDeriveEvent({
  blocks,
  workflowId,
  traceId,
}: {
  blocks: ConnectorBlocks;
  workflowId: string;
  traceId: string;
}): StudioClientEvent {
  const input = {
    // A list: the code runner's maps do not keep the order the run calls the blocks in.
    blocks: CONNECTOR_BLOCK_KINDS.flatMap((kind) => {
      const block = blocks[kind];
      return block ? [{ kind, code: block.code }] : [];
    }),
  };
  const inputField: Field = { identifier: "input", type: "dict" };
  const entry: Entry = {
    name: "Entry",
    outputs: [inputField],
    entry_selection: "first",
    train_size: 1,
    test_size: 0,
    seed: 42,
  };
  const code: Code = {
    name: "ConnectorDerive",
    cls: "Code",
    inputs: [{ ...inputField, value: input }],
    outputs: [],
    parameters: [
      { identifier: "code", type: "code", value: CONNECTOR_DERIVE_PROGRAM },
      { identifier: "timeout_ms", type: "int", value: CONNECTOR_DERIVE_TIMEOUT_MS },
    ],
  };
  const end: End = { name: "End", inputs: [] };
  const workflow: StudioWorkflow = {
    workflow_id: workflowId,
    spec_version: LATEST_SPEC_VERSION,
    name: "Scenario Connector input schema",
    icon: "🔧",
    description: "Reads a Scenario Connector's run parameters from its blocks' code",
    version: "1.0",
    template_adapter: "default",
    enable_tracing: false,
    nodes: [
      { id: "entry", type: "entry", position: { x: 0, y: 0 }, data: entry },
      { id: CONNECTOR_DERIVE_NODE_ID, type: "code", position: { x: 200, y: 0 }, data: code },
      { id: "end", type: "end", position: { x: 400, y: 0 }, data: end },
    ],
    edges: [
      {
        id: `entry-${CONNECTOR_DERIVE_NODE_ID}-input`,
        source: "entry",
        sourceHandle: "outputs.input",
        target: CONNECTOR_DERIVE_NODE_ID,
        targetHandle: "inputs.input",
        type: "default",
      },
    ],
    state: {},
  };
  return {
    type: "execute_flow",
    payload: {
      trace_id: traceId,
      workflow,
      inputs: [{ input }],
      manual_execution_mode: false,
      do_not_trace: true,
      run_evaluations: false,
    },
  };
}

const blockKindSchema = z.enum(CONNECTOR_BLOCK_KINDS);
const schemaObject = z.record(z.string(), z.unknown());

/** What the derive program answers; a block's code could bend it, so it is read, not trusted. */
const deriveOutputsSchema = z.object({
  blocks: z.partialRecord(blockKindSchema, schemaObject).default({}),
  errors: z
    .array(
      z.object({
        block: blockKindSchema.optional(),
        line: z.number().int().positive().optional(),
        message: z.string(),
      }),
    )
    .optional(),
  conflict: z
    .object({ parameter: z.string(), blocks: z.array(blockKindSchema), reason: z.string() })
    .optional(),
  inputSchema: z
    .object({ type: z.literal("object"), properties: schemaObject })
    .catchall(z.unknown())
    .optional(),
  inputSchemaHash: z.string().optional(),
  usedBy: z.array(z.object({ name: z.string(), blocks: z.array(blockKindSchema) })).optional(),
});

type EngineError = { type?: string; message?: string };
type EngineNode = { outputs?: unknown; error?: EngineError } | null | undefined;

type DeriveOutputs = z.infer<typeof deriveOutputsSchema>;

/** The derive run's answer as what it found about the blocks. */
export function connectorDerivationOf(answer: WorkflowRunAnswer): ConnectorInputSchemaDerivation {
  const node = answer.nodes?.[CONNECTOR_DERIVE_NODE_ID] as EngineNode;
  if (answer.status === "error") return runnerFailure(node?.error ?? answer.error);
  const parsed = deriveOutputsSchema.safeParse(node?.outputs);
  if (!parsed.success) return unavailable("its answer was out of shape");
  const [error] = parsed.data.errors ?? [];
  if (error) return blockFailure(error);
  if (parsed.data.conflict) return conflictOf(parsed.data.conflict);
  return derivedOf(parsed.data);
}

function runnerFailure(error: EngineError | undefined): ConnectorInputSchemaDerivation {
  if (error?.type !== CODE_BLOCK_TIMEOUT) {
    return unavailable(error?.message ?? error?.type ?? "no error detail");
  }
  return failed({
    reason: "timed_out",
    message: `Reading the blocks did not finish within ${CONNECTOR_DERIVE_TIMEOUT_MS / 1000} s.`,
  });
}

function blockFailure(
  error: NonNullable<DeriveOutputs["errors"]>[number],
): ConnectorInputSchemaDerivation {
  const where = error.block ? `The ${error.block} block` : "The blocks";
  const at = error.line ? ` at line ${error.line}` : "";
  return failed({
    reason: "code_error",
    ...(error.block ? { block: error.block } : {}),
    ...(error.line ? { line: error.line } : {}),
    message: `${where} could not be read${at}: ${error.message}`,
  });
}

function conflictOf(
  conflict: NonNullable<DeriveOutputs["conflict"]>,
): ConnectorInputSchemaDerivation {
  const { parameter, blocks, reason } = conflict;
  return {
    status: "conflict",
    parameter,
    blocks,
    message: `The ${blocks.join(" and ")} blocks declare "${parameter}" unalike: it ${reason}. A run has one value per name, so declare it alike.`,
  };
}

function derivedOf({
  blocks,
  inputSchema,
  inputSchemaHash,
  usedBy = [],
}: DeriveOutputs): ConnectorInputSchemaDerivation {
  if (!inputSchema) return unavailable("its answer had no input schema");
  const typed = Object.keys(inputSchema.properties).length > 0;
  return {
    status: "derived",
    blocks,
    inputSchema: typed ? inDeclaredOrder({ inputSchema, usedBy }) : null,
    ...(typed && inputSchemaHash ? { inputSchemaHash } : {}),
    usedBy: Object.fromEntries(usedBy.map(({ name, blocks: kinds }) => [name, kinds])),
  };
}

/** The code runner's map loses the order the blocks declare their inputs in; `usedBy` keeps it. */
function inDeclaredOrder({
  inputSchema,
  usedBy,
}: {
  inputSchema: Record<string, unknown> & { properties: Record<string, unknown> };
  usedBy: readonly { name: string }[];
}): Record<string, unknown> {
  const { properties } = inputSchema;
  const declared = usedBy.map(({ name }) => name).filter((name) => Object.hasOwn(properties, name));
  const rest = Object.keys(properties).filter((name) => !declared.includes(name));
  return {
    ...inputSchema,
    properties: Object.fromEntries([...declared, ...rest].map((name) => [name, properties[name]])),
  };
}

function failed(issue: ConnectorInputSchemaIssue): ConnectorInputSchemaDerivation {
  return { status: "failed", issue };
}

/** The derive could not run or answered nothing usable. */
export function unavailable(detail: string): ConnectorInputSchemaDerivation {
  return failed({
    reason: "unavailable",
    message: `The code runner could not read the blocks' parameters: ${detail}`,
  });
}

const DERIVED_KEYS = ["inputSchema", "inputSchemaHash", "inputSchemaUsedBy", "inputSchemaIssue"];

/**
 * A connector's config as a save stores it: the derived schema replaces what the write sent;
 * untyped blocks store none, and a failed derive keeps the stored one and says why.
 * @throws AgentParameterInvalidError when two blocks declare one input unalike.
 */
export function connectorConfigWithDerivation<Config extends Record<string, unknown>>({
  incoming,
  stored,
  derivation,
}: {
  incoming: Config;
  stored: unknown;
  derivation: ConnectorInputSchemaDerivation;
}): Config {
  const config = withoutKeys(incoming, DERIVED_KEYS) as Config;
  if (derivation.status === "conflict") {
    throw new AgentParameterInvalidError({
      name: derivation.parameter,
      reason: derivation.message,
    });
  }
  if (derivation.status === "failed") {
    const kept = isRecord(stored) ? pickKeys(stored, DERIVED_KEYS.slice(0, 3)) : {};
    return { ...config, ...kept, inputSchemaIssue: derivation.issue };
  }
  if (derivation.inputSchema === null) return config;
  return {
    ...config,
    inputSchema: derivation.inputSchema,
    ...(derivation.inputSchemaHash ? { inputSchemaHash: derivation.inputSchemaHash } : {}),
    inputSchemaUsedBy: derivation.usedBy,
  };
}

function withoutKeys(value: Record<string, unknown>, keys: readonly string[]) {
  return Object.fromEntries(Object.entries(value).filter(([key]) => !keys.includes(key)));
}

function pickKeys(value: Record<string, unknown>, keys: readonly string[]) {
  return Object.fromEntries(Object.entries(value).filter(([key]) => keys.includes(key)));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
