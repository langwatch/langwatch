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

/** Private persistence capability for the Annotation service. */
export interface AnnotationRepository {
  create(input: CreateAnnotationInput): Promise<Annotation>;
  update(input: UpdateAnnotationInput): Promise<Annotation>;
  delete(input: DeleteAnnotationInput): Promise<Annotation>;
  findById(input: AnnotationByIdInput): Promise<Annotation>;
  findAll(input: ListAnnotationsInput): Promise<Annotation[]>;
  findForProjection(input: ListProjectionAnnotationsInput): Promise<ProjectionAnnotation[]>;
  /** Deletes the project's annotations of these traces; a repeat deletes nothing. */
  eraseTraces(input: EraseTracesInput): Promise<number>;
}
