import type { Named } from "@langwatch/module";
import { z } from "zod";

/** A save that went through, on a model its provider shuts down within 30 days. */
const modelSaveWarningSchemaDefinition = z.object({
  code: z.literal("model_shutting_down"),
  message: z.string(),
  model: z.string(),
  shutDownOn: z.string().describe("The day the provider shuts the model down, as YYYY-MM-DD."),
  replacement: z.string().optional().describe("A model to use instead, by the id a save takes."),
});
export interface ModelSaveWarningSchema extends Named<typeof modelSaveWarningSchemaDefinition> {}
export const modelSaveWarningSchema: ModelSaveWarningSchema = modelSaveWarningSchemaDefinition;
export type ModelSaveWarning = z.infer<typeof modelSaveWarningSchema>;

const modelSaveWarningsFieldDefinition = z
  .array(modelSaveWarningSchema)
  .optional()
  .describe("Present when the model just saved shuts down within 30 days.");
export interface ModelSaveWarningsField extends Named<typeof modelSaveWarningsFieldDefinition> {}
export const modelSaveWarningsField: ModelSaveWarningsField = modelSaveWarningsFieldDefinition;

/** An answer with its warnings, or as it was when there are none. */
export const withModelWarnings = <Answer extends object>({
  answer,
  warnings,
}: {
  answer: Answer;
  warnings: ModelSaveWarning[];
}): Answer & { warnings?: ModelSaveWarning[] } =>
  warnings.length === 0 ? answer : { ...answer, warnings };

/** The models a save names, against the ones the same item already had. */
export type ModelsToSave = Readonly<{
  projectId: string;
  models: readonly string[];
  savedModels: readonly string[];
}>;

const MODEL_KEYS = ["model", "embeddings_model"] as const;

const recordOf = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null ? { ...value } : {};

/** The models an evaluator's config or a monitor's parameters name, at the top or in `settings`. */
export function findModelsIn(config: unknown): string[] {
  const top = recordOf(config);
  return [top, recordOf(top.settings)].flatMap((fields) =>
    MODEL_KEYS.flatMap((key) => {
      const value = fields[key];
      return typeof value === "string" && value !== "" ? [value] : [];
    }),
  );
}
