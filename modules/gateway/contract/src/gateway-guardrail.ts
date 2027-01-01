/**
 * The gateway's guardrails: what one holds, what it may run and what its evaluator reads.
 * @see dev/docs/adr/285-a-gateway-guardrail-names-its-evaluator-and-label.md
 */
import { HandledError } from "@langwatch/handled-error";
import type { Named } from "@langwatch/module";
import { z } from "zod";

/** Why an evaluator cannot run on the gateway. */
export const gatewayGuardrailRefusalSchema = z.enum([
  "llm_judge",
  "agent",
  "deterministic",
  /** A built-in evaluator that asks a language model, so it is as slow as an LLM judge. */
  "calls_language_model",
  "not_a_guardrail",
  /** Only an exact check that needs no code sandbox answers in a chunk's time. */
  "no_stream_chunks",
  "unknown_engine",
]);
export type GatewayGuardrailRefusal = z.infer<typeof gatewayGuardrailRefusalSchema>;

/** The two parts of the call in flight an evaluator can read. */
export const gatewayGuardrailSourceSchema = z.enum(["input", "output"]);
export type GatewayGuardrailSource = z.infer<typeof gatewayGuardrailSourceSchema>;

/** Which part of the call each of the evaluator's variables reads. */
const gatewayGuardrailVariablesSchemaDefinition = z.record(
  z.string().min(1).max(200),
  gatewayGuardrailSourceSchema,
);
export interface GatewayGuardrailVariablesSchema extends Named<
  typeof gatewayGuardrailVariablesSchemaDefinition
> {}
export const gatewayGuardrailVariablesSchema: GatewayGuardrailVariablesSchema =
  gatewayGuardrailVariablesSchemaDefinition;
export type GatewayGuardrailVariables = z.infer<typeof gatewayGuardrailVariablesSchema>;

const gatewayGuardrailFieldSchema = z.object({ name: z.string(), isOptional: z.boolean() });
export type GatewayGuardrailField = z.infer<typeof gatewayGuardrailFieldSchema>;

/** One evaluator as a guardrail may run it, at a label or the latest version. */
const gatewayGuardrailEvaluatorSchemaDefinition = z.object({
  id: z.string(),
  name: z.string(),
  slug: z.string().nullable(),
  /** The engine's kind; null when this release does not know it. */
  engineKind: z.string().nullable(),
  /** Whether it judges each chunk of a streamed answer; the others judge the whole answer. */
  judgesChunks: z.boolean(),
  /** Whether it detects personal data, which has a price of its own. */
  detectsPii: z.boolean(),
  /** Null when it can run on the gateway; "llm_judge" when it can only after the model call. */
  refusal: gatewayGuardrailRefusalSchema.nullable(),
  /** The deploy labels a guardrail can pin. */
  labels: z.array(z.string()),
  /** The variables the evaluator reads that a call in flight can fill. */
  fields: z.array(gatewayGuardrailFieldSchema),
});
export interface GatewayGuardrailEvaluatorSchema extends Named<
  typeof gatewayGuardrailEvaluatorSchemaDefinition
> {}
export const gatewayGuardrailEvaluatorSchema: GatewayGuardrailEvaluatorSchema =
  gatewayGuardrailEvaluatorSchemaDefinition;
export type GatewayGuardrailEvaluator = z.infer<typeof gatewayGuardrailEvaluatorSchema>;

export const gatewayGuardrailDirectionSchema = z.enum(["PRE", "POST", "STREAM_CHUNK"]);

/**
 * The directions the Go data plane sends, per contract 4.6 — deliberately
 * NOT the stored Prisma values: conflating the two vocabularies is what
 * broke the guardrail check endpoint before. The REST family parses these.
 */
export const GUARDRAIL_WIRE_DIRECTIONS = ["request", "response", "stream_chunk"] as const;

export type GuardrailWireDirection = (typeof GUARDRAIL_WIRE_DIRECTIONS)[number];
export const gatewayGuardrailFailureModeSchema = z.enum(["FAIL_OPEN", "FAIL_CLOSED"]);

/**
 * Guardrail direction and failure mode: named types for browser label maps,
 * isolated from Prisma server implementation.
 */
export type GatewayGuardrailDirection = z.infer<typeof gatewayGuardrailDirectionSchema>;
export type GatewayGuardrailFailureMode = z.infer<typeof gatewayGuardrailFailureModeSchema>;

const gatewayGuardrailResourceSchemaDefinition = z.object({
  id: z.string(),
  projectId: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  evaluatorId: z.string(),
  /** The deploy label the evaluator runs at; null runs its latest version. */
  evaluatorLabel: z.string().nullable(),
  /** Which part of the call each variable reads; null on a guardrail made on a monitor. */
  variables: gatewayGuardrailVariablesSchema.nullable(),
  /** Whether the evaluator's guardrail monitor says what runs, not the guardrail itself. */
  usesMonitor: z.boolean(),
  direction: gatewayGuardrailDirectionSchema,
  failureMode: gatewayGuardrailFailureModeSchema,
  createdById: z.string().nullable(),
  updatedById: z.string().nullable(),
  archivedAt: z.date().nullable(),
  createdAt: z.date(),
  updatedAt: z.date(),
});
export interface GatewayGuardrailResourceSchema extends Named<
  typeof gatewayGuardrailResourceSchemaDefinition
> {}
export const gatewayGuardrailResourceSchema: GatewayGuardrailResourceSchema =
  gatewayGuardrailResourceSchemaDefinition;

export type GatewayGuardrailResource = z.infer<typeof gatewayGuardrailResourceSchema>;

/** A guardrail as the list shows it. */
const listedGatewayGuardrailSchemaDefinition = z.object({
  ...gatewayGuardrailResourceSchemaDefinition.shape,
  /** Whether the version it names detects personal data; false on a guardrail made on a monitor. */
  detectsPii: z.boolean(),
});
export interface ListedGatewayGuardrailSchema extends Named<
  typeof listedGatewayGuardrailSchemaDefinition
> {}
export const listedGatewayGuardrailSchema: ListedGatewayGuardrailSchema =
  listedGatewayGuardrailSchemaDefinition;
export type ListedGatewayGuardrail = z.infer<typeof listedGatewayGuardrailSchema>;

const gatewayGuardrailBundleEntrySchemaDefinition = z.object({
  id: z.string(),
  name: z.string(),
  evaluatorId: z.string(),
  evaluatorSlug: z.string().nullable(),
  direction: z.enum(["pre", "post", "stream_chunk"]),
  failureMode: z.enum(["fail_open", "fail_closed"]),
  /** Whether a check after the model call reads the request too, so the gateway sends it. */
  readsRequest: z.boolean(),
  /** On a streamed chunk: too slow for one, so the gateway holds the answer and checks it whole. */
  checksWholeAnswer: z.boolean(),
});
export interface GatewayGuardrailBundleEntrySchema extends Named<
  typeof gatewayGuardrailBundleEntrySchemaDefinition
> {}
export const gatewayGuardrailBundleEntrySchema: GatewayGuardrailBundleEntrySchema =
  gatewayGuardrailBundleEntrySchemaDefinition;

export type GatewayGuardrailBundleEntry = z.infer<typeof gatewayGuardrailBundleEntrySchema>;

const createGatewayGuardrailInputSchemaDefinition = z.object({
  projectId: z.string(),
  name: z.string().min(1).max(128),
  description: z.string().max(512).nullable().optional(),
  evaluatorId: z.string(),
  evaluatorLabel: z.string().min(1).max(64).nullable().optional(),
  variables: gatewayGuardrailVariablesSchema.optional(),
  direction: gatewayGuardrailDirectionSchema,
  failureMode: gatewayGuardrailFailureModeSchema.optional(),
  actorUserId: z.string(),
});
export interface CreateGatewayGuardrailInputSchema extends Named<
  typeof createGatewayGuardrailInputSchemaDefinition
> {}
export const createGatewayGuardrailInputSchema: CreateGatewayGuardrailInputSchema =
  createGatewayGuardrailInputSchemaDefinition;

const updateGatewayGuardrailInputSchemaDefinition = z.object({
  ...createGatewayGuardrailInputSchema.partial().shape,
  id: z.string(),
  projectId: z.string(),
  actorUserId: z.string(),
  /** The `updatedAt` the editor saw; the edit is refused when the guardrail changed after it. */
  seenUpdatedAt: z.date().optional(),
});
export interface UpdateGatewayGuardrailInputSchema extends Named<
  typeof updateGatewayGuardrailInputSchemaDefinition
> {}
export const updateGatewayGuardrailInputSchema: UpdateGatewayGuardrailInputSchema =
  updateGatewayGuardrailInputSchemaDefinition;

const archiveGatewayGuardrailInputSchemaDefinition = z.object({
  id: z.string(),
  projectId: z.string(),
  actorUserId: z.string(),
});
export interface ArchiveGatewayGuardrailInputSchema extends Named<
  typeof archiveGatewayGuardrailInputSchemaDefinition
> {}
export const archiveGatewayGuardrailInputSchema: ArchiveGatewayGuardrailInputSchema =
  archiveGatewayGuardrailInputSchemaDefinition;

export type CreateGatewayGuardrailInput = z.infer<typeof createGatewayGuardrailInputSchema>;
export type UpdateGatewayGuardrailInput = z.infer<typeof updateGatewayGuardrailInputSchema>;
export type ArchiveGatewayGuardrailInput = z.infer<typeof archiveGatewayGuardrailInputSchema>;

/** What exists when the check runs: no reply before the model call, only text in a chunk. */
export function gatewayGuardrailSourcesOf(
  direction: GatewayGuardrailDirection,
): readonly [GatewayGuardrailSource, ...GatewayGuardrailSource[]] {
  if (direction === "PRE") return ["input"];
  return direction === "POST" ? ["output", "input"] : ["output"];
}

/**
 * Whether the evaluator can run at this point of the call; the refusal is null when it can. An LLM
 * judge takes seconds, so it runs only on the answer, never before the model's first token.
 */
export function readGatewayGuardrailRefusal({
  refusal,
  judgesChunks,
  direction,
}: Pick<GatewayGuardrailEvaluator, "refusal" | "judgesChunks"> & {
  direction: GatewayGuardrailDirection;
}): Pick<GatewayGuardrailEvaluator, "refusal"> {
  if (refusal && refusal !== "llm_judge") return { refusal };
  if (direction === "POST") return { refusal: null };
  if (direction === "PRE") return { refusal };
  return { refusal: judgesChunks ? null : "no_stream_chunks" };
}

/**
 * The variables a new guardrail starts with: each reads the part it is named after. A specialised
 * model after the model call checks the reply alone, as the request was checked before the call.
 */
export function defaultGatewayGuardrailVariables({
  fields,
  direction,
  engineKind,
}: {
  fields: readonly GatewayGuardrailField[];
  direction: GatewayGuardrailDirection;
  engineKind: string | null;
}): GatewayGuardrailVariables {
  const sources = gatewayGuardrailSourcesOf(direction);
  const hasOutput = fields.some(({ name }) => name === "output");
  const variables = new Map<string, GatewayGuardrailSource>();
  for (const { name, isOptional } of fields) {
    if (name === "input" && engineKind === "specialised" && direction !== "PRE") {
      if (!hasOutput) variables.set(name, "output");
      continue;
    }
    const named = sources.find((source) => source === name);
    if (named) variables.set(name, named);
    else if (!isOptional && name !== "output" && sources.length === 1) {
      variables.set(name, sources[0]);
    }
  }
  return Object.fromEntries(variables);
}

/** The variables that cannot be filled, each with what to change; empty when all can. */
export function gatewayGuardrailVariableProblems({
  variables,
  fields,
  direction,
}: {
  variables: GatewayGuardrailVariables;
  fields: readonly GatewayGuardrailField[];
  direction: GatewayGuardrailDirection;
}): Record<string, string> {
  const sources = gatewayGuardrailSourcesOf(direction);
  const problems = new Map<string, string>();
  for (const [name, source] of Object.entries(variables)) {
    if (!fields.some((field) => field.name === name)) {
      problems.set(name, `The evaluator has no variable named ${name}.`);
    } else if (!sources.includes(source)) {
      problems.set(
        name,
        source === "output"
          ? "The output exists only after the model call."
          : "A stream chunk carries no input.",
      );
    }
  }
  for (const { name, isOptional } of fields) {
    if (!isOptional && !Object.hasOwn(variables, name)) {
      problems.set(name, `Choose what ${name} reads.`);
    }
  }
  if (Object.keys(variables).length === 0 && problems.size === 0) {
    const [first] = fields;
    problems.set(
      first?.name ?? "input",
      first
        ? "Choose at least one variable to check."
        : "This version has no variable that reads the call. Choose another evaluator.",
    );
  }
  return Object.fromEntries(problems);
}

export class GatewayGuardrailNotFoundError extends HandledError {
  declare readonly code: "gateway_guardrail_not_found";

  constructor() {
    super("gateway_guardrail_not_found", "Guardrail not found", {
      httpStatus: 404,
      fault: "customer",
    });
    this.name = "GatewayGuardrailNotFoundError";
  }
}

export class GatewayGuardrailEvaluatorInvalidError extends HandledError {
  declare readonly code: "gateway_guardrail_evaluator_invalid";

  constructor() {
    super(
      "gateway_guardrail_evaluator_invalid",
      "The evaluator must be enabled for this project and set to run as a guardrail",
      { httpStatus: 400, fault: "customer" },
    );
    this.name = "GatewayGuardrailEvaluatorInvalidError";
  }
}

/** The guardrail was saved by someone else after this edit read it. */
export class GatewayGuardrailChangedError extends HandledError {
  declare readonly code: "gateway_guardrail_changed";

  constructor() {
    super("gateway_guardrail_changed", "The guardrail changed since this edit read it", {
      httpStatus: 409,
      fault: "customer",
    });
    this.name = "GatewayGuardrailChangedError";
  }
}

/** Keys run the guardrail at the point of the call it has now; `meta.keys` names them. */
export class GatewayGuardrailDirectionInUseError extends HandledError {
  declare readonly code: "gateway_guardrail_direction_in_use";

  constructor(keys: readonly string[]) {
    super(
      "gateway_guardrail_direction_in_use",
      "Virtual keys run this guardrail where it is now in the call",
      { httpStatus: 409, fault: "customer", meta: { keys } },
    );
    this.name = "GatewayGuardrailDirectionInUseError";
  }
}

/** The evaluator's engine does not run on the gateway; `meta.reason` says why. */
export class GatewayGuardrailEngineNotAllowedError extends HandledError {
  declare readonly code: "gateway_guardrail_engine_not_allowed";

  constructor(reason: GatewayGuardrailRefusal) {
    super(
      "gateway_guardrail_engine_not_allowed",
      reason === "llm_judge"
        ? "An LLM judge does not run before the model call. Set a decision model in Settings > Model Providers, under Default Models, Instant Evals, then choose it in the evaluator, or run the guardrail after the model call."
        : "This evaluator cannot run at this point of a call on the gateway",
      { httpStatus: 400, fault: "customer", meta: { reason } },
    );
    this.name = "GatewayGuardrailEngineNotAllowedError";
  }
}

/** Variables that cannot be filled from the call; `meta.fieldErrors` names each one. */
export class GatewayGuardrailVariablesInvalidError extends HandledError {
  declare readonly code: "gateway_guardrail_variables_invalid";

  constructor(problems: Readonly<Record<string, string>>) {
    super(
      "gateway_guardrail_variables_invalid",
      "Some of the evaluator's variables have nothing to read",
      {
        httpStatus: 400,
        fault: "customer",
        meta: {
          fieldErrors: Object.fromEntries(
            Object.entries(problems).map(([name, problem]) => [name, [problem]]),
          ),
        },
      },
    );
    this.name = "GatewayGuardrailVariablesInvalidError";
  }
}

export class GatewayGuardrailProjectNotFoundError extends HandledError {
  declare readonly code: "gateway_guardrail_project_not_found";

  constructor() {
    super("gateway_guardrail_project_not_found", "Project not found", {
      httpStatus: 404,
      fault: "customer",
    });
    this.name = "GatewayGuardrailProjectNotFoundError";
  }
}
