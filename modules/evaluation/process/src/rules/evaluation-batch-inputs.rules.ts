/**
 * A batch item's stored inputs (ADR-267): only a bounded preview and the item it was read from,
 * inside the offload marker every release already reads as a preview.
 */
import { OFFLOADED_INPUTS_MARKER_KEY } from "@langwatch/evaluation-contract";
import { z } from "zod";

import { inputsPreviewOf } from "./evaluation-input-object.rules.ts";

/** Where a batch item's full inputs are read again: its trace, its conversation and its window. */
const batchItemInputsSourceSchema = z.object({
  monitorId: z.string(),
  traceId: z.string(),
  conversationId: z.string().nullable(),
  periodStartMs: z.number().int(),
  periodEndMs: z.number().int(),
});
export type BatchItemInputsSource = z.infer<typeof batchItemInputsSourceSchema>;

const batchItemMarkerSchema = z.object({
  [OFFLOADED_INPUTS_MARKER_KEY]: z.looseObject({ batchItem: batchItemInputsSourceSchema }),
});

/** What a batch item's result stores in place of its inputs: never a copy, never an object. */
export function batchItemInputsMarkerOf({
  inputs,
  source,
  previewBytes,
}: {
  inputs: Record<string, unknown>;
  source: BatchItemInputsSource;
  previewBytes: number;
}): Record<string, unknown> {
  const serialized = JSON.stringify(inputs);
  const preview = inputsPreviewOf({ serialized, previewBytes });
  return {
    [OFFLOADED_INPUTS_MARKER_KEY]: {
      id: "",
      sizeBytes: Buffer.byteLength(serialized, "utf8"),
      sha256: null,
      preview: preview.value,
      truncatedPreview: preview.truncated,
      batchItem: source,
    },
  };
}

/** What stored inputs are: a batch item's marker naming its item, or anything else. */
export type StoredInputsKind =
  | { kind: "batch_item"; source: BatchItemInputsSource }
  | { kind: "other" };

export function storedInputsKindOf(inputs: unknown): StoredInputsKind {
  const marker = batchItemMarkerSchema.safeParse(inputs);
  return marker.success
    ? { kind: "batch_item", source: marker.data[OFFLOADED_INPUTS_MARKER_KEY].batchItem }
    : { kind: "other" };
}
