import type { Named } from "@langwatch/module";
import { z } from "zod";

/** The field an offloaded inputs payload is replaced by in a run and its events (ADR-172). */
export const OFFLOADED_INPUTS_MARKER_KEY = "__lw_stored_object" as const;

/** Only what the offload writes: the marker key alone, naming an id as the resolver requires. */
const offloadedInputsMarkerSchema = z.strictObject({
  [OFFLOADED_INPUTS_MARKER_KEY]: z.looseObject({
    id: z.string(),
    preview: z.string().catch(""),
    truncatedPreview: z.boolean().catch(false),
  }),
});

/** Inputs too large to keep whole, answered as the bounded preview the run carries. */
const evaluationInputsPreviewSchemaDefinition = z.strictObject({
  previewOnly: z.literal(true),
  preview: z.string(),
  truncated: z.boolean(),
});
export interface EvaluationInputsPreviewSchema extends Named<
  typeof evaluationInputsPreviewSchemaDefinition
> {}
export const evaluationInputsPreviewSchema: EvaluationInputsPreviewSchema =
  evaluationInputsPreviewSchemaDefinition;
export type EvaluationInputsPreview = z.infer<typeof evaluationInputsPreviewSchema>;

/** Stored inputs as a reader shows them: the inputs themselves, or only their preview. */
export type ReadableEvaluationInputs =
  | { kind: "inputs"; inputs: Record<string, unknown> }
  | { kind: "preview"; preview: EvaluationInputsPreview };

/** Whether stored inputs are the marker standing in for an offload, not the inputs themselves. */
export function isOffloadedInputsMarker(value: unknown): boolean {
  return offloadedInputsMarkerSchema.validate(value);
}

/** Reads stored inputs, turning the offload marker into its preview. */
export function readStoredEvaluationInputs(
  inputs: Record<string, unknown>,
): ReadableEvaluationInputs {
  const marker = offloadedInputsMarkerSchema.safeParse(inputs);
  if (!marker.success) return { kind: "inputs", inputs };
  const { preview, truncatedPreview } = marker.data[OFFLOADED_INPUTS_MARKER_KEY];
  return { kind: "preview", preview: { previewOnly: true, preview, truncated: truncatedPreview } };
}
