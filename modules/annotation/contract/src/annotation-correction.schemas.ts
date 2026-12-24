import type { Named } from "@langwatch/module";
import { z } from "zod";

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
