import { type DataPrivacyConfig, type DataPrivacyRule } from "@langwatch/data-privacy-contract";

import {
  attributePatternError,
  customSecretPatternError,
  secretPatternError,
} from "./data-privacy-patterns.ts";
import {
  configsEqual,
  isEmptyRuleConfig,
  piiFieldError,
  restrictsContentCategory,
  PII_FIELDS_MAX,
  scopesPiiModel,
  validPiiFields,
  type RuleFormState,
} from "./data-privacy-rule-config.ts";

/** Whether any category or attribute rule restricts content, which is when the audience matters. */
export function formRestrictsContent(form: RuleFormState): boolean {
  return (
    restrictsContentCategory(form.dispositions) ||
    form.customAttributes.some((row) => row.disposition === "restrict")
  );
}

export function formHasInvalidPatterns(form: RuleFormState): boolean {
  return (
    form.secretsPatterns.some((pattern) => customSecretPatternError(pattern) !== null) ||
    form.piiExceptPatterns.some((pattern) => secretPatternError(pattern) !== null) ||
    (scopesPiiModel(form.piiChoice) &&
      (form.piiFields.some((field) => piiFieldError(field) !== null) ||
        validPiiFields(form.piiFields).length > PII_FIELDS_MAX)) ||
    form.customAttributes.some((row) => attributePatternError(row.pattern) !== null)
  );
}

/** Add: the config persists at least one control. Edit: it differs from the rule being edited. */
export function ruleHasChange({
  config,
  editingRule,
}: {
  config: DataPrivacyConfig;
  editingRule: DataPrivacyRule | null;
}): boolean {
  return editingRule ? !configsEqual(config, editingRule.config) : !isEmptyRuleConfig(config);
}
