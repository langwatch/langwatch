import type { Named } from "@langwatch/module";
/**
 * The LangWatch models a caller may call, priced as the gateway lists them on `/v1/models`, for a
 * caller the gateway cannot take: a person signed in with an access token (issue 11017).
 */
import { z } from "zod";

const hostedPriceTierSchema = z.object({
  below_input_tokens: z.number().optional(),
  input_per_1m_tokens_usd: z.number(),
  pricing_version: z.string().optional(),
  charged_from: z.string().optional(),
});

const hostedModelPricingSchema = z.union([
  z.object({
    input_per_1m_tokens_usd: z.number(),
    output_per_1m_tokens_usd: z.number(),
    is_average: z.boolean(),
    pricing_version: z.string().optional(),
    tiers: z.array(hostedPriceTierSchema).optional(),
  }),
  z.object({ per_1m_characters_usd: z.number(), is_average: z.literal(false) }),
]);

const langwatchModelListSchemaDefinition = z.object({
  data: z.array(
    z.object({
      id: z.string(),
      aliases: z.array(z.string()),
      owned_by: z.literal("langwatch"),
      pricing: hostedModelPricingSchema,
    }),
  ),
});
export interface LangwatchModelListSchema extends Named<
  typeof langwatchModelListSchemaDefinition
> {}
export const langwatchModelListSchema: LangwatchModelListSchema =
  langwatchModelListSchemaDefinition;
export type LangwatchModelList = z.infer<typeof langwatchModelListSchema>;
