import type { Named } from "@langwatch/module";
import { z } from "zod";

export const annotationAnchorKindSchema = z.enum(["span", "field", "message", "evaluation"]);
export type AnnotationAnchorKind = z.infer<typeof annotationAnchorKindSchema>;

export type AnnotationAnchorStorage = {
  anchorKind: string | null;
  anchorId: string | null;
  anchorPath: string | null;
};

export type ReadableAnnotationAnchor = {
  anchorKind: AnnotationAnchorKind | null;
  anchorId: string | null;
  anchorPath: string | null;
};

export function refineAnnotationAnchorColumns(
  value: AnnotationAnchorColumns,
  context: z.RefinementCtx,
): void {
  if (value.anchorKind && !value.anchorId) {
    context.addIssue({
      code: "custom",
      path: ["anchorId"],
      message: "An anchored comment must name the part of the trace it is on.",
    });
  }

  if (!value.anchorKind && (value.anchorId || value.anchorPath)) {
    context.addIssue({
      code: "custom",
      path: ["anchorKind"],
      message: "A comment about a part of the trace must say what kind it is.",
    });
  }
}

const annotationAnchorColumnsSchemaDefinition = z
  .object({
    anchorKind: annotationAnchorKindSchema.optional().nullable(),
    anchorId: z.string().min(1).optional().nullable(),
    anchorPath: z.string().min(1).optional().nullable(),
  })
  .superRefine(refineAnnotationAnchorColumns);
export interface AnnotationAnchorColumnsSchema extends Named<
  typeof annotationAnchorColumnsSchemaDefinition
> {}
export const annotationAnchorColumnsSchema: AnnotationAnchorColumnsSchema =
  annotationAnchorColumnsSchemaDefinition;
export type AnnotationAnchorColumns = z.infer<typeof annotationAnchorColumnsSchema>;

export const annotationAnchorScopeSchema = z.enum(["trace", "all"]);
export type AnnotationAnchorScope = z.infer<typeof annotationAnchorScopeSchema>;

export function readableAnnotationAnchor(row: AnnotationAnchorStorage): ReadableAnnotationAnchor {
  const kind = annotationAnchorKindSchema.safeParse(row.anchorKind);

  if (!kind.success || !row.anchorId) {
    return { anchorKind: null, anchorId: null, anchorPath: null };
  }

  return {
    anchorKind: kind.data,
    anchorId: row.anchorId,
    anchorPath: row.anchorPath,
  };
}

export function withReadableAnnotationAnchor<T extends AnnotationAnchorStorage>(
  row: T,
): T & ReadableAnnotationAnchor {
  return { ...row, ...readableAnnotationAnchor(row) };
}

export type AnnotationSuggestionField = "input" | "output";

export type AnnotationSuggestionTarget =
  | { kind: "trace"; field: AnnotationSuggestionField }
  | { kind: "span"; spanId: string; field: AnnotationSuggestionField };

/** The field an annotation's expected output suggests into; none when its anchor is not one. */
export function findAnnotationSuggestionTargets({
  traceId,
  anchorKind,
  anchorId,
  anchorPath,
}: {
  traceId: string;
  anchorKind?: string | null;
  anchorId?: string | null;
  anchorPath?: string | null;
}): AnnotationSuggestionTarget[] {
  const anchor = readableAnnotationAnchor({
    anchorKind: anchorKind ?? null,
    anchorId: anchorId ?? null,
    anchorPath: anchorPath ?? null,
  });

  if (!anchor.anchorKind) return [{ kind: "trace", field: "output" }];

  if (anchor.anchorKind !== "field" || !anchor.anchorId) return [];

  if (anchor.anchorPath !== "input" && anchor.anchorPath !== "output") return [];

  return [
    anchor.anchorId === traceId
      ? { kind: "trace", field: anchor.anchorPath }
      : { kind: "span", spanId: anchor.anchorId, field: anchor.anchorPath },
  ];
}

export interface AnnotationSuggestionSource {
  expectedOutput?: string | null;
  anchorKind?: string | null;
  anchorId?: string | null;
  anchorPath?: string | null;
}

/** Whether an annotation suggests the trace's expected output, and what it suggests. */
export type AnnotationSuggestedOutput = { suggested: true; output: string } | { suggested: false };

export function annotationSuggestedOutput({
  annotation,
  traceId,
}: {
  annotation: AnnotationSuggestionSource;
  traceId: string;
}): AnnotationSuggestedOutput {
  const anchor = readableAnnotationAnchor({
    anchorKind: annotation.anchorKind ?? null,
    anchorId: annotation.anchorId ?? null,
    anchorPath: annotation.anchorPath ?? null,
  });
  const isTraceOutput =
    !anchor.anchorKind ||
    (anchor.anchorKind === "field" &&
      anchor.anchorId === traceId &&
      anchor.anchorPath === "output");
  const output = annotation.expectedOutput;

  return isTraceOutput && output !== null && output !== undefined
    ? { suggested: true, output }
    : { suggested: false };
}

export interface AnnotationAnchorRef {
  anchorKind: AnnotationAnchorKind | null;
  anchorId: string | null;
  anchorPath: string | null;
}

const FIELD_LABELS: Record<string, string> = {
  error: "Error",
  input: "Input",
  metadata: "Metadata",
  name: "Name",
  output: "Output",
  params: "Parameters",
  type: "Type",
};

const ANCHOR_SEPARATOR = " · ";

export function describeAnnotationAnchor({
  anchor,
  traceId,
  spanName,
  selfLabel = "Trace",
  withIds = false,
}: {
  anchor: AnnotationAnchorRef;
  traceId: string;
  spanName?: string | null;
  selfLabel?: string | null;
  withIds?: boolean;
}): string | null {
  if (!anchor.anchorKind || !anchor.anchorId) return null;

  if (anchor.anchorKind === "message") return "Message";

  if (anchor.anchorKind === "evaluation") return "Evaluation result";

  const owner = describeAnchorOwner({
    anchorId: anchor.anchorId,
    traceId,
    spanName,
    selfLabel,
    withIds,
  });

  if (anchor.anchorKind === "span") return owner;

  const path = describeFieldPath(anchor.anchorPath);
  if (!owner) return path;

  return path ? `${owner}${ANCHOR_SEPARATOR}${path}` : owner;
}

function describeAnchorOwner({
  anchorId,
  traceId,
  spanName,
  selfLabel,
  withIds,
}: {
  anchorId: string;
  traceId: string;
  spanName?: string | null;
  selfLabel: string | null;
  withIds: boolean;
}): string | null {
  if (anchorId === traceId) {
    if (!selfLabel) return null;

    return withIds ? `${selfLabel} (${shortId(traceId)})` : selfLabel;
  }

  if (!withIds) return `Span ${spanName ?? anchorId}`;

  return spanName ? `${spanName} span (${shortId(anchorId)})` : `span (${shortId(anchorId)})`;
}

function describeFieldPath(anchorPath: string | null): string | null {
  if (!anchorPath) return null;

  const separatorAt = anchorPath.indexOf(".");
  if (separatorAt === -1) return FIELD_LABELS[anchorPath] ?? anchorPath;

  const field = anchorPath.slice(0, separatorAt);
  const key = anchorPath.slice(separatorAt + 1);

  return `${FIELD_LABELS[field] ?? field}${ANCHOR_SEPARATOR}${key}`;
}

function shortId(id: string): string {
  return id.slice(0, 8);
}
