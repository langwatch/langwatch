import type { Named } from "@langwatch/module";
import { z } from "zod";

/** A save that went through, on a model its provider shut down or shuts down within 30 days. */
const modelSaveWarningSchemaDefinition = z.object({
  code: z
    .enum(["model_shutting_down", "model_shut_down"])
    .describe("model_shut_down when the day has passed, which only a prompt is saved with."),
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
  .describe(
    "Present when the model just saved shuts down within 30 days. On a prompt, also when it was shut down already.",
  );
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
  /** What a stopped model gets. A prompt warns: its calls may go to an address we never see. */
  whenShutDown?: "refuse" | "warn";
}>;

const MODEL_KEYS = ["model", "embeddings_model"] as const;

const recordOf = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null ? { ...value } : {};

/** The models a monitor's parameters name. A run reads them flat, so nothing nested counts. */
export function findModelsIn(parameters: unknown): string[] {
  const fields = recordOf(parameters);
  return MODEL_KEYS.flatMap((key) => {
    const value = fields[key];
    return typeof value === "string" && value !== "" ? [value] : [];
  });
}
