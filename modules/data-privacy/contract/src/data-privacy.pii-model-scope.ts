/**
 * Which texts of a project's Strict pass reach the PII redaction model, read and set by staff
 * access for one organization (ADR-202).
 * Spec: modules/data-privacy/specs/pii-model-field-scope.feature
 */
import type { Named } from "@langwatch/module";
import { z } from "zod";

import {
  CONTENT_CATEGORIES,
  DATA_PRIVACY_SCOPE_TYPES,
  PII_LEVELS,
  type ContentCategory,
} from "./data-privacy.ts";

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
    /** Null when no rule sets PII and the platform default applies. */
    setAt: z.enum(DATA_PRIVACY_SCOPE_TYPES).nullable(),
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
  /** Empty clears the field rule, so every text goes to the model whole again. */
  fields: readonly string[];
  skipCategories: readonly ContentCategory[];
}>;
