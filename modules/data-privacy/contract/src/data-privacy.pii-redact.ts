import type { Named } from "@langwatch/module";
/**
 * `POST /api/v1/pii/redact`: texts or chat messages in, numbered placeholders and the mapping that
 * restores them out. Nothing is stored. Spec: modules/data-privacy/specs/pii-redact-api.feature
 */
import { z } from "zod";

/** At most this many texts, or messages, in one request. */
export const PII_REDACT_MAX_ITEMS = 1_000;

/** At most this many characters (UTF-16 code units) to redact across one request. */
export const PII_REDACT_MAX_CHARACTERS = 100_000;

/**
 * A numbered placeholder: `[NAME_1]`, `[EMAIL_12]`. At most 9 digits, so every number and the
 * next one stay exact integers.
 */
/** The highest placeholder number: past it a type has no placeholder left to give. */
export const PII_PLACEHOLDER_MAX_NUMBER = 999_999_999;

export const PII_PLACEHOLDER_PATTERN = /^\[([A-Z][A-Z0-9_]*)_([1-9][0-9]{0,8})\]$/;

export const piiRedactLevelSchema = z.enum(["essential", "strict"]);
export type PiiRedactLevel = z.infer<typeof piiRedactLevelSchema>;

const placeholderSchema = z
  .string()
  .regex(
    PII_PLACEHOLDER_PATTERN,
    "A placeholder looks like [NAME_1]: a type in capitals, _, a number from 1 with at most 9 digits",
  );

const piiRedactMappingSchemaDefinition = z.record(placeholderSchema, z.string());
export interface PiiRedactMappingSchema extends Named<typeof piiRedactMappingSchemaDefinition> {}
export const piiRedactMappingSchema: PiiRedactMappingSchema = piiRedactMappingSchemaDefinition;

/**
 * One conversation's mapping id: `pii_map_` and random characters, issued by the first redact
 * call.
 */
export const PII_MAPPING_ID_PATTERN = /^pii_map_[A-Za-z0-9_-]{16,64}$/;

export const piiRedactMappingIdSchema = z
  .string()
  .regex(PII_MAPPING_ID_PATTERN, "A mapping id is the mappingId an earlier redact call answered");
export type PiiRedactMapping = z.infer<typeof piiRedactMappingSchema>;

/** A chat message: only its strings are read, every other field is passed back as sent. */
const piiRedactMessageSchemaDefinition = z.looseObject({
  role: z.string(),
  content: z.unknown().optional(),
  tool_calls: z.unknown().optional(),
});
export interface PiiRedactMessageSchema extends Named<typeof piiRedactMessageSchemaDefinition> {}
export const piiRedactMessageSchema: PiiRedactMessageSchema = piiRedactMessageSchemaDefinition;
export type PiiRedactMessage = z.infer<typeof piiRedactMessageSchema>;

const piiRedactInputSchemaDefinition = z
  .object({
    texts: z.array(z.string()).optional(),
    messages: z.array(piiRedactMessageSchema).optional(),
    level: piiRedactLevelSchema.default("strict"),
    mapping: piiRedactMappingSchema.optional(),
    /** The mappingId an earlier call answered; without it a new one is issued. */
    mappingId: piiRedactMappingIdSchema.optional(),
  })
  .refine((input) => (input.texts === void 0) !== (input.messages === void 0), {
    message: "Send exactly one of texts or messages",
  });
export interface PiiRedactInputSchema extends Named<typeof piiRedactInputSchemaDefinition> {}
export const piiRedactInputSchema: PiiRedactInputSchema = piiRedactInputSchemaDefinition;
export type PiiRedactInput = z.infer<typeof piiRedactInputSchema>;

const piiRedactEntitySchemaDefinition = z.object({
  placeholder: z.string(),
  type: z.string(),
  /** The text's, or the message's, position in the request. */
  index: z.number().int().nonnegative(),
  /** UTF-16 offsets in the string as it was sent. */
  start: z.number().int().nonnegative(),
  end: z.number().int().nonnegative(),
  /**
   * Messages only: which string of the message, such as `content`, or
   * `tool_calls.0.function.arguments.to` for the `to` value of JSON arguments.
   */
  path: z.string().optional(),
});
export interface PiiRedactEntitySchema extends Named<typeof piiRedactEntitySchemaDefinition> {}
export const piiRedactEntitySchema: PiiRedactEntitySchema = piiRedactEntitySchemaDefinition;
export type PiiRedactEntity = z.infer<typeof piiRedactEntitySchema>;

const piiRedactOutputSchemaDefinition = z.object({
  texts: z.array(z.string()).optional(),
  messages: z.array(piiRedactMessageSchema).optional(),
  /** Every placeholder that may appear: the one sent plus the new ones. */
  mapping: piiRedactMappingSchema,
  /** The conversation's mapping id: the one sent, or a new random one. */
  mappingId: piiRedactMappingIdSchema,
  entities: z.array(piiRedactEntitySchema),
});
export interface PiiRedactOutputSchema extends Named<typeof piiRedactOutputSchemaDefinition> {}
export const piiRedactOutputSchema: PiiRedactOutputSchema = piiRedactOutputSchemaDefinition;
export type PiiRedactOutput = z.infer<typeof piiRedactOutputSchema>;
