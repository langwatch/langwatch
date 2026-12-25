/**
 * Platform labels on a trace: labels the platform writes (an automation's, for one), stored
 * apart from the SDK's `langwatch.labels` attribute. Spec: specs/trace-labels.feature.
 */
import type { Named } from "@langwatch/module";
import { z } from "zod";

/** The longest label a trace may hold. */
export const TRACE_LABEL_MAX_LENGTH = 200;

/** The most labels one write may add or remove. */
export const TRACE_LABELS_PER_WRITE_MAX = 50;

const traceLabelSchema = z.string().trim().min(1).max(TRACE_LABEL_MAX_LENGTH);

const setTraceLabelsInputSchemaDefinition = z.object({
  projectId: z.string().min(1),
  traceId: z.string().min(1),
  add: z.array(traceLabelSchema).max(TRACE_LABELS_PER_WRITE_MAX).default([]),
  remove: z.array(traceLabelSchema).max(TRACE_LABELS_PER_WRITE_MAX).default([]),
  /** Who writes the labels, such as a trigger id; a removal takes off only its own. */
  source: z.string().trim().min(1).max(TRACE_LABEL_MAX_LENGTH),
});
export interface SetTraceLabelsInputSchema extends Named<
  typeof setTraceLabelsInputSchemaDefinition
> {}
export const setTraceLabelsInputSchema: SetTraceLabelsInputSchema =
  setTraceLabelsInputSchemaDefinition;
export type SetTraceLabelsInput = z.input<typeof setTraceLabelsInputSchema>;

/** One label a trace holds now, and who wrote it. */
export type TracePlatformLabel = Readonly<{ label: string; source: string }>;
