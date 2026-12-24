/**
 * One row of the provider LIST the browser renders — checked, not inferred,
 * since a feature-web screen can't name the composed router. `isSystem` is
 * optional: the transport doesn't send it yet (dev/docs/plans/ui-family-move-manifests.md).
 */

import type { Named } from "@langwatch/module";
import { z } from "zod";

import { customModelEntrySchema } from "./custom-model.ts";
import { modelImportOutcomeSchema } from "./model-listing-import.ts";
import { modelProviderScopeSchema } from "./model-provider.ts";

const modelProviderListEntrySchemaDefinition = z
  .object({
    id: z.string(),
    provider: z.string(),
    name: z.string(),
    enabled: z.boolean(),
    disabledAt: z.date().nullable(),
    healthStatus: z.enum(["UNKNOWN", "HEALTHY", "DEGRADED", "CIRCUIT_OPEN"]).nullable(),
    customKeys: z.record(z.string(), z.unknown()).nullable(),
    deploymentMapping: z.record(z.string(), z.string()).nullable(),
    scopes: z.array(modelProviderScopeSchema),
    models: z.array(z.string()).nullable(),
    embeddingsModels: z.array(z.string()).nullable(),
    customModels: z.array(customModelEntrySchema),
    customEmbeddingsModels: z.array(customModelEntrySchema),
    /** Header names with masked values, so the drawer can show and keep them. */
    extraHeaders: z
      .array(z.object({ key: z.string(), value: z.string() }))
      .nullable()
      .optional(),
    /**
     * Regex sources for models allowed to skip Langy's permission checks, or null for
     * the registry default (ADR-129). Carried so the drawer can seed from the listed row.
     */
    langySkipPermissionsModels: z.array(z.string()).nullable().optional(),
    /**
     * The gateway knobs the Advanced (Gateway) accordion edits, dropped for
     * the same reason `langySkipPermissionsModels` was above (see its
     * docblock): a saved value read back as unset on reopen.
     */
    rateLimitRpm: z.number().int().nonnegative().nullable().optional(),
    rateLimitTpm: z.number().int().nonnegative().nullable().optional(),
    rateLimitRpd: z.number().int().nonnegative().nullable().optional(),
    fallbackPriorityGlobal: z.number().int().nullable().optional(),
    providerConfig: z.record(z.string(), z.unknown()).nullable().optional(),
    /**
     * The bare model ids the provider's own model list answered with (cached), or null when it
     * was not asked or did not answer: the picker then falls back to the catalogue.
     */
    servedModels: z.array(z.string()).nullable().optional(),
    /** See the docblock: carried by the domain, dropped by the projection. */
    isSystem: z.boolean().optional(),
  })
  .strict();
export interface ModelProviderListEntrySchema extends Named<
  typeof modelProviderListEntrySchemaDefinition
> {}
export const modelProviderListEntrySchema: ModelProviderListEntrySchema =
  modelProviderListEntrySchemaDefinition;

export type ModelProviderListEntry = z.infer<typeof modelProviderListEntrySchema>;

const modelProviderSavedEntrySchemaDefinition = modelProviderListEntrySchema
  .safeExtend({ modelImport: modelImportOutcomeSchema.optional() })
  .strict();
export interface ModelProviderSavedEntrySchema extends Named<
  typeof modelProviderSavedEntrySchemaDefinition
> {}
/** The row a save answers with, and what the save imported from the provider's model listing. */
export const modelProviderSavedEntrySchema: ModelProviderSavedEntrySchema =
  modelProviderSavedEntrySchemaDefinition;

export type ModelProviderSavedEntry = z.infer<typeof modelProviderSavedEntrySchema>;
