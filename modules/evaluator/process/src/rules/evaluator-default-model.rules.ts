import {
  AVAILABLE_EVALUATORS,
  type EvaluatorConfig,
  evaluatorPaidSettingsOf,
  takesProjectModel,
} from "@langwatch/evaluator-contract";

/** The settings the evaluator type declares, or none for a type the catalogue does not describe. */
export function declaredSettings(config: EvaluatorConfig): Record<string, { default: unknown }> {
  const evaluatorType = typeof config.evaluatorType === "string" ? config.evaluatorType : void 0;
  if (!evaluatorType) return {};

  const definition = AVAILABLE_EVALUATORS[evaluatorType as keyof typeof AVAILABLE_EVALUATORS];
  if (!definition || !("settings" in definition)) return {};

  return definition.settings as Record<string, { default: unknown }>;
}

/** Whether a saved version judges with the project's default model: a run finds no other in it. */
export function runsOnDefaultModel({ type, config }: { type: string; config: unknown }): boolean {
  if (type !== "evaluator") return false;
  if (evaluatorPaidSettingsOf({ type, config }).model.trim() !== "") return false;
  const { model } = declaredSettings({ ...Object(config) });
  return model !== undefined && takesProjectModel(model);
}
