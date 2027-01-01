import { serializedHandledErrorSchema } from "@langwatch/handled-error";
import type { Named } from "@langwatch/module";
import { z } from "zod";

import { MODEL_ROLES } from "./catalog/model-feature-registry.ts";
import type { ModelImportOutcome } from "./model-listing-import.ts";

export const MODEL_PROVIDER_FEATURE_ID = "model-provider" as const;
export const DEFAULT_AZURE_API_VERSION = "2025-04-01-preview";
export const ROUTING_HANDLE_MAX_LENGTH = 32;
export const ROUTING_HANDLE_RULE = `A routing handle starts with a letter or a number, then uses only letters, numbers, hyphens and underscores, up to ${ROUTING_HANDLE_MAX_LENGTH} characters.`;
export const MODEL_PROVIDER_SCOPE_TYPES = ["ORGANIZATION", "TEAM", "PROJECT"] as const;
export const modelProviderScopeTypeSchema = z.enum(MODEL_PROVIDER_SCOPE_TYPES);
export type ModelProviderScopeType = z.infer<typeof modelProviderScopeTypeSchema>;

const modelProviderScopeSchemaDefinition = z
  .object({
    scopeType: modelProviderScopeTypeSchema,
    scopeId: z.string().min(1),
  })
  .strict();
export interface ModelProviderScopeSchema extends Named<
  typeof modelProviderScopeSchemaDefinition
> {}
export const modelProviderScopeSchema: ModelProviderScopeSchema =
  modelProviderScopeSchemaDefinition;
export type ModelProviderScope = z.infer<typeof modelProviderScopeSchema>;

const modelSchemaDefinition = z
  .object({
    id: z.string().min(1),
    label: z.string().min(1),
    type: z.enum(["chat", "embedding", "other"]),
    maxTokens: z.number().positive().nullable().optional(),
    supportedParameters: z.array(z.string()).optional(),
    multimodalInputs: z.array(z.enum(["image", "file", "audio"])).optional(),
  })
  .strict();
export interface ModelSchema extends Named<typeof modelSchemaDefinition> {}
export const modelSchema: ModelSchema = modelSchemaDefinition;
export type Model = z.infer<typeof modelSchema>;

const providerCredentialSchemaDefinition = z.record(z.string(), z.unknown());
export interface ProviderCredentialSchema extends Named<
  typeof providerCredentialSchemaDefinition
> {}
export const providerCredentialSchema: ProviderCredentialSchema =
  providerCredentialSchemaDefinition;
const modelProviderSchemaDefinition = z
  .object({
    id: z.string().min(1),
    organizationId: z.string().min(1),
    provider: z.string().min(1),
    name: z.string().min(1),
    enabled: z.boolean(),
    defaultModel: z.string().optional(),
    routingHandle: z.string().min(1).nullable(),
    scopes: z.array(modelProviderScopeSchema),
    customKeys: providerCredentialSchema.nullable(),
    customModels: z.array(modelSchema),
    customEmbeddingsModels: z.array(modelSchema),
    extraHeaders: z.array(z.object({ key: z.string(), value: z.string() }).strict()),
    rateLimitRpm: z.number().int().nonnegative().nullable(),
    rateLimitTpm: z.number().int().nonnegative().nullable(),
    rateLimitRpd: z.number().int().nonnegative().nullable(),
    fallbackPriorityGlobal: z.number().int().nullable(),
    rotationPolicy: z.literal("MANUAL").optional(),
    providerConfig: z.record(z.string(), z.unknown()).nullable(),
    /**
     * The operator's own list of models allowed to skip Langy's permission checks, as regular
     * expression sources. Null means the provider's registry default applies (ADR-129).
     */
    langySkipPermissionsModels: z.array(z.string()).nullable().optional(),
    /**
     * The ids the provider's model listing carried on the last save that imported from it. An id
     * here missing from the custom model lists was removed by the user, so no import adds it back.
     */
    lastListedModelIds: z.array(z.string()).nullable().optional(),
    deploymentMapping: z.record(z.string(), z.string()).nullable().optional(),
    healthStatus: z.enum(["UNKNOWN", "HEALTHY", "DEGRADED", "CIRCUIT_OPEN"]).optional(),
    circuitOpenedAt: z.date().nullable().optional(),
    lastHealthCheckAt: z.date().nullable().optional(),
    disabledAt: z.date().nullable().optional(),
    createdAt: z.date(),
    updatedAt: z.date(),
  })
  .strict();
export interface ModelProviderSchema extends Named<typeof modelProviderSchemaDefinition> {}
export const modelProviderSchema: ModelProviderSchema = modelProviderSchemaDefinition;
export type ModelProvider = z.infer<typeof modelProviderSchema>;

/** A save's answer: the stored row, and what it imported from the provider's model listing. */
export type ModelProviderSave = ModelProvider & { modelImport?: ModelImportOutcome };

const modelProviderSummarySchemaDefinition = modelProviderSchema
  .safeExtend({
    models: z.array(z.string()).nullable().optional(),
    embeddingsModels: z.array(z.string()).nullable().optional(),
    deploymentMapping: z.record(z.string(), z.string()).nullable().optional(),
    disabledByDefault: z.boolean().optional(),
    customKeys: providerCredentialSchema.nullable(),
    isSystem: z.boolean().default(false),
    embeddingsUnsupported: z.boolean().default(false),
  })
  .strict();
export interface ModelProviderSummarySchema extends Named<
  typeof modelProviderSummarySchemaDefinition
> {}
export const modelProviderSummarySchema: ModelProviderSummarySchema =
  modelProviderSummarySchemaDefinition;
export type ModelProviderSummary = z.infer<typeof modelProviderSummarySchema>;

/** Server-only provider value used to build model execution parameters. */
const modelProviderExecutionSchemaDefinition = modelProviderSchema
  .safeExtend({
    models: z.array(z.string()).nullable(),
    embeddingsModels: z.array(z.string()).nullable(),
    disabledByDefault: z.boolean().optional(),
    isSystem: z.boolean(),
    embeddingsUnsupported: z.boolean(),
    /** The address in the server's settings that calls go to, where the row saves none. */
    serverAddress: z.string().optional(),
  })
  .strict();
export interface ModelProviderExecutionSchema extends Named<
  typeof modelProviderExecutionSchemaDefinition
> {}
export const modelProviderExecutionSchema: ModelProviderExecutionSchema =
  modelProviderExecutionSchemaDefinition;
export type ModelProviderExecution = z.infer<typeof modelProviderExecutionSchema>;

/** Input for the server-side LiteLLM/NLP execution parameter preparation. */
const modelProviderExecutionPrepareInputSchemaDefinition = z
  .object({
    projectId: z.string().min(1),
    model: z.string().min(1),
  })
  .strict();
export interface ModelProviderExecutionPrepareInputSchema extends Named<
  typeof modelProviderExecutionPrepareInputSchemaDefinition
> {}
export const modelProviderExecutionPrepareInputSchema: ModelProviderExecutionPrepareInputSchema =
  modelProviderExecutionPrepareInputSchemaDefinition;
export type ModelProviderExecutionPrepareInput = z.infer<
  typeof modelProviderExecutionPrepareInputSchema
>;

/** Portable key/value parameters consumed by LiteLLM-compatible runners. */
const modelProviderExecutionParametersSchemaDefinition = z.record(z.string(), z.string());
export interface ModelProviderExecutionParametersSchema extends Named<
  typeof modelProviderExecutionParametersSchemaDefinition
> {}
export const modelProviderExecutionParametersSchema: ModelProviderExecutionParametersSchema =
  modelProviderExecutionParametersSchemaDefinition;
export type ModelProviderExecutionParameters = z.infer<
  typeof modelProviderExecutionParametersSchema
>;

/** A feature-owned structured prompt executed through the deployment's model proxy. */
export type ModelProviderStructuredGenerationInput = Readonly<{
  projectId: string;
  featureKey: string;
  system: string;
  prompt: string;
  schema: z.ZodType;
  timeoutMs: number;
  maxRetries: number;
}>;

/** One message of a feature-owned text completion. */
export type ModelProviderTextMessage = Readonly<{ role: "user" | "assistant"; content: string }>;

/** A feature-owned plain-text completion, run on the feature's configured model. */
export type ModelProviderTextGenerationInput = Readonly<{
  projectId: string;
  featureKey: string;
  system: string;
  messages: readonly ModelProviderTextMessage[];
  /** Runs this model instead of the feature's cascade, as a caller's fallback. */
  model?: string;
  maxOutputTokens?: number;
  maxRetries?: number;
  temperature?: number;
  reasoningEffort?: "low" | "medium" | "high";
}>;

/** Texts to embed with a feature's configured embeddings model (ADR-262). */
export type ModelProviderEmbeddingInput = Readonly<{
  projectId: string;
  featureKey: string;
  texts: readonly string[];
  /** The online evaluation the call is made for, which its spend row names (ADR-275). */
  onlineEvaluation?: SpendOnlineEvaluation | undefined;
  signal?: JudgeCallSignal;
}>;

/** One vector per text, in order; the model that ran, the tokens it read and what they cost. */
export type ModelProviderEmbeddingResult = Readonly<{
  embeddings: number[][];
  /** The model that ran, provider prefixed. */
  model: string;
  tokens: number;
  /** Null when no project rule and no catalogue rate prices the model. */
  costUsd: number | null;
}>;

const modelProviderTenantInputSchemaDefinition = z
  .object({
    projectId: z.string().min(1).optional(),
    organizationId: z.string().min(1).optional(),
  })
  .strict()
  .refine((value) => Boolean(value.projectId || value.organizationId), {
    message: "Either projectId or organizationId is required.",
  });
export interface ModelProviderTenantInputSchema extends Named<
  typeof modelProviderTenantInputSchemaDefinition
> {}
export const modelProviderTenantInputSchema: ModelProviderTenantInputSchema =
  modelProviderTenantInputSchemaDefinition;
export type ModelProviderTenantInput = z.infer<typeof modelProviderTenantInputSchema>;

/** The API key and person a write came in as: where a new row's lineage starts (ADR-210). */
const modelProviderRequesterSchemaDefinition = z
  .object({ apiKeyId: z.string().min(1).nullable(), userId: z.string().min(1).nullable() })
  .strict();
export interface ModelProviderRequesterSchema extends Named<
  typeof modelProviderRequesterSchemaDefinition
> {}
export const modelProviderRequesterSchema: ModelProviderRequesterSchema =
  modelProviderRequesterSchemaDefinition;
export type ModelProviderRequester = z.infer<typeof modelProviderRequesterSchema>;

/**
 * One extra header a save sends. A header without a value keeps the value stored under
 * `storedKey` (its own name when left out), so a stored value never has to travel back.
 * Rule: specs/model-providers/provider-configuration.feature.
 */
const modelProviderHeaderWriteSchemaDefinition = z.object({
  key: z.string(),
  value: z.string().optional(),
  storedKey: z.string().optional(),
});
export interface ModelProviderHeaderWriteSchema extends Named<
  typeof modelProviderHeaderWriteSchemaDefinition
> {}
export const modelProviderHeaderWriteSchema: ModelProviderHeaderWriteSchema =
  modelProviderHeaderWriteSchemaDefinition;
export type ModelProviderHeaderWrite = z.infer<typeof modelProviderHeaderWriteSchema>;

const modelProviderWriteInputSchemaDefinition = modelProviderTenantInputSchema
  .safeExtend({
    id: z.string().min(1).optional(),
    actorId: z.string().min(1).optional(),
    provider: z.string().min(1),
    name: z.string().trim().min(1).max(128).optional(),
    enabled: z.boolean(),
    defaultModel: z.string().optional(),
    customKeys: providerCredentialSchema.nullable().optional(),
    customModels: z.array(modelSchema).nullable().optional(),
    customEmbeddingsModels: z.array(modelSchema).nullable().optional(),
    /** Secret credential fields to remove; an empty or masked field never removes one. */
    clearedSecrets: z.array(z.string()).optional(),
    extraHeaders: z.array(modelProviderHeaderWriteSchema).nullable().optional(),
    routingHandle: z.string().max(32).nullable().optional(),
    langySkipPermissionsModels: z.array(z.string()).nullable().optional(),
    scopes: z.array(modelProviderScopeSchema).min(1).optional(),
    rateLimitRpm: z.number().int().nonnegative().nullable().optional(),
    rateLimitTpm: z.number().int().nonnegative().nullable().optional(),
    rateLimitRpd: z.number().int().nonnegative().nullable().optional(),
    fallbackPriorityGlobal: z.number().int().nullable().optional(),
    providerConfig: z.record(z.string(), z.unknown()).nullable().optional(),
    requestedBy: modelProviderRequesterSchema.optional(),
  })
  .strict();
export interface ModelProviderWriteInputSchema extends Named<
  typeof modelProviderWriteInputSchemaDefinition
> {}
export const modelProviderWriteInputSchema: ModelProviderWriteInputSchema =
  modelProviderWriteInputSchemaDefinition;
export type ModelProviderWriteInput = z.infer<typeof modelProviderWriteInputSchema>;

const modelProviderDeleteInputSchemaDefinition = modelProviderTenantInputSchema
  .safeExtend({
    id: z.string().min(1).optional(),
    actorId: z.string().min(1).optional(),
    provider: z.string().min(1),
  })
  .strict();
export interface ModelProviderDeleteInputSchema extends Named<
  typeof modelProviderDeleteInputSchemaDefinition
> {}
export const modelProviderDeleteInputSchema: ModelProviderDeleteInputSchema =
  modelProviderDeleteInputSchemaDefinition;
export type ModelProviderDeleteInput = z.infer<typeof modelProviderDeleteInputSchema>;

const modelProviderListProjectInputSchemaDefinition = z
  .object({ projectId: z.string().min(1) })
  .strict();
export interface ModelProviderListProjectInputSchema extends Named<
  typeof modelProviderListProjectInputSchemaDefinition
> {}
export const modelProviderListProjectInputSchema: ModelProviderListProjectInputSchema =
  modelProviderListProjectInputSchemaDefinition;
export type ModelProviderListProjectInput = z.infer<typeof modelProviderListProjectInputSchema>;
const modelDefaultSnapshotInputSchemaDefinition = z
  .object({ projectId: z.string().min(1), actorId: z.string().min(1).optional() })
  .strict();
export interface ModelDefaultSnapshotInputSchema extends Named<
  typeof modelDefaultSnapshotInputSchemaDefinition
> {}
export const modelDefaultSnapshotInputSchema: ModelDefaultSnapshotInputSchema =
  modelDefaultSnapshotInputSchemaDefinition;
export type ModelDefaultSnapshotInput = z.infer<typeof modelDefaultSnapshotInputSchema>;
const modelProviderListOrganizationInputSchemaDefinition = z
  .object({ organizationId: z.string().min(1) })
  .strict();
export interface ModelProviderListOrganizationInputSchema extends Named<
  typeof modelProviderListOrganizationInputSchemaDefinition
> {}
export const modelProviderListOrganizationInputSchema: ModelProviderListOrganizationInputSchema =
  modelProviderListOrganizationInputSchemaDefinition;
export type ModelProviderListOrganizationInput = z.infer<
  typeof modelProviderListOrganizationInputSchema
>;

const modelProviderTestConnectionInputSchemaDefinition = modelProviderTenantInputSchema
  .safeExtend({
    actorId: z.string().min(1).optional(),
    modelProviderId: z.string().min(1),
  })
  .strict();
export interface ModelProviderTestConnectionInputSchema extends Named<
  typeof modelProviderTestConnectionInputSchemaDefinition
> {}
export const modelProviderTestConnectionInputSchema: ModelProviderTestConnectionInputSchema =
  modelProviderTestConnectionInputSchemaDefinition;
export type ModelProviderTestConnectionInput = z.infer<
  typeof modelProviderTestConnectionInputSchema
>;

/**
 * Why a credential check never reached the provider. These used to be indistinguishable from a
 * pass, which was safe for exactly as long as the answer stayed inside the save path: a skip
 * should not block a save, so `valid: true` was the right thing to return.
 */
export const modelProviderUncheckedReasonSchema = z.enum([
  /** Complex or non-probeable auth — AWS, gcloud, subscription-key services. */
  "provider_not_probeable",
  /** The stored key came back as the masked placeholder, not a credential. */
  "credential_masked",
  /** Nothing is stored and no environment variable supplies one. */
  "no_credential",
  /** No endpoint is known or configured, so there is nowhere to ask. */
  "no_endpoint",
  /** Not a provider in the registry. */
  "unknown_provider",
]);
export type ModelProviderUncheckedReason = z.infer<typeof modelProviderUncheckedReasonSchema>;

/**
 * The answer to "does this credential work". Three verdicts, not two, and the third is why this
 * type lives in the contract rather than behind the service that produces it.
 * no is a successful question, and ADR-045 reserves throwing for the absence
 */
const modelProviderCredentialVerdictSchemaDefinition = z.discriminatedUnion("outcome", [
  z.object({ outcome: z.literal("verified"), valid: z.literal(true) }).strict(),
  z
    .object({
      outcome: z.literal("refused"),
      valid: z.literal(false),
      domainError: serializedHandledErrorSchema,
    })
    .strict(),
  z
    .object({
      outcome: z.literal("unchecked"),
      valid: z.literal(true),
      reason: modelProviderUncheckedReasonSchema,
    })
    .strict(),
]);
export interface ModelProviderCredentialVerdictSchema extends Named<
  typeof modelProviderCredentialVerdictSchemaDefinition
> {}
export const modelProviderCredentialVerdictSchema: ModelProviderCredentialVerdictSchema =
  modelProviderCredentialVerdictSchemaDefinition;
export type ModelProviderCredentialVerdict = z.infer<typeof modelProviderCredentialVerdictSchema>;

const modelProviderCodexStatusInputSchemaDefinition = z
  .object({
    projectId: z.string().min(1),
  })
  .strict();
export interface ModelProviderCodexStatusInputSchema extends Named<
  typeof modelProviderCodexStatusInputSchemaDefinition
> {}
export const modelProviderCodexStatusInputSchema: ModelProviderCodexStatusInputSchema =
  modelProviderCodexStatusInputSchemaDefinition;
export type ModelProviderCodexStatusInput = z.infer<typeof modelProviderCodexStatusInputSchema>;

const modelProviderCodexStatusSchemaDefinition = z.discriminatedUnion("connected", [
  z.object({ connected: z.literal(false) }).strict(),
  z
    .object({
      connected: z.literal(true),
      providerId: z.string().min(1),
      plan: z.string(),
    })
    .strict(),
]);
export interface ModelProviderCodexStatusSchema extends Named<
  typeof modelProviderCodexStatusSchemaDefinition
> {}
export const modelProviderCodexStatusSchema: ModelProviderCodexStatusSchema =
  modelProviderCodexStatusSchemaDefinition;
export type ModelProviderCodexStatus = z.infer<typeof modelProviderCodexStatusSchema>;

/** Internal gateway recovery for a Codex provider credential. */
const modelProviderCodexGatewayRefreshInputSchemaDefinition = z
  .object({ providerRowId: z.string().min(1) })
  .strict();
export interface ModelProviderCodexGatewayRefreshInputSchema extends Named<
  typeof modelProviderCodexGatewayRefreshInputSchemaDefinition
> {}
export const modelProviderCodexGatewayRefreshInputSchema: ModelProviderCodexGatewayRefreshInputSchema =
  modelProviderCodexGatewayRefreshInputSchemaDefinition;
export type ModelProviderCodexGatewayRefreshInput = z.infer<
  typeof modelProviderCodexGatewayRefreshInputSchema
>;

const modelProviderCodexGatewayRefreshSchemaDefinition = z.discriminatedUnion("status", [
  z
    .object({
      status: z.literal("refreshed"),
      accessToken: z.string().min(1),
      accountId: z.string(),
    })
    .strict(),
  z.object({ status: z.literal("not_connected") }).strict(),
  z.object({ status: z.literal("session_expired") }).strict(),
]);
export interface ModelProviderCodexGatewayRefreshSchema extends Named<
  typeof modelProviderCodexGatewayRefreshSchemaDefinition
> {}
export const modelProviderCodexGatewayRefreshSchema: ModelProviderCodexGatewayRefreshSchema =
  modelProviderCodexGatewayRefreshSchemaDefinition;
export type ModelProviderCodexGatewayRefresh = z.infer<
  typeof modelProviderCodexGatewayRefreshSchema
>;

const modelProviderApiKeyValidationInputSchemaDefinition = modelProviderTenantInputSchema
  .safeExtend({
    provider: z.string().min(1),
    customKeys: providerCredentialSchema,
  })
  .strict();
export interface ModelProviderApiKeyValidationInputSchema extends Named<
  typeof modelProviderApiKeyValidationInputSchemaDefinition
> {}
export const modelProviderApiKeyValidationInputSchema: ModelProviderApiKeyValidationInputSchema =
  modelProviderApiKeyValidationInputSchemaDefinition;
export type ModelProviderApiKeyValidationInput = z.infer<
  typeof modelProviderApiKeyValidationInputSchema
>;

const modelProviderApiKeyValidationSchemaDefinition = z
  .object({ valid: z.boolean(), message: z.string().optional() })
  .strict();
export interface ModelProviderApiKeyValidationSchema extends Named<
  typeof modelProviderApiKeyValidationSchemaDefinition
> {}
export const modelProviderApiKeyValidationSchema: ModelProviderApiKeyValidationSchema =
  modelProviderApiKeyValidationSchemaDefinition;
export type ModelProviderApiKeyValidation = z.infer<typeof modelProviderApiKeyValidationSchema>;

export const modelDefaultScopeSchema = modelProviderScopeSchema;
export type ModelDefaultScope = ModelProviderScope;
const modelDefaultConfigSchemaDefinition = z
  .object({
    id: z.string().min(1),
    config: z.record(z.string(), z.string()),
    scopes: z.array(modelDefaultScopeSchema),
    authorId: z.string().nullable(),
    createdAt: z.date(),
    updatedAt: z.date().optional(),
    organizationId: z.string().min(1).optional(),
  })
  .strict();
export interface ModelDefaultConfigSchema extends Named<
  typeof modelDefaultConfigSchemaDefinition
> {}
export const modelDefaultConfigSchema: ModelDefaultConfigSchema =
  modelDefaultConfigSchemaDefinition;
export type ModelDefaultConfig = z.infer<typeof modelDefaultConfigSchema>;

const modelDefaultEffectiveSchemaDefinition = z
  .object({
    model: z.string().min(1),
    source: z.enum(["feature_override", "role_default", "inferred"]),
    scope: z.enum(["project", "team", "organization"]).nullable(),
    inferredFromProvider: z.string().optional(),
  })
  .strict();
export interface ModelDefaultEffectiveSchema extends Named<
  typeof modelDefaultEffectiveSchemaDefinition
> {}
export const modelDefaultEffectiveSchema: ModelDefaultEffectiveSchema =
  modelDefaultEffectiveSchemaDefinition;
export type ModelDefaultEffective = z.infer<typeof modelDefaultEffectiveSchema>;

const modelDefaultConfigSnapshotSchemaDefinition = z
  .object({
    id: z.string().min(1),
    config: z.record(z.string(), z.string()),
    createdAt: z.date(),
    updatedAt: z.date(),
    authorId: z.string().nullable(),
    scopes: z.array(
      z
        .object({
          type: modelProviderScopeTypeSchema,
          id: z.string().min(1),
          name: z.string(),
        })
        .strict(),
    ),
  })
  .strict();
export interface ModelDefaultConfigSnapshotSchema extends Named<
  typeof modelDefaultConfigSnapshotSchemaDefinition
> {}
export const modelDefaultConfigSnapshotSchema: ModelDefaultConfigSnapshotSchema =
  modelDefaultConfigSnapshotSchemaDefinition;
export type ModelDefaultConfigSnapshot = z.infer<typeof modelDefaultConfigSnapshotSchema>;

const modelDefaultAvailableScopesSchemaDefinition = z
  .object({
    organization: z.object({ id: z.string(), name: z.string() }).nullable(),
    teams: z.array(z.object({ id: z.string(), name: z.string() }).strict()),
    projects: z.array(z.object({ id: z.string(), name: z.string(), teamId: z.string() }).strict()),
  })
  .strict();
export interface ModelDefaultAvailableScopesSchema extends Named<
  typeof modelDefaultAvailableScopesSchemaDefinition
> {}
export const modelDefaultAvailableScopesSchema: ModelDefaultAvailableScopesSchema =
  modelDefaultAvailableScopesSchemaDefinition;
export type ModelDefaultAvailableScopes = z.infer<typeof modelDefaultAvailableScopesSchema>;

const modelDefaultFeatureSchemaDefinition = z
  .object({
    key: z.string(),
    role: z.enum(MODEL_ROLES),
    displayName: z.string(),
    description: z.string(),
  })
  .strict();
export interface ModelDefaultFeatureSchema extends Named<
  typeof modelDefaultFeatureSchemaDefinition
> {}
export const modelDefaultFeatureSchema: ModelDefaultFeatureSchema =
  modelDefaultFeatureSchemaDefinition;
export type ModelDefaultFeature = z.infer<typeof modelDefaultFeatureSchema>;

const modelDefaultSnapshotSchemaDefinition = z
  .object({
    projectId: z.string(),
    teamId: z.string().nullable(),
    organizationId: z.string().nullable(),
    organizationName: z.string().nullable(),
    effective: z.record(z.string(), modelDefaultEffectiveSchema.nullable()),
    configs: z.array(modelDefaultConfigSnapshotSchema),
    available: modelDefaultAvailableScopesSchema,
    features: z.array(modelDefaultFeatureSchema),
  })
  .strict();
export interface ModelDefaultSnapshotSchema extends Named<
  typeof modelDefaultSnapshotSchemaDefinition
> {}
export const modelDefaultSnapshotSchema: ModelDefaultSnapshotSchema =
  modelDefaultSnapshotSchemaDefinition;
export type ModelDefaultSnapshot = z.infer<typeof modelDefaultSnapshotSchema>;

const modelDefaultResolveInputSchemaDefinition = z
  .object({ projectId: z.string().min(1), featureKey: z.string().min(1) })
  .strict();
export interface ModelDefaultResolveInputSchema extends Named<
  typeof modelDefaultResolveInputSchemaDefinition
> {}
export const modelDefaultResolveInputSchema: ModelDefaultResolveInputSchema =
  modelDefaultResolveInputSchemaDefinition;
export type ModelDefaultResolveInput = z.infer<typeof modelDefaultResolveInputSchema>;

export const modelProviderResolutionScopeSchema = z.enum(["project", "team", "organization"]);
export type ModelProviderResolutionScope = z.infer<typeof modelProviderResolutionScopeSchema>;
export const modelProviderResolutionSourceSchema = z.enum(["feature_override", "role_default"]);
export type ModelProviderResolutionSource = z.infer<typeof modelProviderResolutionSourceSchema>;
const modelProviderResolutionFeatureSchemaDefinition = z
  .object({
    key: z.string().min(1),
    role: z.enum(MODEL_ROLES),
    displayName: z.string().min(1),
    description: z.string(),
  })
  .strict();
export interface ModelProviderResolutionFeatureSchema extends Named<
  typeof modelProviderResolutionFeatureSchemaDefinition
> {}
export const modelProviderResolutionFeatureSchema: ModelProviderResolutionFeatureSchema =
  modelProviderResolutionFeatureSchemaDefinition;
const modelProviderResolutionSchemaDefinition = z
  .object({
    model: z.string().min(1),
    source: modelProviderResolutionSourceSchema,
    scope: modelProviderResolutionScopeSchema,
    feature: modelProviderResolutionFeatureSchema,
  })
  .strict();
export interface ModelProviderResolutionSchema extends Named<
  typeof modelProviderResolutionSchemaDefinition
> {}
export const modelProviderResolutionSchema: ModelProviderResolutionSchema =
  modelProviderResolutionSchemaDefinition;
export type ModelProviderResolution = z.infer<typeof modelProviderResolutionSchema>;
export const modelProviderAlternateResolutionSchema = modelProviderResolutionSchema;
export type ModelProviderAlternateResolution = ModelProviderResolution;
const modelDefaultAssignmentInputSchemaDefinition = z
  .object({
    scope: modelDefaultScopeSchema,
    key: z.string().min(1),
    model: z.string().min(1).nullable(),
    authorId: z.string().nullable().optional(),
    actorId: z.string().min(1).optional(),
  })
  .strict();
export interface ModelDefaultAssignmentInputSchema extends Named<
  typeof modelDefaultAssignmentInputSchemaDefinition
> {}
export const modelDefaultAssignmentInputSchema: ModelDefaultAssignmentInputSchema =
  modelDefaultAssignmentInputSchemaDefinition;
export type ModelDefaultAssignmentInput = z.infer<typeof modelDefaultAssignmentInputSchema>;
const modelDefaultConfigWriteInputSchemaDefinition = z
  .object({
    id: z.string().min(1).optional(),
    config: z.record(z.string(), z.string()).optional(),
    scopes: z.array(modelDefaultScopeSchema).optional(),
    authorId: z.string().nullable().optional(),
    actorId: z.string().min(1).optional(),
  })
  .strict();
export interface ModelDefaultConfigWriteInputSchema extends Named<
  typeof modelDefaultConfigWriteInputSchemaDefinition
> {}
export const modelDefaultConfigWriteInputSchema: ModelDefaultConfigWriteInputSchema =
  modelDefaultConfigWriteInputSchemaDefinition;
export type ModelDefaultConfigWriteInput = z.infer<typeof modelDefaultConfigWriteInputSchema>;

/**
 * The API key a model-defaults write arrived on. A key's own decision is its
 * scope restrictions intersected with what its owner may still do, which is
 * why the credential is carried instead of only the person behind it.
 */
const modelDefaultApiKeyPrincipalSchemaDefinition = z
  .object({
    apiKeyId: z.string().min(1),
    userId: z.string().nullable(),
    organizationId: z.string().min(1),
  })
  .strict();
export interface ModelDefaultApiKeyPrincipalSchema extends Named<
  typeof modelDefaultApiKeyPrincipalSchemaDefinition
> {}
export const modelDefaultApiKeyPrincipalSchema: ModelDefaultApiKeyPrincipalSchema =
  modelDefaultApiKeyPrincipalSchemaDefinition;
export type ModelDefaultApiKeyPrincipal = z.infer<typeof modelDefaultApiKeyPrincipalSchema>;

const modelDefaultApiKeyScopeCheckSchemaDefinition = z
  .object({
    apiKey: modelDefaultApiKeyPrincipalSchema,
    scopes: z.array(modelDefaultScopeSchema),
  })
  .strict();
export interface ModelDefaultApiKeyScopeCheckSchema extends Named<
  typeof modelDefaultApiKeyScopeCheckSchemaDefinition
> {}
export const modelDefaultApiKeyScopeCheckSchema: ModelDefaultApiKeyScopeCheckSchema =
  modelDefaultApiKeyScopeCheckSchemaDefinition;
export type ModelDefaultApiKeyScopeCheck = z.infer<typeof modelDefaultApiKeyScopeCheckSchema>;

const modelDefaultDeleteInputSchemaDefinition = z
  .object({ id: z.string().min(1), actorId: z.string().min(1).optional() })
  .strict();
export interface ModelDefaultDeleteInputSchema extends Named<
  typeof modelDefaultDeleteInputSchemaDefinition
> {}
export const modelDefaultDeleteInputSchema: ModelDefaultDeleteInputSchema =
  modelDefaultDeleteInputSchemaDefinition;
export type ModelDefaultDeleteInput = z.infer<typeof modelDefaultDeleteInputSchema>;

const modelDefaultInheritedValuesSchemaDefinition = z
  .object({
    inherited: z.record(z.string(), modelDefaultEffectiveSchema.nullable()),
    referenceScope: modelDefaultScopeSchema,
  })
  .strict();
export interface ModelDefaultInheritedValuesSchema extends Named<
  typeof modelDefaultInheritedValuesSchemaDefinition
> {}
export const modelDefaultInheritedValuesSchema: ModelDefaultInheritedValuesSchema =
  modelDefaultInheritedValuesSchemaDefinition;
export type ModelDefaultInheritedValues = z.infer<typeof modelDefaultInheritedValuesSchema>;

const modelCostSchemaDefinition = z
  .object({
    id: z.string().min(1),
    organizationId: z.string().min(1),
    projectId: z.string().nullable().optional(),
    scopeType: modelProviderScopeTypeSchema,
    scopeId: z.string().min(1),
    model: z.string().min(1),
    regex: z.string().min(1),
    inputCostPerToken: z.number().nullable(),
    outputCostPerToken: z.number().nullable(),
    cacheReadCostPerToken: z.number().nullable(),
    cacheCreationCostPerToken: z.number().nullable(),
    cacheCreation1hCostPerToken: z.number().nullable(),
    createdAt: z.date(),
    updatedAt: z.date(),
  })
  .strict();
export interface ModelCostSchema extends Named<typeof modelCostSchemaDefinition> {}
export const modelCostSchema: ModelCostSchema = modelCostSchemaDefinition;
export type ModelCost = z.infer<typeof modelCostSchema>;

/** The rates a call is priced at once its prompt passes `promptTokensAbove`; the rest stay base. */
const modelCostRateTierSchemaDefinition = z
  .object({
    promptTokensAbove: z.number().int().positive(),
    inputCostPerToken: z.number().optional(),
    outputCostPerToken: z.number().optional(),
    cacheReadCostPerToken: z.number().optional(),
    cacheCreationCostPerToken: z.number().optional(),
    cacheCreation1hCostPerToken: z.number().optional(),
    inputAudioCostPerToken: z.number().optional(),
  })
  .strict();
export interface ModelCostRateTierSchema extends Named<typeof modelCostRateTierSchemaDefinition> {}
export const modelCostRateTierSchema: ModelCostRateTierSchema = modelCostRateTierSchemaDefinition;
export type ModelCostRateTier = z.infer<typeof modelCostRateTierSchema>;

/** A catalog rate used to price one observed model invocation. */
const modelCostRateSchemaDefinition = z
  .object({
    model: z.string(),
    regex: z.string(),
    inputCostPerToken: z.number().optional(),
    outputCostPerToken: z.number().optional(),
    cacheReadCostPerToken: z.number().optional(),
    cacheCreationCostPerToken: z.number().optional(),
    cacheCreation1hCostPerToken: z.number().optional(),
    inputAudioCostPerToken: z.number().optional(),
    outputAudioCostPerToken: z.number().optional(),
    /** Audio read back from the prompt cache; unset, it prices at `cacheReadCostPerToken`. */
    cacheReadAudioCostPerToken: z.number().optional(),
    // Per-token rates for image tokens on the token-billed image models. OpenAI bills gpt-image
    // output image tokens at $30 to $40 per million against $5 for text input, so an image
    // priced off a flat token total comes out a fraction of what it cost. The counts these
    // price are disjoint from the text token counts and, unlike the audio rates, there is no
    // text fallback.
    inputImageCostPerToken: z.number().optional(),
    outputImageCostPerToken: z.number().optional(),
    inputCostPerCharacter: z.number().optional(),
    inputCostPerSecond: z.number().optional(),
    /** USD per web search tool call, billed apart from the tokens the search results add. */
    webSearchCostPerQuery: z.number().optional(),
    /** Long-context rates, lowest threshold first (model-price-long-context-tiers.feature). */
    tiers: z.array(modelCostRateTierSchema).optional(),
  })
  .strict();
export interface ModelCostRateSchema extends Named<typeof modelCostRateSchemaDefinition> {}
export const modelCostRateSchema: ModelCostRateSchema = modelCostRateSchemaDefinition;
export type ModelCostRate = z.infer<typeof modelCostRateSchema>;

/** A catalogue rate listed beside the stored rules; `projectId: ""` is main's wire for it. */
const modelCostCatalogueRowSchemaDefinition = modelCostRateSchema.safeExtend({
  projectId: z.literal(""),
});
export interface ModelCostCatalogueRowSchema extends Named<
  typeof modelCostCatalogueRowSchemaDefinition
> {}
export const modelCostCatalogueRowSchema: ModelCostCatalogueRowSchema =
  modelCostCatalogueRowSchemaDefinition;
export type ModelCostCatalogueRow = z.infer<typeof modelCostCatalogueRowSchema>;

/** One row of the model-costs listing: a stored rule (with an id) or a catalogue rate (without). */
const modelCostListRowSchemaDefinition = z.union([modelCostSchema, modelCostCatalogueRowSchema]);
export interface ModelCostListRowSchema extends Named<typeof modelCostListRowSchemaDefinition> {}
export const modelCostListRowSchema: ModelCostListRowSchema = modelCostListRowSchemaDefinition;
export type ModelCostListRow = z.infer<typeof modelCostListRowSchema>;

/** Canonical inputs for the shared trace/gateway model-pricing cascade. */
const modelCostEstimateInputSchemaDefinition = z
  .object({
    attrs: z.record(z.string(), z.unknown()),
    model: z.string().optional(),
    promptTokens: z.number().nullable(),
    completionTokens: z.number().nullable(),
    /** One call's prompt size, for counts summed over calls sharing a tier; 0 prices base. */
    promptTokensForTier: z.number().min(0).optional(),
  })
  .strict();
export interface ModelCostEstimateInputSchema extends Named<
  typeof modelCostEstimateInputSchemaDefinition
> {}
export const modelCostEstimateInputSchema: ModelCostEstimateInputSchema =
  modelCostEstimateInputSchemaDefinition;
export type ModelCostEstimateInput = z.infer<typeof modelCostEstimateInputSchema>;
const modelCostListInputSchemaDefinition = z.object({ projectId: z.string().min(1) }).strict();
export interface ModelCostListInputSchema extends Named<
  typeof modelCostListInputSchemaDefinition
> {}
export const modelCostListInputSchema: ModelCostListInputSchema =
  modelCostListInputSchemaDefinition;
export type ModelCostListInput = z.infer<typeof modelCostListInputSchema>;
const modelCostWriteInputSchemaDefinition = z
  .object({
    id: z.string().min(1).optional(),
    projectId: z.string().min(1),
    actorId: z.string().min(1).optional(),
    scopeType: modelProviderScopeTypeSchema.optional(),
    scopeId: z.string().min(1).optional(),
    model: z.string().min(1),
    regex: z.string().min(1),
    inputCostPerToken: z.number().nullable().optional(),
    outputCostPerToken: z.number().nullable().optional(),
    cacheReadCostPerToken: z.number().nullable().optional(),
    cacheCreationCostPerToken: z.number().nullable().optional(),
    cacheCreation1hCostPerToken: z.number().nullable().optional(),
  })
  .strict();
export interface ModelCostWriteInputSchema extends Named<
  typeof modelCostWriteInputSchemaDefinition
> {}
export const modelCostWriteInputSchema: ModelCostWriteInputSchema =
  modelCostWriteInputSchemaDefinition;
export type ModelCostWriteInput = z.infer<typeof modelCostWriteInputSchema>;
const modelCostDeleteInputSchemaDefinition = z
  .object({
    projectId: z.string().min(1),
    id: z.string().min(1),
    actorId: z.string().min(1).optional(),
  })
  .strict();
export interface ModelCostDeleteInputSchema extends Named<
  typeof modelCostDeleteInputSchemaDefinition
> {}
export const modelCostDeleteInputSchema: ModelCostDeleteInputSchema =
  modelCostDeleteInputSchemaDefinition;
export type ModelCostDeleteInput = z.infer<typeof modelCostDeleteInputSchema>;

const translateInputSchemaDefinition = z
  .object({ projectId: z.string().min(1), text: z.string().max(100_000) })
  .strict();
export interface TranslateInputSchema extends Named<typeof translateInputSchemaDefinition> {}
export const translateInputSchema: TranslateInputSchema = translateInputSchemaDefinition;
export type TranslateInput = z.infer<typeof translateInputSchema>;
const translateOutputSchemaDefinition = z.object({ translation: z.string() }).strict();
export interface TranslateOutputSchema extends Named<typeof translateOutputSchemaDefinition> {}
export const translateOutputSchema: TranslateOutputSchema = translateOutputSchemaDefinition;
export type TranslateOutput = z.infer<typeof translateOutputSchema>;

/** Whether any of a project's model providers is switched on. */
export function hasEnabledModelProvider(
  providers: Readonly<Record<string, { enabled: boolean }>>,
): boolean {
  return Object.values(providers).some((provider) => provider.enabled);
}

export const CODEX_OAUTH_ISSUER = "https://auth.openai.com";
export const CODEX_OAUTH_CLIENT_ID = "app_EMoamEEZ73f0CkXaXp7hrann";
export const CODEX_VERIFICATION_URL = `${CODEX_OAUTH_ISSUER}/codex/device`;
export const CODEX_SIGN_IN_TTL_MS = 10 * 60 * 1000;

const codexTokenKeysSchemaDefinition = z
  .object({
    CODEX_ACCESS_TOKEN: z.string().min(1),
    CODEX_REFRESH_TOKEN: z.string().min(1),
    CODEX_ID_TOKEN: z.string(),
    CODEX_ACCOUNT_ID: z.string(),
    CODEX_PLAN: z.string(),
    CODEX_EMAIL: z.string(),
    CODEX_TOKENS_SAVED_AT: z.string(),
  })
  .strict();
export interface CodexTokenKeysSchema extends Named<typeof codexTokenKeysSchemaDefinition> {}
export const codexTokenKeysSchema: CodexTokenKeysSchema = codexTokenKeysSchemaDefinition;
export type CodexTokenKeys = z.infer<typeof codexTokenKeysSchema>;

/** How long a judge's cached prompt prefix lasts at the provider (ADR-249). */
export const JUDGE_PROMPT_CACHE_TTLS = ["5m", "1h"] as const;
export type JudgePromptCacheTtl = (typeof JUDGE_PROMPT_CACHE_TTLS)[number];

/** One part of a judge message. Media arrives as base64 bytes the caller already resolved. */
const judgeContentPartSchemaDefinition = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("text"),
      text: z.string(),
      /** The prompt-cached prefix ends after this part, when the call asks for `promptCache`. */
      cacheBreakpoint: z.literal(true).optional(),
    })
    .strict(),
  z
    .object({ type: z.literal("image"), data: z.string().min(1), mediaType: z.string().min(1) })
    .strict(),
  z
    .object({ type: z.literal("audio"), data: z.string().min(1), mediaType: z.string().min(1) })
    .strict(),
]);
export interface JudgeContentPartSchema extends Named<typeof judgeContentPartSchemaDefinition> {}
export const judgeContentPartSchema: JudgeContentPartSchema = judgeContentPartSchemaDefinition;
export type JudgeContentPart = z.infer<typeof judgeContentPartSchema>;

/** The audio media types the execution proxy handle can send; any other clip is refused. */
export const JUDGE_AUDIO_MEDIA_TYPES: readonly string[] = ["audio/wav", "audio/mp3", "audio/mpeg"];

/** The media kinds a judge message may carry besides text. */
export type JudgeMediaKind = Exclude<JudgeContentPart["type"], "text">;

/** A user turn carries text and media; an assistant turn (a few-shot answer) carries text only. */
const judgeMessageSchemaDefinition = z.discriminatedUnion("role", [
  z.object({ role: z.literal("user"), content: z.array(judgeContentPartSchema).min(1) }).strict(),
  z.object({ role: z.literal("assistant"), content: z.string() }).strict(),
]);
export interface JudgeMessageSchema extends Named<typeof judgeMessageSchemaDefinition> {}
export const judgeMessageSchema: JudgeMessageSchema = judgeMessageSchemaDefinition;
export type JudgeMessage = z.infer<typeof judgeMessageSchema>;

/** Token quantities of one judge call, disjoint: `input` excludes the cached prompt tokens. */
const judgeUsageSchemaDefinition = z
  .object({
    inputTokens: z.number().int().min(0),
    cacheReadInputTokens: z.number().int().min(0),
    cacheWriteInputTokens: z.number().int().min(0),
    outputTokens: z.number().int().min(0),
    reasoningTokens: z.number().int().min(0),
  })
  .strict();
export interface JudgeUsageSchema extends Named<typeof judgeUsageSchemaDefinition> {}
export const judgeUsageSchema: JudgeUsageSchema = judgeUsageSchemaDefinition;
export type JudgeUsage = z.infer<typeof judgeUsageSchema>;

/** The caller's abort signal, as much of it as a judge call reads. */
export interface JudgeCallSignal {
  readonly aborted: boolean;
  readonly reason: unknown;
  addEventListener(type: "abort", listener: () => void, options?: { once?: boolean }): void;
}

/** The online evaluation a call is made for, as its spend row names it (ADR-275). */
export type SpendOnlineEvaluation = Readonly<{
  id: string;
  name: string;
  backfillId?: string | undefined;
}>;

/** One structured judge call (ADR-236). */
export type ModelProviderJudgeStructuredInput<Schema extends z.ZodType> = Readonly<{
  projectId: string;
  /** Names the caller in the spend ledger and resolves the model when `model` is absent. */
  featureKey: string;
  /** Runs this model instead of the feature's default: the evaluator's own model. */
  model?: string;
  system: string;
  messages: readonly JudgeMessage[];
  schema: Schema;
  timeoutMs: number;
  /** Stops the call early, on top of `timeoutMs`: the caller's own deadline. */
  signal?: JudgeCallSignal;
  maxRetries?: number;
  /** Left out where the catalogue says the resolved model refuses a temperature. */
  temperature?: number;
  /**
   * Temperature 0 where the catalogue says the resolved model accepts one and no `temperature`
   * is given; an explicit `temperature` wins. None where the model refuses one or is unknown.
   */
  deterministic?: boolean;
  /** Sent only to an OpenAI model that always reasons and lists it; elsewhere it is left out. */
  reasoningEffort?: string;
  /**
   * Prompt caching (ADR-249). `key` groups the calls that share a prefix where the provider routes
   * by one (OpenAI's `prompt_cache_key`). With `ttl`, the prefix up to the part marked
   * `cacheBreakpoint` (else the system turn) carries a cache marker that lasts that long.
   */
  promptCache?: Readonly<{ key: string; ttl?: JudgePromptCacheTtl }>;
  /** The online evaluation the call is made for, which its spend row names (ADR-275). */
  onlineEvaluation?: SpendOnlineEvaluation | undefined;
}>;

/** One read-only tool a judge may call before its verdict (ADR-293). */
export type JudgeTool = Readonly<{
  name: string;
  /** What the model reads to decide whether and how to call it. */
  description: string;
  inputSchema: z.ZodType;
  /**
   * The answer the model is given, for an input the schema accepted. What it throws never reaches
   * the model, which is told only that the tool could not be used.
   */
  answer(call: Readonly<{ id: string; input: unknown; signal: JudgeCallSignal }>): Promise<string>;
}>;

/** One model call of a judge with tools: what it asked for, how long it took and what it cost. */
export type JudgeStep = Readonly<{
  /** 1 for the first call. */
  number: number;
  startedAt: number;
  endedAt: number;
  usage: JudgeUsage;
  /** Null for the reasons a structured call's cost is null. */
  costUsd: number | null;
  /** The tools the model called; empty for a step that wrote text or gave the verdict. */
  toolCalls: readonly Readonly<{ id: string; name: string }>[];
}>;

/** A judge that calls tools until it submits its verdict (ADR-293). */
export type ModelProviderJudgeWithToolsInput<Schema extends z.ZodType> = Omit<
  ModelProviderJudgeStructuredInput<Schema>,
  "timeoutMs"
> &
  Readonly<{
    tools: readonly JudgeTool[];
    /** The most model calls; the last one may only submit the verdict. */
    maxSteps: number;
    /** The verdict is asked for once a call has read this many tokens. */
    maxReadTokens: number;
    /** How long the whole loop may take, its tools included. */
    timeoutMs: number;
    /** Called as each step ends, so a run that fails later still knows what it did. */
    onStep?: (step: JudgeStep) => void;
  }>;

/** What a judge with tools came to: its verdict, or why it gave none. */
export type ModelProviderJudgeWithToolsResult<Output> = Readonly<{
  model: string;
  /** The finished steps' cost together; null when one of them has no price. */
  costUsd: number | null;
}> &
  (
    | Readonly<{ outcome: "verdict"; object: Output }>
    | Readonly<{ outcome: "no_verdict"; reason: "steps_used" | "no_verdict_written" | "timed_out" }>
  );

/** The verdict parsed by the caller's schema, what the call used, and what it cost. */
export type ModelProviderJudgeStructuredResult<Output> = Readonly<{
  object: Output;
  /** The model that ran, provider prefixed. */
  model: string;
  usage: JudgeUsage;
  /**
   * Null when no project rule and no catalogue rate prices the model, no usage came back, or the
   * project's cost rules could not be read.
   */
  costUsd: number | null;
}>;
