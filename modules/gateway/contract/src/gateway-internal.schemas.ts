import type { Named } from "@langwatch/module";
/**
 * Wire shapes the Go data plane sends to /api/internal/gateway; uses Go
 * naming (lower_snake_case), matches deployed gateway exactly.
 */
import { z } from "zod";

import { spendUsageSchema } from "./features/spend/gateway-spend.schemas.ts";
import { GUARDRAIL_WIRE_DIRECTIONS } from "./gateway-guardrail.ts";

/** The virtual key a data-plane node presents for exchange against a JWT. */
const gatewayInternalResolveKeySchemaDefinition = z.object({
  key_presented: z.string().min(1),
  /** The install presenting an `lwl_` license token; ignored for a virtual key. */
  instance_id: z.string().optional(),
  /** Which node asked. Recorded on the auth decision log, never enforced. */
  gateway_node_id: z.string().optional(),
});
export interface GatewayInternalResolveKeySchema extends Named<
  typeof gatewayInternalResolveKeySchemaDefinition
> {}
export const gatewayInternalResolveKeySchema: GatewayInternalResolveKeySchema =
  gatewayInternalResolveKeySchemaDefinition;

/** The provider row whose Codex session a 401 recovery re-mints against. */
const gatewayInternalCodexRefreshSchemaDefinition = z.object({
  provider_row_id: z.string().min(1),
});
export interface GatewayInternalCodexRefreshSchema extends Named<
  typeof gatewayInternalCodexRefreshSchemaDefinition
> {}
export const gatewayInternalCodexRefreshSchema: GatewayInternalCodexRefreshSchema =
  gatewayInternalCodexRefreshSchemaDefinition;

/** The key whose warm-cache configuration bundle is being revalidated. */
const gatewayInternalConfigParamsSchemaDefinition = z.object({
  vk_id: z.string().min(1),
});
export interface GatewayInternalConfigParamsSchema extends Named<
  typeof gatewayInternalConfigParamsSchemaDefinition
> {}
export const gatewayInternalConfigParamsSchema: GatewayInternalConfigParamsSchema =
  gatewayInternalConfigParamsSchemaDefinition;

/**
 * One guardrail verdict request. The direction vocabulary is the WIRE's,
 * deliberately not the stored Prisma enum: a mismatch here fails every real
 * call, and a guardrail that cannot answer falls open.
 */
const gatewayInternalGuardrailCheckSchemaDefinition = z.object({
  vk_id: z.string().min(1),
  project_id: z.string().min(1),
  gateway_request_id: z.string().optional(),
  direction: z.enum(GUARDRAIL_WIRE_DIRECTIONS),
  guardrail_ids: z.array(z.string()).default([]),
  content: z
    .object({
      messages: z.unknown().optional(),
      output: z.unknown().optional(),
      chunk: z.unknown().optional(),
      tools: z.unknown().optional(),
      mcps: z.unknown().optional(),
    })
    .optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});
export interface GatewayInternalGuardrailCheckSchema extends Named<
  typeof gatewayInternalGuardrailCheckSchemaDefinition
> {}
export const gatewayInternalGuardrailCheckSchema: GatewayInternalGuardrailCheckSchema =
  gatewayInternalGuardrailCheckSchemaDefinition;

/** The three commands the spend spine accepts, as the drainer names them. */
export const GATEWAY_INTERNAL_SPEND_COMMANDS = ["admitSpend", "confirmSpend", "failSpend"] as const;

export type GatewayInternalSpendCommandName = (typeof GATEWAY_INTERNAL_SPEND_COMMANDS)[number];

/**
 * One drained spend record. The payload is left unread here, validated
 * against the command's own schema after `project_id` maps to the tenant
 * id — a payload rejection is told apart from a malformed envelope.
 */
const gatewayInternalSpendCommandSchemaDefinition = z.object({
  command: z.enum(GATEWAY_INTERNAL_SPEND_COMMANDS),
  payload: z.record(z.string(), z.unknown()),
  /** Which pod drained it, and where in that pod's sequence — the gap detector's evidence. */
  pod_id: z.string().max(128).default(""),
  pod_seq: z.number().int().min(0).default(0),
});
export interface GatewayInternalSpendCommandSchema extends Named<
  typeof gatewayInternalSpendCommandSchemaDefinition
> {}
export const gatewayInternalSpendCommandSchema: GatewayInternalSpendCommandSchema =
  gatewayInternalSpendCommandSchemaDefinition;

export type GatewayInternalSpendCommandRecord = z.infer<typeof gatewayInternalSpendCommandSchema>;

/** A drain batch. Capped so one post cannot outgrow a single append transaction. */
const gatewayInternalSpendCommandBatchSchemaDefinition = z.object({
  records: z.array(gatewayInternalSpendCommandSchema).min(1).max(500),
});
export interface GatewayInternalSpendCommandBatchSchema extends Named<
  typeof gatewayInternalSpendCommandBatchSchemaDefinition
> {}
export const gatewayInternalSpendCommandBatchSchema: GatewayInternalSpendCommandBatchSchema =
  gatewayInternalSpendCommandBatchSchemaDefinition;

/** The realtime voice session a mint is booked against. */
const gatewayInternalReserveSessionSchemaDefinition = z.object({
  session_id: z.string().min(1).max(256),
  project_id: z.string().min(1).max(256),
  organization_id: z.string().min(1).max(256),
  virtual_key_id: z.string().min(1).max(256),
  model_provider_id: z.string().min(1).max(256),
  /**
   * The trace the mint's own span belongs to. Optional so a gateway that
   * predates this field, or a request with no trace context, still books.
   */
  trace_id: z.string().max(128).optional(),
  requested_model: z.string().max(512).optional(),
  vendor: z.enum(["openai", "elevenlabs", "gemini"]),
  agent_id: z.string().max(256).optional(),
  model: z.string().min(1).max(512),
  /** How the session is priced. A string, so a kind added later still books. */
  kind: z.string().min(1).max(32).optional(),
  metering: z.enum(["client", "gateway"]).optional(),
  transcription_model: z.string().min(1).max(512).optional(),
  /** The end user the mint was attributed to; every spend record of the session carries it. */
  end_user_id: z.string().max(512).optional(),
  /** Epoch milliseconds at which the minted credential stops opening a socket. */
  credential_expires_at: z.number().int().positive().optional(),
});
export interface GatewayInternalReserveSessionSchema extends Named<
  typeof gatewayInternalReserveSessionSchemaDefinition
> {}
export const gatewayInternalReserveSessionSchema: GatewayInternalReserveSessionSchema =
  gatewayInternalReserveSessionSchemaDefinition;

/**
 * A correlation or a terminal status on a booked session. Both fields are
 * optional alone; the refinement stops a project_id-only body from parsing
 * and 404ing as though the session were missing.
 */
const gatewayInternalPatchSessionSchemaDefinition = z
  .object({
    project_id: z.string().min(1).max(256),
    vendor_conversation_id: z.string().min(1).max(256).optional(),
    status: z.enum(["FAILED", "EXPIRED"]).optional(),
    reason: z.string().max(256).optional(),
    credential_expires_at: z.number().int().positive().optional(),
  })
  .refine(
    (body) => Boolean(body.vendor_conversation_id ?? body.status ?? body.credential_expires_at),
    { message: "a vendor_conversation_id, a credential expiry or a terminal status is required" },
  );
export interface GatewayInternalPatchSessionSchema extends Named<
  typeof gatewayInternalPatchSessionSchemaDefinition
> {}
export const gatewayInternalPatchSessionSchema: GatewayInternalPatchSessionSchema =
  gatewayInternalPatchSessionSchemaDefinition;

/**
 * What one booked session consumed. `virtual_key_id` is required: several
 * keys can point at one project, so the project alone doesn't say whose
 * session this is — spend belongs to the key that was admitted.
 */
const gatewayInternalReportUsageSchemaDefinition = z
  .object({
    project_id: z.string().min(1).max(256),
    virtual_key_id: z.string().min(1).max(256),
    /** Absent only on a bare close. */
    usage: spendUsageSchema.optional(),
    /** Names one report. Absent means `usage` is the session total and closes it. */
    report_key: z.string().min(1).max(256).optional(),
    /** Prices this report under another catalog id than the session's. */
    model: z.string().min(1).max(512).optional(),
    /** Prices this report under the session's transcription model, unless `model` names one. */
    priced_as: z.enum(["transcription"]).optional(),
    final: z.boolean().optional(),
    duration_ms: z.number().int().min(0).optional(),
    source: z.enum(["client", "gateway"]).optional(),
  })
  .refine((body) => body.usage !== undefined || body.final === true, {
    message: "usage is required unless the report only closes the session",
  });
export interface GatewayInternalReportUsageSchema extends Named<
  typeof gatewayInternalReportUsageSchemaDefinition
> {}
export const gatewayInternalReportUsageSchema: GatewayInternalReportUsageSchema =
  gatewayInternalReportUsageSchemaDefinition;

/** The booked session a patch or a usage report names. */
const gatewayInternalSessionParamsSchemaDefinition = z.object({
  session_id: z.string().min(1),
});
export interface GatewayInternalSessionParamsSchema extends Named<
  typeof gatewayInternalSessionParamsSchemaDefinition
> {}
export const gatewayInternalSessionParamsSchema: GatewayInternalSessionParamsSchema =
  gatewayInternalSessionParamsSchemaDefinition;

const gatewayInternalRefusalSchema = z.object({
  error: z
    .object({ type: z.string(), code: z.string(), message: z.string() })
    .catchall(z.unknown()),
});
const internalRefusals = {
  400: gatewayInternalRefusalSchema,
  401: gatewayInternalRefusalSchema,
  403: gatewayInternalRefusalSchema,
  404: gatewayInternalRefusalSchema,
  429: gatewayInternalRefusalSchema,
  501: gatewayInternalRefusalSchema,
  503: gatewayInternalRefusalSchema,
} as const;
export const gatewayInternalHealthAnswers = {
  ...internalRefusals,
  200: z.object({ status: z.literal("ok") }),
} as const;
export const gatewayInternalResolveKeyAnswers = {
  ...internalRefusals,
  200: z.object({
    jwt: z.string(),
    revision: z.string(),
    key_id: z.string(),
    display_prefix: z.string(),
  }),
} as const;
export const gatewayInternalCodexRefreshAnswers = {
  ...internalRefusals,
  /** Plain (`access_token`, `account_id`) or, to a gateway that offered its key, only `sealed`. */
  200: z.object({
    access_token: z.string().optional(),
    account_id: z.string().nullable().optional(),
    sealed: z.string().optional(),
  }),
} as const;
const gatewayInternalModelsParamsSchemaDefinition = z.object({ operation: z.string().min(1) });
export interface GatewayInternalModelsParamsSchema extends Named<
  typeof gatewayInternalModelsParamsSchemaDefinition
> {}
/** The LangWatch models operation a door call names: systemone, decisions or pii-detect/redact. */
export const gatewayInternalModelsParamsSchema: GatewayInternalModelsParamsSchema =
  gatewayInternalModelsParamsSchemaDefinition;
/** A models refusal that was still charged names the charge, so the caller sees what it paid. */
const gatewayInternalChargedRefusalSchema = z.object({
  ...gatewayInternalRefusalSchema.shape,
  usage: z
    .object({ input_tokens: z.number(), output_tokens: z.number(), cost_usd: z.number() })
    .optional(),
});
/** The LangWatch models door's answers: a JSON body per operation, or a refusal by code. */
export const gatewayInternalModelsAnswers = {
  200: z.object({}).catchall(z.unknown()),
  400: gatewayInternalRefusalSchema,
  402: gatewayInternalRefusalSchema,
  403: gatewayInternalRefusalSchema,
  404: gatewayInternalRefusalSchema,
  409: gatewayInternalRefusalSchema,
  413: gatewayInternalRefusalSchema,
  422: gatewayInternalChargedRefusalSchema,
  429: gatewayInternalRefusalSchema,
  503: gatewayInternalChargedRefusalSchema,
} as const;
// The bundle includes provider-specific config that the Go data plane interprets.
export const gatewayInternalConfigAnswers = {
  ...internalRefusals,
  200: z.object({}).catchall(z.unknown()),
  304: z.void(),
} as const;
export const gatewayInternalChangesAnswers = {
  ...internalRefusals,
  200: z.object({
    current_revision: z.string(),
    changes: z.array(
      z.object({
        kind: z.string(),
        virtual_key_id: z.string().nullable(),
        budget_id: z.string().nullable(),
        model_provider_id: z.string().nullable(),
        project_id: z.string().nullable(),
        revision: z.string(),
      }),
    ),
  }),
  204: z.void(),
} as const;
export const gatewayInternalGuardrailAnswers = {
  ...internalRefusals,
  200: z.object({
    decision: z.enum(["allow", "block", "modify"]),
    reason: z.string().nullable(),
    modified_content: z.record(z.string(), z.unknown()).nullable(),
    policies_triggered: z.array(z.string()),
    /** On a block no guardrail decided: the gateway answers 503 instead of 403. */
    no_verdict: z.literal(true).optional(),
    /** Beside no_verdict: the same call may get a verdict the next time. */
    retryable: z.literal(true).optional(),
    /** The guardrails that let the call through without a verdict, for the gateway's span. */
    failed_open: z.array(z.object({ id: z.string(), reason: z.string() })),
  }),
} as const;
export const gatewayInternalBucketSpendAnswers = {
  ...internalRefusals,
  200: z.object({ spent_micro_usd: z.number(), bucket: z.string().nullable() }),
} as const;
export const gatewayInternalSpendCommandsAnswers = {
  ...internalRefusals,
  200: z.object({
    accepted: z.number(),
    rejected: z.array(z.object({ index: z.number(), code: z.string() })),
  }),
} as const;
export const gatewayInternalReserveSessionAnswers = {
  ...internalRefusals,
  200: z.object({
    session_id: z.string(),
    status: z.literal("OPEN"),
    /** Present from the 20th session a blocking budget on the key has no usage report for. */
    unreported_sessions: z.object({ count: z.number().int().positive() }).optional(),
  }),
} as const;
export const gatewayInternalPatchSessionAnswers = {
  ...internalRefusals,
  200: z.object({ session_id: z.string(), updated: z.literal(true) }),
} as const;
export const gatewayInternalReportUsageAnswers = {
  ...internalRefusals,
  200: z.object({
    session_id: z.string(),
    status: z.enum(["recorded", "duplicate", "closed", "already_closed"]),
    /** This report as rated; zero for a duplicate or a closed session. */
    cost_nano_usd: z.number().int().min(0),
    /** Everything recorded for the session so far. */
    session_cost_nano_usd: z.number().int().min(0),
    budget: z.object({
      exceeded: z.boolean(),
      scope: z.string().optional(),
      budget_id: z.string().optional(),
      unknown: z.literal(true).optional(),
    }),
  }),
} as const;
export const gatewayInternalBootstrapAnswers = {
  ...internalRefusals,
  200: z.object({
    keys: z.array(
      z.object({
        jwt: z.string(),
        revision: z.string(),
        key_id: z.string(),
        display_prefix: z.string(),
        config: z.object({}).catchall(z.unknown()),
      }),
    ),
    next_page_token: z.string().nullable(),
    current_revision: z.string(),
  }),
} as const;

const gatewayInternalHeadersSchemaDefinition = z.object({
  "if-none-match": z.string().optional(),
  "x-langwatch-gateway-node": z.string().optional(),
  "x-langwatch-gateway-sealing-keys": z.string().optional(),
});
export interface GatewayInternalHeadersSchema extends Named<
  typeof gatewayInternalHeadersSchemaDefinition
> {}
export const gatewayInternalHeadersSchema: GatewayInternalHeadersSchema =
  gatewayInternalHeadersSchemaDefinition;
const gatewayInternalChangesQuerySchemaDefinition = z.object({
  organization_id: z.string().optional(),
  since: z.string().default("0"),
  timeout_s: z.string().default("10"),
});
export interface GatewayInternalChangesQuerySchema extends Named<
  typeof gatewayInternalChangesQuerySchemaDefinition
> {}
export const gatewayInternalChangesQuerySchema: GatewayInternalChangesQuerySchema =
  gatewayInternalChangesQuerySchemaDefinition;
const gatewayInternalBucketQuerySchemaDefinition = z.object({
  budget_id: z.string().default(""),
  end_user_id: z.string().default(""),
});
export interface GatewayInternalBucketQuerySchema extends Named<
  typeof gatewayInternalBucketQuerySchemaDefinition
> {}
export const gatewayInternalBucketQuerySchema: GatewayInternalBucketQuerySchema =
  gatewayInternalBucketQuerySchemaDefinition;

/* The credential a connected install presents on `/resolve-key` (ADR-156): `lwl_` and a SHA-256.
 * The gateway looks a key up by a second hash of it, so a stored hash is never a credential. */
export const LICENSE_TOKEN_PREFIX = "lwl_";

const LICENSE_TOKEN_SHAPE = /^lwl_[0-9a-f]{64}$/;

/** Whether a presented credential has the shape of a license token. */
export function isLicenseTokenShape(value: string): boolean {
  return LICENSE_TOKEN_SHAPE.test(value);
}

/** What a managed key stores and is looked up by: the SHA-256 of the whole token, as hex. */
export async function registryHashForToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
