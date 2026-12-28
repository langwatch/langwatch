import type { Named } from "@langwatch/module";
/**
 * A public PII call on the gateway, priced per character once an admin accepted the price.
 * @see specs/ai-gateway/pii-endpoints.feature
 */
import { z } from "zod";

const piiCallInputSchemaDefinition = z.object({
  organizationId: z.string().min(1),
  projectId: z.string().min(1),
  /** Unique per call: each call runs and is charged once; a reused key would skip its charge. */
  requestKey: z.string().min(1),
  text: z.string(),
  /** Entity types to look for; absent, the model's own set. */
  entities: z.array(z.string().min(1)).optional(),
  /** A Models Playground run: billing must name a payer and the free list never applies. */
  paidOnly: z.boolean().optional(),
});
export interface PiiCallInputSchema extends Named<typeof piiCallInputSchemaDefinition> {}
export const piiCallInputSchema: PiiCallInputSchema = piiCallInputSchemaDefinition;
export type PiiCallInput = z.infer<typeof piiCallInputSchema>;

const piiEntitySchemaDefinition = z.object({
  type: z.string().min(1),
  start: z.number().int().nonnegative(),
  end: z.number().int().nonnegative(),
  score: z.number(),
});
export interface PiiEntitySchema extends Named<typeof piiEntitySchemaDefinition> {}
export const piiEntitySchema: PiiEntitySchema = piiEntitySchemaDefinition;
export type PiiEntity = z.infer<typeof piiEntitySchema>;

const piiCallUsageSchemaDefinition = z.object({
  characters: z.number().int().nonnegative(),
  costUsd: z.number().nonnegative(),
});

const piiDetectionSchemaDefinition = z.object({
  entities: z.array(piiEntitySchemaDefinition),
  usage: piiCallUsageSchemaDefinition,
});
export interface PiiDetectionSchema extends Named<typeof piiDetectionSchemaDefinition> {}
export const piiDetectionSchema: PiiDetectionSchema = piiDetectionSchemaDefinition;
export type PiiDetection = z.infer<typeof piiDetectionSchema>;

const piiRedactionSchemaDefinition = z.object({
  ...piiDetectionSchemaDefinition.shape,
  text: z.string(),
});
export interface PiiRedactionSchema extends Named<typeof piiRedactionSchemaDefinition> {}
export const piiRedactionSchema: PiiRedactionSchema = piiRedactionSchemaDefinition;
export type PiiRedaction = z.infer<typeof piiRedactionSchema>;
