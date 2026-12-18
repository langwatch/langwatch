/**
 * Where in the trace drawer a row's annotation is read: the view that shows the note,
 * and the span it was left on. The drawer takes them as `drawer.mode` and `drawer.span`.
 */
import {
  readableAnnotationAnchor,
  type AnnotationAnchorStorage,
} from "@langwatch/annotation-contract";
import { toEpochMs, type TimeInput } from "@langwatch/time";

import { readConversationId } from "./annotation-queue-walk.ts";

/** The drawer view a note shows in: the conversation rail, or the trace's own spans. */
export type AnnotationDrawerMode = "conversation" | "trace";

export type AnnotationTraceFocus = { mode?: AnnotationDrawerMode; spanId?: string };

type FocusAnnotation = AnnotationAnchorStorage & { createdAt?: TimeInput | null };

function newestOf(annotations: readonly FocusAnnotation[]): FocusAnnotation | undefined {
  let newest: FocusAnnotation | undefined;
  let newestMs = Number.NEGATIVE_INFINITY;
  for (const annotation of annotations) {
    const ms = annotation.createdAt ? toEpochMs(annotation.createdAt) : Number.NaN;
    const at = Number.isFinite(ms) ? ms : Number.NEGATIVE_INFINITY;
    if (!newest || at > newestMs) {
      newest = annotation;
      newestMs = at;
    }
  }
  return newest;
}

/**
 * A note on a span or one of its fields opens the trace view on that span; a note on the
 * trace's own fields opens the trace view. A note on the turn or on a message opens the
 * conversation, where notes sit beside the turn, when the trace belongs to one.
 */
export function annotationTraceFocus({
  traceId,
  annotations,
  traceMetadata,
}: {
  traceId: string;
  annotations: readonly FocusAnnotation[];
  traceMetadata?: unknown;
}): AnnotationTraceFocus {
  const isConversation = readConversationId(traceMetadata) !== null;
  const newest = newestOf(annotations);
  const anchor = newest ? readableAnnotationAnchor(newest) : undefined;

  if (anchor?.anchorKind === "span" || anchor?.anchorKind === "field") {
    return anchor.anchorId && anchor.anchorId !== traceId
      ? { mode: "trace", spanId: anchor.anchorId }
      : { mode: "trace" };
  }
  if (isConversation) return { mode: "conversation" };
  return newest ? { mode: "trace" } : {};
}
