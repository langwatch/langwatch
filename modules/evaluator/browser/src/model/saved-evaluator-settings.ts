import { PII_DETECTION_EVALUATOR, piiEntitySwitchesOf } from "@langwatch/evaluator-contract";

/**
 * A saved check's settings as an editor opens them. A PII check's entity switches are read as its
 * checks run, so a check saved before the CPF and national ID switches shows them on.
 * @see modules/evaluation/specs/pii-evaluator-on-model.feature
 */
export function savedSettingsForEditing({
  evaluatorType,
  settings,
}: {
  evaluatorType: string | undefined;
  settings: Record<string, unknown> | null | undefined;
}): Record<string, unknown> {
  const saved = settings ?? {};
  if (evaluatorType !== PII_DETECTION_EVALUATOR) return saved;
  return { ...saved, entities: piiEntitySwitchesOf(saved.entities) };
}
