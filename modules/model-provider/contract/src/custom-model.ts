import type { Named } from "@langwatch/module";
import { z } from "zod";

/** Parameters exposed by the custom-model configuration UI. */
export const supportedParameterValues = [
  "temperature",
  "max_tokens",
  "top_p",
  "frequency_penalty",
  "presence_penalty",
  "top_k",
  "min_p",
  "repetition_penalty",
  "seed",
  "reasoning",
  "verbosity",
] as const;
export type SupportedParameter = (typeof supportedParameterValues)[number];

export const multimodalInputValues = ["image", "file", "audio"] as const;
export type MultimodalInput = (typeof multimodalInputValues)[number];

export const reasoningLevelValues = [
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
] as const;
const reasoningLevelSchema = z.enum(reasoningLevelValues);
const customReasoningConfigSchemaDefinition = z
  .strictObject({
    allowedValues: z
      .array(reasoningLevelSchema)
      .min(1)
      .refine(
        (levels) => new Set(levels).size === levels.length,
        "Choose each reasoning level only once",
      ),
    defaultValue: reasoningLevelSchema,
  })
  .refine((config) => config.allowedValues.includes(config.defaultValue), {
    message: "Choose a default from the supported reasoning levels",
    path: ["defaultValue"],
  });
export interface CustomReasoningConfigSchema extends Named<
  typeof customReasoningConfigSchemaDefinition
> {}
export const customReasoningConfigSchema: CustomReasoningConfigSchema =
  customReasoningConfigSchemaDefinition;
export type CustomReasoningConfig = z.infer<typeof customReasoningConfigSchema>;

const customModelEntrySchemaDefinition = z
  .object({
    modelId: z.string().min(1),
    displayName: z.string().min(1),
    mode: z.enum(["chat", "embedding"]),
    maxTokens: z.number().positive().nullable().optional(),
    supportedParameters: z.array(z.enum(supportedParameterValues)).optional(),
    multimodalInputs: z.array(z.enum(multimodalInputValues)).optional(),
    reasoningConfig: customReasoningConfigSchema.optional(),
  })
  .strict()
  .refine(
    (entry) =>
      !entry.reasoningConfig ||
      (entry.mode === "chat" && entry.supportedParameters?.includes("reasoning")),
    {
      message: "Enable reasoning on a chat model to configure its levels",
      path: ["reasoningConfig"],
    },
  );
export interface CustomModelEntrySchema extends Named<typeof customModelEntrySchemaDefinition> {}
export const customModelEntrySchema: CustomModelEntrySchema = customModelEntrySchemaDefinition;
export type CustomModelEntry = z.infer<typeof customModelEntrySchema>;

const customModelUpdateInputSchemaDefinition = z.union([
  z.array(customModelEntrySchema),
  z.array(z.string()),
]);
export interface CustomModelUpdateInputSchema extends Named<
  typeof customModelUpdateInputSchemaDefinition
> {}
export const customModelUpdateInputSchema: CustomModelUpdateInputSchema =
  customModelUpdateInputSchemaDefinition;
export type CustomModelsInput = z.infer<typeof customModelUpdateInputSchema>;

export function isLegacyCustomModels(value: unknown): value is string[] {
  if (!Array.isArray(value)) return false;
  if (value.length === 0) return true;
  return typeof value[0] === "string";
}

/** A stored entry that failed the strict parse, named without its content. */
export type RejectedCustomModelEntry = { name: string };

export type ParsedCustomModels = {
  entries: CustomModelEntry[];
  rejected: RejectedCustomModelEntry[];
};

/** Best-effort name for a log line — never the raw (possibly huge) entry. */
function nameOfRejectedEntry(entry: unknown): string {
  const modelId =
    entry && typeof entry === "object" ? (entry as Record<string, unknown>).modelId : void 0;
  return typeof modelId === "string" && modelId.length > 0 ? modelId : "<unnamed>";
}

export function toLegacyCompatibleCustomModels(
  value: unknown,
  mode: "chat" | "embedding",
): ParsedCustomModels {
  if (value == null || !Array.isArray(value)) return { entries: [], rejected: [] };
  if (isLegacyCustomModels(value)) {
    return {
      entries: value.map((modelId) => ({ modelId, displayName: modelId, mode })),
      rejected: [],
    };
  }
  const entries: CustomModelEntry[] = [];
  const rejected: RejectedCustomModelEntry[] = [];
  for (const entry of value) {
    const parsed = customModelEntrySchema.safeParse(entry);
    if (parsed.success) entries.push(parsed.data);
    else rejected.push({ name: nameOfRejectedEntry(entry) });
  }
  return { entries, rejected };
}
