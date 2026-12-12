/**
 * Reading and writing the model scope a staff session sets on one rule (ADR-202).
 * Spec: modules/data-privacy/specs/pii-model-field-scope.feature
 */
import {
  buildDataPrivacyChain,
  type ContentCategory,
  PiiModelScopeNeedsStrictError,
  resolveDataPrivacy,
  type DataPrivacyConfig,
  type DataPrivacyPolicy,
  type DataPrivacyScope,
  type DataPrivacyScopeFacts,
  type PiiModelScope,
  type PiiModelScopeTarget,
} from "@langwatch/data-privacy-contract";

/** The rule a target names for this project. */
export function piiModelScopeTargetOf({
  facts,
  scopeType,
}: {
  facts: DataPrivacyScopeFacts;
  scopeType: PiiModelScopeTarget;
}): DataPrivacyScope {
  if (scopeType === "PROJECT") return { scopeType, scopeId: facts.projectId };
  if (scopeType === "TEAM") return { scopeType, scopeId: facts.teamId };
  return { scopeType, scopeId: facts.organizationId };
}

/**
 * The project's scope resolved from one read of the organization's rules, with the tier of the
 * nearest rule that sets PII, so the level and its tier always come from the same rows.
 */
export function piiModelScopeOf({
  facts,
  rules,
}: {
  facts: DataPrivacyScopeFacts;
  rules: readonly DataPrivacyPolicy[];
}): PiiModelScope {
  const resolved = resolveDataPrivacy({ rows: [...rules], facts });
  const setter = buildDataPrivacyChain(facts).find((candidate) =>
    rules.some(
      (rule) =>
        rule.scopeType === candidate.scopeType &&
        rule.scopeId === candidate.scopeId &&
        rule.personalOnly === candidate.personalOnly &&
        rule.config.pii !== undefined,
    ),
  );
  return {
    projectId: facts.projectId,
    level: resolved.pii.level,
    fields: resolved.pii.fields ?? [],
    skipCategories: resolved.pii.skipCategories ?? [],
    setAt: setter?.scopeType ?? null,
  };
}

/**
 * The stored rule with its model fields and skipped categories replaced, each named once; an
 * empty list leaves the key out. The schema check is the caller's.
 * @throws {PiiModelScopeNeedsStrictError} when the rule sets no Strict or Custom level
 */
export function withPiiModelScope({
  config,
  scopeType,
  fields,
  skipCategories,
}: {
  config: DataPrivacyConfig | undefined;
  scopeType: PiiModelScopeTarget;
  fields: readonly string[];
  skipCategories: readonly ContentCategory[];
}): DataPrivacyConfig {
  const pii = config?.pii;
  if (!pii || (pii.level !== "strict" && pii.level !== "custom")) {
    throw new PiiModelScopeNeedsStrictError({ scopeType });
  }
  const distinctFields = [...new Set(fields.map((field) => field.trim()))];
  const distinctSkipped = [...new Set(skipCategories)];
  return {
    ...config,
    pii: {
      level: pii.level,
      ...(pii.entities && { entities: pii.entities }),
      ...(pii.exceptPatterns && { exceptPatterns: pii.exceptPatterns }),
      ...(distinctFields.length > 0 && { fields: distinctFields }),
      ...(distinctSkipped.length > 0 && { skipCategories: distinctSkipped }),
    },
  };
}
