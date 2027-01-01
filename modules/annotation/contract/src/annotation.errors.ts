import { HandledError, NotFoundError } from "@langwatch/handled-error";

export class AnnotationNotFoundError extends HandledError {
  declare readonly code: "annotation_not_found";

  constructor(id: string) {
    super("annotation_not_found", `Annotation ${id} was not found.`, {
      httpStatus: 404,
      fault: "customer",
      meta: { annotationId: id },
    });

    this.name = "AnnotationNotFoundError";
  }
}

export class AnnotationCorrectionExistsError extends HandledError {
  declare readonly code: "annotation_correction_exists";

  constructor() {
    super("annotation_correction_exists", "You already have a correction on this result.", {
      httpStatus: 409,
      fault: "customer",
    });
    this.name = "AnnotationCorrectionExistsError";
  }
}

export class AnnotationQueueMemberInvalidError extends HandledError {
  declare readonly code: "annotation_queue_member_invalid";

  constructor() {
    super(
      "annotation_queue_member_invalid",
      "One or more queue members are not in this organization",
      { httpStatus: 400, fault: "customer" },
    );

    this.name = "AnnotationQueueMemberInvalidError";
  }
}

export class AnnotationScoreInvalidError extends HandledError {
  declare readonly code: "annotation_score_invalid";

  constructor() {
    super("annotation_score_invalid", "One or more annotation scores are not in this project", {
      httpStatus: 400,
      fault: "customer",
    });

    this.name = "AnnotationScoreInvalidError";
  }
}

export class AnnotationScoreNotFoundError extends HandledError {
  declare readonly code: "annotation_score_not_found";

  constructor(scoreId: string) {
    super("annotation_score_not_found", `Annotation score ${scoreId} was not found.`, {
      httpStatus: 404,
      fault: "customer",
      meta: { scoreId },
    });

    this.name = "AnnotationScoreNotFoundError";
  }
}

export class AnnotationAnnotatorInvalidError extends HandledError {
  declare readonly code: "annotation_annotator_invalid";

  constructor() {
    super(
      "annotation_annotator_invalid",
      "One or more annotators are not available in this project",
      { httpStatus: 400, fault: "customer" },
    );

    this.name = "AnnotationAnnotatorInvalidError";
  }
}

export class AnnotationQueueNameReservedError extends HandledError {
  declare readonly code: "annotation_queue_name_reserved";

  constructor(slug: string) {
    super("annotation_queue_name_reserved", "That annotation queue name is reserved", {
      httpStatus: 409,
      fault: "customer",
      meta: { slug },
    });

    this.name = "AnnotationQueueNameReservedError";
  }
}

export class AnnotationQueueNameTakenError extends HandledError {
  declare readonly code: "annotation_queue_name_taken";

  constructor(slug: string) {
    super("annotation_queue_name_taken", "An annotation queue with this name already exists", {
      httpStatus: 409,
      fault: "customer",
      meta: { slug },
    });

    this.name = "AnnotationQueueNameTakenError";
  }
}

export class AnnotationQueueItemNotFoundError extends NotFoundError {
  declare readonly code: "annotation_queue_item_not_found";

  constructor(queueItemId: string) {
    super(
      "annotation_queue_item_not_found",
      { resource: "Queue item", id: queueItemId },
      {
        meta: { queueItemId },
      },
    );

    this.name = "AnnotationQueueItemNotFoundError";
  }
}

export class AnnotationQueueNotFoundError extends NotFoundError {
  declare readonly code: "annotation_queue_not_found";

  constructor(queueId: string) {
    super(
      "annotation_queue_not_found",
      { resource: "Annotation queue", id: queueId },
      { meta: { queueId } },
    );
    this.name = "AnnotationQueueNotFoundError";
  }
}

export class AnnotationAnnotatorReferenceInvalidError extends HandledError {
  declare readonly code: "annotation_annotator_reference_invalid";

  constructor(annotator: string) {
    super("annotation_annotator_reference_invalid", "Invalid annotator", {
      httpStatus: 400,
      fault: "customer",
      meta: { annotator },
    });

    this.name = "AnnotationAnnotatorReferenceInvalidError";
  }
}
