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

/**
 * What an evaluation result should have been, in the words of a person who disagrees with it:
 * a verdict, a label or a score, kept on an annotation anchored to that result.
 * @see dev/docs/adr/283-judge-corrections-and-review-batches.md
 */
const annotationCorrectionSchemaDefinition = z
  .object({
    passed: z.boolean().optional(),
    label: z.string().min(1).max(500).optional(),
    score: z.number().optional(),
  })
  .strict()
  .refine(({ passed, label, score }) => [passed, label, score].some((it) => it !== undefined), {
    message: "A correction names the answer the result should have had.",
  });
export interface AnnotationCorrectionSchema extends Named<
  typeof annotationCorrectionSchemaDefinition
> {}
export const annotationCorrectionSchema: AnnotationCorrectionSchema =
  annotationCorrectionSchemaDefinition;
export type AnnotationCorrection = z.infer<typeof annotationCorrectionSchema>;

/** A correction in the words a result reads in: Pass, Fail, the label or the score. */
export function describeAnnotationCorrection({
  passed,
  label,
  score,
}: AnnotationCorrection): string {
  if (passed !== undefined) return passed ? "Pass" : "Fail";
  return label ?? String(score);
}

/** What an annotation says on one line: the answer it asks for, then its comment. */
export function describeAnnotationRemark({
  comment,
  correction,
}: {
  comment: string | null;
  correction?: AnnotationCorrection | null | undefined;
}): string {
  const shouldBe = correction ? `Should be ${describeAnnotationCorrection(correction)}` : "";
  return [shouldBe, comment].filter(Boolean).join(". ");
}

/** Only a comment on an evaluation result corrects one. */
export function refineAnnotationCorrection(
  value: {
    correction?: AnnotationCorrection | null | undefined;
    anchorKind?: string | null | undefined;
  },
  context: z.RefinementCtx,
): void {
  if (!value.correction || value.anchorKind === "evaluation") return;
  context.addIssue({
    code: "custom",
    path: ["correction"],
    message: "Only a comment on an evaluation result carries a correction.",
  });
}

const storedAnnotationCorrectionSchemaDefinition = annotationCorrectionSchemaDefinition
  .nullable()
  .catch(null);
export interface StoredAnnotationCorrectionSchema extends Named<
  typeof storedAnnotationCorrectionSchemaDefinition
> {}
/** A stored correction; one this release cannot read is none, so the annotation still answers. */
export const storedAnnotationCorrectionSchema: StoredAnnotationCorrectionSchema =
  storedAnnotationCorrectionSchemaDefinition;
