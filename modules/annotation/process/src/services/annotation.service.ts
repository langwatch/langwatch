import {
  ANNOTATION_KSUID_RESOURCE,
  annotationByIdInputSchema,
  annotationCorrectionSchema,
  createAnnotationInputSchema,
  createUnattributedAnnotationSchema,
  deleteAnnotationInputSchema,
  listAnnotationsInputSchema,
  listProjectionAnnotationsInputSchema,
  refineAnnotationCorrection,
  updateAnnotationInputSchema,
  type Annotation,
  type AnnotationByIdInput,
  type CreateAnnotationInput,
  type CreateUnattributedAnnotationInput,
  type DeleteAnnotationInput,
  type ListAnnotationsInput,
  type ListProjectionAnnotationsInput,
  type ProjectionAnnotation,
  type UpdateAnnotationInput,
} from "@langwatch/annotation-contract";
import { generate } from "@langwatch/ksuid";
import { z } from "zod";

import type {
  AnnotationRepository,
  EvaluationCorrectionInput,
} from "../repositories/annotation.repository.ts";
import type { AnnotationFactsService } from "./annotation-facts.service.ts";

const correctableSchema = z
  .object({
    anchorKind: z.string().nullable(),
    correction: annotationCorrectionSchema.nullable().optional(),
  })
  .superRefine(refineAnnotationCorrection);

/** Every write is recorded as annotation's fact once it is stored; a refused write records none. */
export class AnnotationService {
  #repository: AnnotationRepository;
  #facts: AnnotationFactsService;

  private constructor(repository: AnnotationRepository, facts: AnnotationFactsService) {
    this.#repository = repository;
    this.#facts = facts;
  }

  static create({
    repository,
    facts,
  }: {
    repository: AnnotationRepository;
    facts: AnnotationFactsService;
  }): AnnotationService {
    return new AnnotationService(repository, facts);
  }

  create(input: CreateAnnotationInput): Promise<Annotation> {
    const parsed = createAnnotationInputSchema.parse(input);
    const { userId, anchorKind, anchorId, correction } = parsed;
    if (userId && anchorKind === "evaluation" && anchorId && correction) {
      return this.#saveCorrection({ ...parsed, userId, anchorKind, anchorId, correction });
    }
    return this.#recordCreated(this.#repository.create(parsed));
  }

  createUnattributed(input: CreateUnattributedAnnotationInput): Promise<Annotation> {
    const parsed = createUnattributedAnnotationSchema.parse(input);

    return this.create({
      ...parsed,
      id: generate(ANNOTATION_KSUID_RESOURCE).toString(),
      userId: null,
      scoreOptions: {},
      expectedOutput: null,
    });
  }

  async update(input: UpdateAnnotationInput): Promise<Annotation> {
    const parsed = updateAnnotationInputSchema.parse(input);
    if (parsed.correction) await this.#assertCorrectable(parsed);
    return this.#recordUpdated(this.#repository.update(parsed));
  }

  delete(input: DeleteAnnotationInput): Promise<Annotation> {
    return this.#recordDeleted(this.#repository.delete(deleteAnnotationInputSchema.parse(input)));
  }

  getById(input: AnnotationByIdInput): Promise<Annotation> {
    const parsed = annotationByIdInputSchema.parse(input);

    return this.#repository.findById(parsed);
  }

  list(input: ListAnnotationsInput): Promise<Annotation[]> {
    return this.#repository.findAll(listAnnotationsInputSchema.parse(input));
  }

  listForProjection(input: ListProjectionAnnotationsInput): Promise<ProjectionAnnotation[]> {
    return this.#repository.findForProjection(listProjectionAnnotationsInputSchema.parse(input));
  }

  /** An update names no anchor, so the stored one decides whether it may carry a correction. */
  async #assertCorrectable({
    id,
    projectId,
    correction,
  }: Pick<UpdateAnnotationInput, "id" | "projectId" | "correction">): Promise<void> {
    const { anchorKind } = await this.#repository.findById({ id, projectId });
    correctableSchema.parse({ anchorKind, correction });
  }

  async #saveCorrection(input: EvaluationCorrectionInput): Promise<Annotation> {
    const { annotation, created } = await this.#repository.saveCorrection(input);
    if (created) await this.#facts.annotationCreated({ annotation });
    else await this.#facts.annotationUpdated({ annotation });
    return annotation;
  }

  async #recordCreated(write: Promise<Annotation>): Promise<Annotation> {
    const annotation = await write;
    await this.#facts.annotationCreated({ annotation });
    return annotation;
  }

  async #recordUpdated(write: Promise<Annotation>): Promise<Annotation> {
    const annotation = await write;
    await this.#facts.annotationUpdated({ annotation });
    return annotation;
  }

  async #recordDeleted(write: Promise<Annotation>): Promise<Annotation> {
    const annotation = await write;
    await this.#facts.annotationDeleted({ annotation });
    return annotation;
  }
}
