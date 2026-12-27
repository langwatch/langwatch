import type {
  Annotation,
  AnnotationByIdInput,
  CreateAnnotationInput,
  DeleteAnnotationInput,
  ListAnnotationsInput,
  ListProjectionAnnotationsInput,
  ProjectionAnnotation,
  UpdateAnnotationInput,
} from "@langwatch/annotation-contract";

/** The traces of one project a GDPR erasure names (ADR-217). */
export type EraseTracesInput = Readonly<{ projectId: string; traceIds: readonly string[] }>;

export type EvaluationCorrectionInput = CreateAnnotationInput & {
  userId: string;
  anchorKind: "evaluation";
  anchorId: string;
  correction: NonNullable<CreateAnnotationInput["correction"]>;
};

export type SavedCorrection = { annotation: Annotation; created: boolean };

/** Private persistence capability for the Annotation service. */
export interface AnnotationRepository {
  create(input: CreateAnnotationInput): Promise<Annotation>;
  /** A competing first save edits the correction the other save just created. */
  saveCorrection(input: EvaluationCorrectionInput): Promise<SavedCorrection>;
  update(input: UpdateAnnotationInput): Promise<Annotation>;
  delete(input: DeleteAnnotationInput): Promise<Annotation>;
  findById(input: AnnotationByIdInput): Promise<Annotation>;
  findAll(input: ListAnnotationsInput): Promise<Annotation[]>;
  findForProjection(input: ListProjectionAnnotationsInput): Promise<ProjectionAnnotation[]>;
  /** Deletes the project's annotations of these traces; a repeat deletes nothing. */
  eraseTraces(input: EraseTracesInput): Promise<number>;
}
