import type { Named } from "@langwatch/module";
import { REDACTION_MARKER_ENTITIES, SECRET_MARKER_ENTITY } from "@langwatch/redaction/markers";
import { z } from "zod";

import { type PiiReadAround, piiReadAroundSchema } from "./data-privacy.pii-read-around.ts";

export const DATA_PRIVACY_FEATURE_ID = "data-privacy" as const;
export const CONTENT_CATEGORIES = ["input", "output", "system", "tools"] as const;
export type ContentCategory = (typeof CONTENT_CATEGORIES)[number];
export const DISPOSITIONS = ["capture", "restrict", "drop"] as const;
export type Disposition = (typeof DISPOSITIONS)[number];
export const PII_LEVELS = ["disabled", "essential", "strict", "custom"] as const;
export type PiiLevel = (typeof PII_LEVELS)[number];
/** The PII level as `/api/projects` names it: the scoped levels minus `custom`, upper-cased. */
export const dataPrivacyPiiRedactionLevelSchema = z.enum(["STRICT", "ESSENTIAL", "DISABLED"]);
export type DataPrivacyPiiRedactionLevel = z.infer<typeof dataPrivacyPiiRedactionLevelSchema>;
export const DATA_PRIVACY_SCOPE_TYPES = ["ORGANIZATION", "DEPARTMENT", "TEAM", "PROJECT"] as const;
export type DataPrivacyScopeType = (typeof DATA_PRIVACY_SCOPE_TYPES)[number];

const VALID_PII_ENTITIES = new Set(
  [...REDACTION_MARKER_ENTITIES].filter((entity) => entity !== SECRET_MARKER_ENTITY),
);

const audienceSchemaDefinition = z
  .object({
    admins: z.boolean().optional(),
    allMembers: z.boolean().optional(),
    members: z.boolean().optional(),
    viewers: z.boolean().optional(),
    projectOwner: z.boolean().optional(),
    groupIds: z.array(z.string()).optional(),
    /** ADR-208: API keys that read this content as Admins do. */
    apiKeyIds: z.array(z.string()).max(50).optional(),
  })
  .strict();
export interface AudienceSchema extends Named<typeof audienceSchemaDefinition> {}
export const audienceSchema: AudienceSchema = audienceSchemaDefinition;
export type Audience = z.infer<typeof audienceSchema>;

const categorySettingSchemaDefinition = z
  .object({ disposition: z.enum(DISPOSITIONS), audience: audienceSchema.optional() })
  .strict();
export interface CategorySettingSchema extends Named<typeof categorySettingSchemaDefinition> {}
export const categorySettingSchema: CategorySettingSchema = categorySettingSchemaDefinition;
export type CategorySetting = z.infer<typeof categorySettingSchema>;

export const CUSTOM_ATTRIBUTE_DISPOSITIONS = ["restrict", "drop"] as const;
export type CustomAttributeDisposition = (typeof CUSTOM_ATTRIBUTE_DISPOSITIONS)[number];
const customAttributeRuleSchemaDefinition = z
  .object({
    pattern: z.string().trim().min(1).max(256),
    disposition: z.enum(CUSTOM_ATTRIBUTE_DISPOSITIONS),
    audience: audienceSchema.optional(),
  })
  .strict();
export interface CustomAttributeRuleSchema extends Named<
  typeof customAttributeRuleSchemaDefinition
> {}
export const customAttributeRuleSchema: CustomAttributeRuleSchema =
  customAttributeRuleSchemaDefinition;
export type CustomAttributeRule = z.infer<typeof customAttributeRuleSchema>;

const dataPrivacyConfigSchemaDefinition = z
  .object({
    categories: z
      .object({
        input: categorySettingSchema.optional(),
        output: categorySettingSchema.optional(),
        system: categorySettingSchema.optional(),
        tools: categorySettingSchema.optional(),
      })
      .strict()
      .optional(),
    pii: z
      .object({
        level: z.enum(PII_LEVELS),
        entities: z
          .array(
            z.string().refine((entity) => VALID_PII_ENTITIES.has(entity), {
              message: "Unknown PII entity",
            }),
          )
          .max(64)
          .optional(),
        exceptPatterns: z.array(z.string().trim().min(1).max(512)).max(50).optional(),
        /** JSON keys whose string values alone go to the model; the rest keeps the floor. */
        fields: z.array(z.string().trim().min(1).max(128)).max(50).optional(),
        /** Content categories the model never sees; they keep the floor only. */
        skipCategories: z
          .array(z.enum(CONTENT_CATEGORIES))
          .max(CONTENT_CATEGORIES.length)
          .optional(),
        /** The model reads only the text around these patterns (ADR-278); Strict only. */
        readAround: piiReadAroundSchema.optional(),
      })
      .strict()
      .superRefine((pii, ctx) => {
        if (pii.readAround && pii.level !== "strict") {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: "Reading around patterns needs the strict PII level",
            path: ["readAround"],
          });
        }
        if (pii.level === "custom" && (!pii.entities || pii.entities.length === 0)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: "The custom PII level needs at least one entity",
            path: ["entities"],
          });
        }
        if (pii.level !== "custom" && pii.entities && pii.entities.length > 0) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: "Entities can only be set when the level is custom",
            path: ["entities"],
          });
        }
        if (pii.level === "disabled" && pii.exceptPatterns?.length) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: "Exception patterns need a PII level that redacts something",
            path: ["exceptPatterns"],
          });
        }
        const scopesModel = pii.level === "strict" || pii.level === "custom";
        for (const path of ["fields", "skipCategories"] as const) {
          if (!scopesModel && pii[path]?.length) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              message: "Model fields and skipped categories need the strict or custom PII level",
              path: [path],
            });
          }
        }
      })
      .optional(),
    secrets: z
      .object({ enabled: z.boolean(), customPatterns: z.array(z.string()).optional() })
      .strict()
      .optional(),
    customAttributes: z.array(customAttributeRuleSchema).max(50).optional(),
  })
  .strict();
export interface DataPrivacyConfigSchema extends Named<typeof dataPrivacyConfigSchemaDefinition> {}
export const dataPrivacyConfigSchema: DataPrivacyConfigSchema = dataPrivacyConfigSchemaDefinition;
export type DataPrivacyConfig = z.infer<typeof dataPrivacyConfigSchema>;

const resolvedAudienceSchemaDefinition = z
  .object({
    admins: z.boolean(),
    allMembers: z.boolean(),
    members: z.boolean(),
    viewers: z.boolean(),
    projectOwner: z.boolean(),
    groupIds: z.array(z.string()),
    apiKeyIds: z.array(z.string()),
  })
  .strict();
export interface ResolvedAudienceSchema extends Named<typeof resolvedAudienceSchemaDefinition> {}
export const resolvedAudienceSchema: ResolvedAudienceSchema = resolvedAudienceSchemaDefinition;
export type ResolvedAudience = z.infer<typeof resolvedAudienceSchema>;

const resolvedCategorySchemaDefinition = z
  .object({ disposition: z.enum(DISPOSITIONS), audience: resolvedAudienceSchema })
  .strict();
export interface ResolvedCategorySchema extends Named<typeof resolvedCategorySchemaDefinition> {}
export const resolvedCategorySchema: ResolvedCategorySchema = resolvedCategorySchemaDefinition;
export type ResolvedCategory = z.infer<typeof resolvedCategorySchema>;

const resolvedCustomAttributeRuleSchemaDefinition = z
  .object({
    pattern: z.string(),
    disposition: z.enum(CUSTOM_ATTRIBUTE_DISPOSITIONS),
    audience: resolvedAudienceSchema,
  })
  .strict();
export interface ResolvedCustomAttributeRuleSchema extends Named<
  typeof resolvedCustomAttributeRuleSchemaDefinition
> {}
export const resolvedCustomAttributeRuleSchema: ResolvedCustomAttributeRuleSchema =
  resolvedCustomAttributeRuleSchemaDefinition;
export type ResolvedCustomAttributeRule = z.infer<typeof resolvedCustomAttributeRuleSchema>;

/** Every field populated: the cascade's answer, never a partial rule. */
const resolvedDataPrivacySchemaDefinition = z
  .object({
    categories: z
      .object({
        input: resolvedCategorySchema,
        output: resolvedCategorySchema,
        system: resolvedCategorySchema,
        tools: resolvedCategorySchema,
      })
      .strict(),
    pii: z
      .object({
        level: z.enum(PII_LEVELS),
        entities: z.array(z.string()),
        exceptPatterns: z.array(z.string()),
        /** Absent when every text goes to the model whole, as with no field rule. */
        fields: z.array(z.string()).optional(),
        skipCategories: z.array(z.enum(CONTENT_CATEGORIES)).optional(),
        readAround: piiReadAroundSchema.optional(),
      })
      .strict(),
    secrets: z.object({ enabled: z.boolean(), customPatterns: z.array(z.string()) }).strict(),
    customAttributes: z.array(resolvedCustomAttributeRuleSchema),
  })
  .strict();
export interface ResolvedDataPrivacySchema extends Named<
  typeof resolvedDataPrivacySchemaDefinition
> {}
export const resolvedDataPrivacySchema: ResolvedDataPrivacySchema =
  resolvedDataPrivacySchemaDefinition;
export type ResolvedDataPrivacy = z.infer<typeof resolvedDataPrivacySchema>;

export const EMPTY_AUDIENCE: ResolvedAudience = {
  admins: false,
  allMembers: false,
  members: false,
  viewers: false,
  projectOwner: false,
  groupIds: [],
  apiKeyIds: [],
};
export const PLATFORM_DEFAULT_DATA_PRIVACY: ResolvedDataPrivacy = {
  categories: {
    input: { disposition: "capture", audience: { ...EMPTY_AUDIENCE } },
    output: { disposition: "capture", audience: { ...EMPTY_AUDIENCE } },
    system: { disposition: "capture", audience: { ...EMPTY_AUDIENCE } },
    tools: { disposition: "capture", audience: { ...EMPTY_AUDIENCE } },
  },
  pii: { level: "essential", entities: [], exceptPatterns: [] },
  secrets: { enabled: true, customPatterns: [] },
  customAttributes: [],
};
export function resolveAudience(audience?: Audience): ResolvedAudience {
  return {
    admins: audience?.admins ?? false,
    allMembers: audience?.allMembers ?? false,
    members: audience?.members ?? false,
    viewers: audience?.viewers ?? false,
    projectOwner: audience?.projectOwner ?? false,
    groupIds: audience?.groupIds ?? [],
    apiKeyIds: audience?.apiKeyIds ?? [],
  };
}

/** ADR-208: every key the content categories' audiences name, once each. */
export function namedApiKeyIds(config: DataPrivacyConfig | undefined): string[] {
  return [
    ...new Set(
      CONTENT_CATEGORIES.flatMap(
        (category) => config?.categories?.[category]?.audience?.apiKeyIds ?? [],
      ),
    ),
  ];
}

const dataPrivacyPolicySchemaDefinition = z
  .object({
    id: z.string().min(1),
    organizationId: z.string().min(1),
    scopeType: z.enum(DATA_PRIVACY_SCOPE_TYPES),
    scopeId: z.string().min(1),
    personalOnly: z.boolean(),
    config: dataPrivacyConfigSchema,
    createdAt: z.date(),
    updatedAt: z.date(),
  })
  .strict();
export interface DataPrivacyPolicySchema extends Named<typeof dataPrivacyPolicySchemaDefinition> {}
export const dataPrivacyPolicySchema: DataPrivacyPolicySchema = dataPrivacyPolicySchemaDefinition;
export type DataPrivacyPolicy = z.infer<typeof dataPrivacyPolicySchema>;

const dataPrivacyRowSchemaDefinition = z
  .object({
    scopeType: z.enum(DATA_PRIVACY_SCOPE_TYPES),
    scopeId: z.string().min(1),
    personalOnly: z.boolean(),
    config: dataPrivacyConfigSchema,
  })
  .strict();
export interface DataPrivacyRowSchema extends Named<typeof dataPrivacyRowSchemaDefinition> {}
export const dataPrivacyRowSchema: DataPrivacyRowSchema = dataPrivacyRowSchemaDefinition;

export interface DataPrivacyScope {
  scopeType: DataPrivacyScopeType;
  scopeId: string;
}
export interface DataPrivacyScopeFacts {
  organizationId: string;
  teamId: string;
  projectId: string;
  departmentId: string | null;
  isPersonal: boolean;
}
export type DataPrivacyRow = z.infer<typeof dataPrivacyRowSchema>;

/**
 * Folded policies one request has already resolved, keyed by its sorted project ids
 * (ADR-144 decision 9). Lives on the request context and dies with it, so it needs no
 * invalidation: a member's rule change reaches the next request.
 */
export type PrivacyPolicyRequestMemo = Map<string, Promise<ResolvedDataPrivacy>>;

export function newPrivacyPolicyRequestMemo(): PrivacyPolicyRequestMemo {
  return new Map();
}

// Strict model batch outcomes per UTC day and organization (pii-redaction-outcome-tally.feature).
/** The UTC days that start in `[since, until)`, plus the day `since` falls in; epoch ms. */
const piiRedactionOutcomeQuerySchemaDefinition = z.object({
  since: z.number().int(),
  until: z.number().int(),
});
export interface PiiRedactionOutcomeQuerySchema extends Named<
  typeof piiRedactionOutcomeQuerySchemaDefinition
> {}
export const piiRedactionOutcomeQuerySchema: PiiRedactionOutcomeQuerySchema =
  piiRedactionOutcomeQuerySchemaDefinition;
export type PiiRedactionOutcomeQuery = z.infer<typeof piiRedactionOutcomeQuerySchema>;

/** One organization's batches with one outcome on one UTC day (`day` is its start, epoch ms). */
const piiRedactionOutcomeCountSchemaDefinition = z.object({
  day: z.number().int(),
  organizationId: z.string(),
  outcome: z.string(),
  batches: z.number().int().nonnegative(),
});
export interface PiiRedactionOutcomeCountSchema extends Named<
  typeof piiRedactionOutcomeCountSchemaDefinition
> {}
export const piiRedactionOutcomeCountSchema: PiiRedactionOutcomeCountSchema =
  piiRedactionOutcomeCountSchemaDefinition;
export type PiiRedactionOutcomeCount = z.infer<typeof piiRedactionOutcomeCountSchema>;

/**
 * What a PII redaction model batch was for: a Strict span on ingest, one evaluator check, one
 * guardrail check, or one /v1/pii call. `presidio` is a redaction batch Presidio read instead,
 * its outcome "<level>:<reason>".
 */
export const PII_REDACTION_USES = [
  "trace_masking",
  "evaluator",
  "guardrail",
  "gateway",
  "presidio",
] as const;
export type PiiRedactionUse = (typeof PII_REDACTION_USES)[number];

/**
 * One organization's batches of one use with one outcome on one UTC day, with their sizes
 * (pii-redaction-outcome-tally.feature). `day` is the day's start, epoch ms.
 */
const piiRedactionUsageCountSchemaDefinition = z.object({
  day: z.number().int(),
  organizationId: z.string(),
  use: z.string(),
  outcome: z.string(),
  batches: z.number().int().nonnegative(),
  /** Texts the batch sent to the model, or held, or sent to Presidio on a fallback. */
  texts: z.number().int().nonnegative(),
  /** Characters of those texts, as the usage line counts them. */
  characters: z.number().int().nonnegative(),
  /** Model calls planned: 1 for a batch sent whole, one per piece call for a split one. */
  calls: z.number().int().nonnegative(),
  /** Texts answered from an earlier answer and not sent. */
  heldTexts: z.number().int().nonnegative(),
  /** Split calls answered from earlier piece answers and not sent. */
  heldCalls: z.number().int().nonnegative(),
  /** Batches whose texts held more than 8,000 characters together. */
  oversizedBatches: z.number().int().nonnegative(),
});
export interface PiiRedactionUsageCountSchema extends Named<
  typeof piiRedactionUsageCountSchemaDefinition
> {}
export const piiRedactionUsageCountSchema: PiiRedactionUsageCountSchema =
  piiRedactionUsageCountSchemaDefinition;
export type PiiRedactionUsageCount = z.infer<typeof piiRedactionUsageCountSchema>;

/** The outcomes of a batch the model answered; every other outcome is a fallback reason. */
export const PII_REDACTION_MODEL_ANSWERED_OUTCOMES: readonly string[] = ["ok", "held"];

/** The fallback reasons of a batch that never goes to Presidio: stopped, or masked in-process. */
export const PII_REDACTION_MODEL_NO_PRESIDIO_OUTCOMES: readonly string[] = [
  "financing_capped",
  "daily_limit",
  "daily_spend_unread",
];

// Which texts of a project's Strict pass reach the PII redaction model, read and set by staff
// access for one organization (ADR-202, pii-model-field-scope.feature).
/** The tiers a staff write may name, relative to the project; a department takes no rule. */
export const PII_MODEL_SCOPE_TARGETS = ["PROJECT", "TEAM", "ORGANIZATION"] as const;
export type PiiModelScopeTarget = (typeof PII_MODEL_SCOPE_TARGETS)[number];

/** One project's model scope as its policy resolves it, and the tier whose rule sets its level. */
const piiModelScopeSchemaDefinition = z
  .object({
    projectId: z.string(),
    level: z.enum(PII_LEVELS),
    fields: z.array(z.string()),
    skipCategories: z.array(z.enum(CONTENT_CATEGORIES)),
    /** Absent when the model reads whole texts. */
    readAround: piiReadAroundSchema.optional(),
    /** Null when no rule sets PII and the platform default applies. */
    setAt: z.enum(DATA_PRIVACY_SCOPE_TYPES).nullable(),
    /** Whether that rule is the tier's personal-projects-only rule. */
    personalOnly: z.boolean(),
  })
  .strict();
export interface PiiModelScopeSchema extends Named<typeof piiModelScopeSchemaDefinition> {}
export const piiModelScopeSchema: PiiModelScopeSchema = piiModelScopeSchemaDefinition;
export type PiiModelScope = z.infer<typeof piiModelScopeSchema>;

export type PiiModelScopeWrite = Readonly<{
  organizationId: string;
  projectId: string;
  /** The rule written: the project's own, its team's or its organization's. */
  scopeType: PiiModelScopeTarget;
  /** The tier's personal-projects-only rule, as the read names it for a personal project. */
  personalOnly: boolean;
  /** Empty clears the field rule, so every text goes to the model whole again. */
  fields: readonly string[];
  skipCategories: readonly ContentCategory[];
  /** Left out, the rule keeps the one it has; null takes it away. */
  readAround?: PiiReadAround | null | undefined;
}>;
