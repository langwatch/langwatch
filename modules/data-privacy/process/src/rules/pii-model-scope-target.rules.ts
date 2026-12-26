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
  type PiiReadAround,
} from "@langwatch/data-privacy-contract";

/**
 * The rule a target names in this project's own chain, the one its policy reads; a personal-only
 * rule names none for a project that is not personal.
 * @throws {PiiModelScopeNeedsStrictError} when the project's policy never reads that rule
 */
export function piiModelScopeTargetOf({
  facts,
  scopeType,
  personalOnly,
}: {
  facts: DataPrivacyScopeFacts;
  scopeType: PiiModelScopeTarget;
  personalOnly: boolean;
}): DataPrivacyScope {
  const target = buildDataPrivacyChain(facts).find(
    (candidate) => candidate.scopeType === scopeType && candidate.personalOnly === personalOnly,
  );
  if (!target) throw new PiiModelScopeNeedsStrictError({ scopeType, personalOnly });
  return { scopeType: target.scopeType, scopeId: target.scopeId };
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
    ...(resolved.pii.readAround && { readAround: resolved.pii.readAround }),
    setAt: setter?.scopeType ?? null,
    personalOnly: setter?.personalOnly ?? false,
  };
}

/**
 * The stored rule with its model fields and skipped categories replaced, each named once; an
 * empty list leaves the key out. Its patterns stay unless given: null takes them away. The schema
 * check is the caller's.
 * @throws {PiiModelScopeNeedsStrictError} when the rule sets no Strict or Custom level
 */
export function withPiiModelScope({
  config,
  scopeType,
  personalOnly,
  fields,
  skipCategories,
  readAround,
}: {
  config: DataPrivacyConfig | undefined;
  scopeType: PiiModelScopeTarget;
  personalOnly: boolean;
  fields: readonly string[];
  skipCategories: readonly ContentCategory[];
  readAround?: PiiReadAround | null | undefined;
}): DataPrivacyConfig {
  const pii = config?.pii;
  if (!pii || (pii.level !== "strict" && pii.level !== "custom")) {
    throw new PiiModelScopeNeedsStrictError({ scopeType, personalOnly });
  }
  const distinctFields = [...new Set(fields.map((field) => field.trim()))];
  const distinctSkipped = [...new Set(skipCategories)];
  const around = readAround === undefined ? pii.readAround : readAround;
  return {
    ...config,
    pii: {
      level: pii.level,
      ...(pii.entities && { entities: pii.entities }),
      ...(pii.exceptPatterns && { exceptPatterns: pii.exceptPatterns }),
      ...(distinctFields.length > 0 && { fields: distinctFields }),
      ...(distinctSkipped.length > 0 && { skipCategories: distinctSkipped }),
      ...(around && { readAround: around }),
    },
  };
}
