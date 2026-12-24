/**
 * What an unsaved trigger query matched recently, as trace ids alone: the reader's own traces list
 * supplies the text, so its visibility rules hold. Spec: specs/trigger-match-preview.feature.
 */
import type { Named } from "@langwatch/module";
import { z } from "zod";

/** Traces one preview lists. */
export const TRIGGER_MATCH_PREVIEW_LIMIT = 5;

const automationApiPreviewQueryMatchesInputSchemaDefinition = z.object({
  projectId: z.string(),
  query: z.string(),
});
export interface AutomationApiPreviewQueryMatchesInputSchema extends Named<
  typeof automationApiPreviewQueryMatchesInputSchemaDefinition
> {}
export const automationApiPreviewQueryMatchesInputSchema: AutomationApiPreviewQueryMatchesInputSchema =
  automationApiPreviewQueryMatchesInputSchemaDefinition;
export type AutomationApiPreviewQueryMatchesInput = z.infer<
  typeof automationApiPreviewQueryMatchesInputSchema
>;

/**
 * Why a query lists no traces: it reads one value, does not output `TraceId`, or is refused as a
 * trigger query.
 */
const triggerMatchPreviewGapSchema = z.enum(["value", "trace_id", "invalid"]);
export type TriggerMatchPreviewGap = z.infer<typeof triggerMatchPreviewGapSchema>;

const triggerMatchPreviewSchemaDefinition = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("ready"),
    /** The time read, in epoch milliseconds. */
    window: z.object({ from: z.number(), to: z.number() }),
    traceIds: z.array(z.string()).max(TRIGGER_MATCH_PREVIEW_LIMIT),
    hasMore: z.boolean(),
  }),
  z.object({ status: z.literal("unavailable"), reason: triggerMatchPreviewGapSchema }),
]);
export interface TriggerMatchPreviewSchema extends Named<
  typeof triggerMatchPreviewSchemaDefinition
> {}
export const triggerMatchPreviewSchema: TriggerMatchPreviewSchema =
  triggerMatchPreviewSchemaDefinition;
export type TriggerMatchPreview = z.infer<typeof triggerMatchPreviewSchema>;
