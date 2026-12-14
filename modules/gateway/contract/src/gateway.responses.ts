import type { Named } from "@langwatch/module";
/**
 * Gateway tRPC response shapes, stated once in the contract for client
 * reading and development/test validation.
 */
import { z } from "zod";

import {
  gatewayCacheRuleActionSchema,
  gatewayCacheRuleMatchersSchema,
} from "./gateway-cache-rule.ts";
import { resourceMetadataSchema } from "./gateway.resource-metadata.ts";
import { virtualKeyProviderCredentialSummarySchema } from "./virtual-key-provider-credential.ts";

const virtualKeyScopeEntrySchema = z
  .object({ scopeType: z.enum(["ORGANIZATION", "TEAM", "PROJECT"]), scopeId: z.string() })
  .strict();

/** A virtual key, camelCased and secret-free: `displayPrefix`, never the plaintext key. */
const virtualKeyCamelDtoSchemaDefinition = z
  .object({
    id: z.string(),
    organizationId: z.string(),
    name: z.string(),
    description: z.string().nullable(),
    status: z.enum(["active", "disabled", "revoked"]),
    purpose: z.enum(["user", "langy"]),
    displayPrefix: z.string(),
    principalUserId: z.string().nullable(),
    traceProjectId: z.string().nullable(),
    traceProjectArchived: z.boolean(),
    principalUser: z
      .object({ name: z.string().nullable(), email: z.string().nullable() })
      .strict()
      .nullable(),
    externalId: z.string().nullable(),
    metadata: resourceMetadataSchema,
    scopes: z.array(virtualKeyScopeEntrySchema),
    routingPolicyId: z.string().nullable(),
    routingMode: z.enum(["NONE", "FALLBACK_ALL", "POLICY"]),
    config: z.unknown(),
    providerCredential: virtualKeyProviderCredentialSummarySchema.nullable(),
    revision: z.string(),
    createdAt: z.string(),
    updatedAt: z.string(),
    lastUsedAt: z.string().nullable(),
    revokedAt: z.string().nullable(),
    expiresAt: z.string().nullable(),
  })
  .strict();
export interface VirtualKeyCamelDtoSchema extends Named<
  typeof virtualKeyCamelDtoSchemaDefinition
> {}
export const virtualKeyCamelDtoSchema: VirtualKeyCamelDtoSchema =
  virtualKeyCamelDtoSchemaDefinition;
export type VirtualKeyCamelDtoResponse = z.infer<typeof virtualKeyCamelDtoSchema>;

/** A key was minted or rotated: the DTO, and the plaintext secret this one moment carries. */
const virtualKeyMintedSchemaDefinition = z
  .object({
    virtualKey: virtualKeyCamelDtoSchema,
    secret: z.string(),
    revealId: z.string().optional(),
    preview: z.string().optional(),
  })
  .strict();
export interface VirtualKeyMintedSchema extends Named<typeof virtualKeyMintedSchemaDefinition> {}
export const virtualKeyMintedSchema: VirtualKeyMintedSchema = virtualKeyMintedSchemaDefinition;
export type VirtualKeyMinted = z.infer<typeof virtualKeyMintedSchema>;

/** Spend per key this calendar month, and its own direct budget if it carries one. */
const virtualKeySpendThisMonthSchemaDefinition = z
  .object({
    virtualKeyId: z.string(),
    spentUsd: z.string(),
    requests: z.number(),
    budget: z
      .object({
        budgetId: z.string(),
        window: z.string(),
        limitUsd: z.string(),
        periodSpentUsd: z.string().nullable(),
        resetsAt: z.string(),
      })
      .strict()
      .nullable(),
  })
  .strict()
  .array();
export interface VirtualKeySpendThisMonthSchema extends Named<
  typeof virtualKeySpendThisMonthSchemaDefinition
> {}
export const virtualKeySpendThisMonthSchema: VirtualKeySpendThisMonthSchema =
  virtualKeySpendThisMonthSchemaDefinition;
export type VirtualKeySpendThisMonth = z.infer<typeof virtualKeySpendThisMonthSchema>;

/** Every budget that would constrain a key, existing or a create-drawer draft. */
const virtualKeyApplicableBudgetsSchemaDefinition = z
  .object({
    id: z.string(),
    name: z.string(),
    scopeType: z.string(),
    scopeId: z.string(),
    scopeLabel: z.string(),
    window: z.string(),
    limitUsd: z.string(),
    spentUsd: z.string(),
    onBreach: z.string(),
    timezone: z.string().nullable(),
    providerKey: z.string().nullable(),
    providerLabel: z.string().nullable(),
    isPerMember: z.boolean(),
    managedByVirtualKeyId: z.string().nullable(),
  })
  .strict()
  .array();
export interface VirtualKeyApplicableBudgetsSchema extends Named<
  typeof virtualKeyApplicableBudgetsSchemaDefinition
> {}
export const virtualKeyApplicableBudgetsSchema: VirtualKeyApplicableBudgetsSchema =
  virtualKeyApplicableBudgetsSchemaDefinition;
export type VirtualKeyApplicableBudgets = z.infer<typeof virtualKeyApplicableBudgetsSchema>;

/**
 * The cache-rule wire row. `modeEnum` keeps its historical name — browser
 * and CLI read it — though the canonical resource calls it `mode`;
 * timestamps travel as ISO strings, matching this transport's old DTO.
 */
const gatewayCacheRuleDtoSchemaDefinition = z
  .object({
    id: z.string(),
    organizationId: z.string(),
    name: z.string(),
    description: z.string().nullable(),
    priority: z.number().int(),
    enabled: z.boolean(),
    matchers: gatewayCacheRuleMatchersSchema,
    action: gatewayCacheRuleActionSchema,
    modeEnum: z.enum(["RESPECT", "FORCE", "DISABLE"]),
    archivedAt: z.string().nullable(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .strict();
export interface GatewayCacheRuleDtoSchema extends Named<
  typeof gatewayCacheRuleDtoSchemaDefinition
> {}
export const gatewayCacheRuleDtoSchema: GatewayCacheRuleDtoSchema =
  gatewayCacheRuleDtoSchemaDefinition;
export type GatewayCacheRuleDto = z.infer<typeof gatewayCacheRuleDtoSchema>;

/** The budget wire row: the stored fields plus the computed current period. */
const gatewayBudgetDtoSchema = z
  .object({
    id: z.string(),
    organizationId: z.string(),
    scopeType: z.string(),
    scopeId: z.string(),
    name: z.string(),
    description: z.string().nullable(),
    window: z.string(),
    onBreach: z.string(),
    limitUsd: z.string(),
    spentUsd: z.string(),
    timezone: z.string().nullable(),
    providerKey: z.string().nullable(),
    currentPeriodStartedAt: z.string(),
    resetsAt: z.string(),
    cycleAnchorAt: z.string().nullable(),
    lastResetAt: z.string().nullable(),
    archivedAt: z.string().nullable(),
    createdAt: z.string(),
    endUsersSeen: z.number().nullable(),
    endUsersOver: z.number().nullable(),
  })
  .strict();

const gatewayBudgetScopeTargetSchema = z
  .object({
    kind: z.string(),
    id: z.string(),
    name: z.string(),
    secondary: z.string().nullable(),
    projectSlug: z.string().nullable().optional(),
    memberCount: z.number().optional(),
  })
  .strict();

/** One budget row, enriched with what the list and detail screens render around it. */
const gatewayBudgetEnrichedSchema = gatewayBudgetDtoSchema.safeExtend({
  spendAvailable: z.boolean(),
  unreachableByAnyKey: z.boolean(),
  scopeTarget: gatewayBudgetScopeTargetSchema.nullable(),
  providerLabel: z.string().nullable(),
});

/** A page of budgets, with whether spend tracking itself is available at all. */
const gatewayBudgetListSchemaDefinition = z
  .object({
    spendAvailable: z.boolean(),
    budgets: z.array(gatewayBudgetEnrichedSchema),
  })
  .strict();
export interface GatewayBudgetListSchema extends Named<typeof gatewayBudgetListSchemaDefinition> {}
export const gatewayBudgetListSchema: GatewayBudgetListSchema = gatewayBudgetListSchemaDefinition;
export type GatewayBudgetList = z.infer<typeof gatewayBudgetListSchema>;

/** One budget in full, with its recent ledger entries. */
const gatewayBudgetDetailSchemaDefinition = gatewayBudgetEnrichedSchema
  .safeExtend({
    recentLedger: z.array(
      z
        .object({
          id: z.string(),
          virtualKeyId: z.string(),
          virtualKeyName: z.string(),
          virtualKeyPrefix: z.string(),
          amountUsd: z.string(),
          model: z.string(),
          status: z.string(),
          occurredAt: z.string(),
        })
        .strict(),
    ),
  })
  .strict();
export interface GatewayBudgetDetailSchema extends Named<
  typeof gatewayBudgetDetailSchemaDefinition
> {}
export const gatewayBudgetDetailSchema: GatewayBudgetDetailSchema =
  gatewayBudgetDetailSchemaDefinition;
export type GatewayBudgetDetailResponse = z.infer<typeof gatewayBudgetDetailSchema>;

/** The groups a per-member budget can target, with their sizes. */
const gatewayBudgetGroupTargetsSchemaDefinition = z
  .object({ id: z.string(), name: z.string(), memberCount: z.number() })
  .strict()
  .array();
export interface GatewayBudgetGroupTargetsSchema extends Named<
  typeof gatewayBudgetGroupTargetsSchemaDefinition
> {}
export const gatewayBudgetGroupTargetsSchema: GatewayBudgetGroupTargetsSchema =
  gatewayBudgetGroupTargetsSchemaDefinition;

/** A single budget, as `create`/`update`/`archive`/`reset` answer it. */
export const gatewayBudgetDtoResponseSchema = gatewayBudgetDtoSchema;

/** One spend event row, as the ledger stores it. */
const gatewaySpendEventRowSchemaDefinition = z
  .object({
    tenantId: z.string(),
    gatewayRequestId: z.string(),
    organizationId: z.string(),
    teamId: z.string(),
    virtualKeyId: z.string(),
    principalUserId: z.string(),
    endUserId: z.string(),
    traceId: z.string(),
    model: z.string(),
    providerKey: z.string(),
    requestType: z.string(),
    tokensInput: z.number(),
    tokensOutput: z.number(),
    tokensCacheRead: z.number(),
    tokensCacheWrite: z.number(),
    tokensReasoning: z.number(),
    tokensInputImage: z.number(),
    tokensOutputImage: z.number(),
    imageCount: z.number(),
    costNanoUsd: z.number(),
    costUsd: z.string(),
    rateVersion: z.string(),
    status: z.enum(["admitted", "confirmed", "failed", "settled"]),
    errorClass: z.string(),
    httpStatus: z.number(),
    needsReconciliation: z.boolean(),
    settleReason: z.string(),
    labels: z.array(z.string()),
    metadata: z.string(),
    durationMs: z.number(),
    occurredAt: z.date(),
  })
  .strict();
export interface GatewaySpendEventRowSchema extends Named<
  typeof gatewaySpendEventRowSchemaDefinition
> {}
export const gatewaySpendEventRowSchema: GatewaySpendEventRowSchema =
  gatewaySpendEventRowSchemaDefinition;

/** One page of the spend-event ledger, newest first. */
const gatewaySpendEventPageSchemaDefinition = z
  .object({
    rows: z.array(gatewaySpendEventRowSchema),
    nextCursor: z
      .object({ occurredAtMs: z.number(), gatewayRequestId: z.string() })
      .strict()
      .nullable(),
    virtualKeyNames: z.record(z.string(), z.string()),
    clickHouseDisabled: z.boolean(),
  })
  .strict();
export interface GatewaySpendEventPageSchema extends Named<
  typeof gatewaySpendEventPageSchemaDefinition
> {}
export const gatewaySpendEventPageSchema: GatewaySpendEventPageSchema =
  gatewaySpendEventPageSchemaDefinition;
export type GatewaySpendEventPage = z.infer<typeof gatewaySpendEventPageSchema>;

const gatewayUsageByModelSchema = z
  .object({ model: z.string(), totalUsd: z.string(), requests: z.number() })
  .strict();
const gatewayUsageByDaySchema = z
  .object({ day: z.string(), totalUsd: z.string(), requests: z.number() })
  .strict();

/** The Usage page's org-wide rollup, over the caller's visible keys. */
const gatewayUsageSummarySchemaDefinition = z
  .object({
    totalUsd: z.string(),
    totalRequests: z.number(),
    blockedRequests: z.number(),
    avgUsdPerRequest: z.string(),
    byVirtualKey: z.array(
      z
        .object({
          virtualKeyId: z.string(),
          name: z.string(),
          displayPrefix: z.string(),
          totalUsd: z.string(),
          requests: z.number(),
        })
        .strict(),
    ),
    byModel: z.array(gatewayUsageByModelSchema),
    byDay: z.array(gatewayUsageByDaySchema),
  })
  .strict();
export interface GatewayUsageSummarySchema extends Named<
  typeof gatewayUsageSummarySchemaDefinition
> {}
export const gatewayUsageSummarySchema: GatewayUsageSummarySchema =
  gatewayUsageSummarySchemaDefinition;
export type GatewayUsageSummary = z.infer<typeof gatewayUsageSummarySchema>;

/**
 * The Models Usage page's read over the ledger: a union, so a deployment without a ledger is an
 * answer of its own and never a zero. Our own cost is not on the wire.
 */
const langwatchModelsUsageSchemaDefinition = z.discriminatedUnion("outcome", [
  z.object({ outcome: z.literal("unavailable") }).strict(),
  z
    .object({
      outcome: z.literal("read"),
      /** Every project of the organization, or only the ones the caller may see. */
      coverage: z.enum(["organization", "visible_projects"]),
      totalUsd: z.string(),
      totalCalls: z.number(),
      byDay: z.array(
        z
          .object({ day: z.string(), model: z.string(), usd: z.string(), calls: z.number() })
          .strict(),
      ),
      byModel: z.array(
        z
          .object({
            model: z.string(),
            calls: z.number(),
            volume: z
              .object({ unit: z.enum(["input_tokens", "characters"]), amount: z.number() })
              .strict(),
            usd: z.string(),
          })
          .strict(),
      ),
      byProject: z.array(
        z
          .object({
            projectId: z.string(),
            name: z.string(),
            calls: z.number(),
            usd: z.string(),
          })
          .strict(),
      ),
    })
    .strict(),
]);
export interface GatewayLangWatchModelsUsageSchema extends Named<
  typeof langwatchModelsUsageSchemaDefinition
> {}
export const gatewayLangWatchModelsUsageSchema: GatewayLangWatchModelsUsageSchema =
  langwatchModelsUsageSchemaDefinition;
export type GatewayLangWatchModelsUsage = z.infer<typeof gatewayLangWatchModelsUsageSchema>;

/** One key's usage, with its 20 most recent debits. */
const gatewayVirtualKeyUsageSummarySchemaDefinition = z
  .object({
    totalUsd: z.string(),
    totalRequests: z.number(),
    blockedRequests: z.number(),
    avgUsdPerRequest: z.string(),
    byModel: z.array(gatewayUsageByModelSchema),
    byDay: z.array(gatewayUsageByDaySchema),
    recentDebits: z.array(
      z
        .object({
          id: z.string(),
          occurredAt: z.string(),
          model: z.string(),
          providerSlot: z.string().nullable(),
          amountUsd: z.string(),
          tokensInput: z.number(),
          tokensOutput: z.number(),
          durationMs: z.number().nullable(),
          status: z.string(),
        })
        .strict(),
    ),
  })
  .strict();
export interface GatewayVirtualKeyUsageSummarySchema extends Named<
  typeof gatewayVirtualKeyUsageSummarySchemaDefinition
> {}
export const gatewayVirtualKeyUsageSummarySchema: GatewayVirtualKeyUsageSummarySchema =
  gatewayVirtualKeyUsageSummarySchemaDefinition;
export type GatewayVirtualKeyUsageSummary = z.infer<typeof gatewayVirtualKeyUsageSummarySchema>;

/**
 * The /me budget banner's state: two shapes, and the bare one is not a degenerate case of
 * the other. It is what a caller with no personal workspace, no virtual key, or no
 * analytics store gets: no budget to describe.
 */
const gatewayPersonalBudgetSchemaDefinition = z.union([
  z.object({ status: z.literal("ok") }).strict(),
  z
    .object({
      status: z.enum(["ok", "warning", "exceeded"]),
      scope: z.string(),
      spentUsd: z.string(),
      limitUsd: z.string(),
      period: z.string(),
      /** Absent when the deployment publishes no base URL to link to. */
      requestIncreaseUrl: z.string().optional(),
      adminEmail: z.string().nullable(),
    })
    .strict(),
]);
export interface GatewayPersonalBudgetSchema extends Named<
  typeof gatewayPersonalBudgetSchemaDefinition
> {}
export const gatewayPersonalBudgetSchema: GatewayPersonalBudgetSchema =
  gatewayPersonalBudgetSchemaDefinition;
export type GatewayPersonalBudget = z.infer<typeof gatewayPersonalBudgetSchema>;

/* Casing at the REST wire seam: lower_snake_case (wire) and SCREAMING_SNAKE (stored). */
/** The wire spelling of a stored enum value: `"BLOCK"` becomes `"block"`. */
export function toWireEnum<T extends string>(value: T): Lowercase<T> {
  return value.toLowerCase() as Lowercase<T>;
}

/** The stored spelling of a wire enum value: `"block"` becomes `"BLOCK"`. */
export function toStoredEnum<T extends string>(value: T): Uppercase<T> {
  return value.toUpperCase() as Uppercase<T>;
}
