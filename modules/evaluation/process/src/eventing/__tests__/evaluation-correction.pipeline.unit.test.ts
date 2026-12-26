/**
 * @vitest-environment node
 * What evaluation hears of a correction that changed or is gone (ADR-283).
 * @see modules/evaluation/specs/online-evaluation-review.feature
 */
import {
  ANNOTATION_DELETED_EVENT_TYPE,
  ANNOTATION_UPDATED_EVENT_TYPE,
  annotationDeletedEventDataSchema,
  annotationUpdatedEventDataSchema,
} from "@langwatch/annotation-contract";
import {
  createTenantId,
  defineAggregate,
  definePipeline,
  EventSchema,
  EventSourcing,
} from "@langwatch/eventing";
import { EventStoreMemory } from "@langwatch/eventing/testing";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { buildEvaluationCorrectionPipeline } from "../evaluation-correction.pipeline.ts";

const PROJECT = createTenantId("project-1");

/** annotation's side, as far as this peer sees it. */
function annotationStandIn() {
  return definePipeline({ name: "annotation", aggregate: defineAggregate({ type: "annotation" }) })
    .withEvents([
      z.object({
        ...EventSchema.shape,
        type: z.literal(ANNOTATION_UPDATED_EVENT_TYPE),
        data: annotationUpdatedEventDataSchema,
      }),
      z.object({
        ...EventSchema.shape,
        type: z.literal(ANNOTATION_DELETED_EVENT_TYPE),
        data: annotationDeletedEventDataSchema,
      }),
    ])
    .build();
}

const named = (annotationId: string) => ({
  annotationId,
  projectId: "project-1",
  traceId: "trace-1",
  occurredAt: 1,
});
const envelopeOf = (annotationId: string) =>
  ({
    aggregateId: annotationId,
    aggregateType: "annotation",
    tenantId: PROJECT,
    version: "2026-12-20",
    createdAt: 1,
    occurredAt: 1,
  }) as const;

const updatedOn = (annotationId: string, anchorKind: "evaluation" | "span") =>
  ({
    ...envelopeOf(annotationId),
    id: "updated-" + annotationId,
    type: ANNOTATION_UPDATED_EVENT_TYPE,
    data: {
      ...named(annotationId),
      comment: "It is rude",
      isThumbsUp: null,
      expectedOutput: null,
      scoreOptions: {},
      anchorKind,
      anchorId: "evaluation-1",
      anchorPath: null,
      createdAt: 1,
      updatedAt: 1,
    },
  }) as const;

const deleted = (annotationId: string, anchor: { anchorKind?: "evaluation"; anchorId?: string }) =>
  ({
    ...envelopeOf(annotationId),
    id: "deleted-" + annotationId,
    type: ANNOTATION_DELETED_EVENT_TYPE,
    data: { ...named(annotationId), ...anchor },
  }) as const;

describe("given annotation records that comments changed or were deleted", () => {
  /** @scenario "An example follows the correction it was made from" */
  it("follows the ones on a result, and no other", async () => {
    const followCorrection = vi.fn(async () => {});
    const eventing = new EventSourcing({ eventStore: EventStoreMemory.createForTesting() });
    const annotation = eventing.register(annotationStandIn());
    eventing.register(buildEvaluationCorrectionPipeline({ corrections: { followCorrection } }));

    await annotation.service.storeEvents(
      [
        updatedOn("on-a-span", "span"),
        deleted("recorded-without-anchor", {}),
        updatedOn("changed", "evaluation"),
        deleted("gone", { anchorKind: "evaluation", anchorId: "evaluation-2" }),
      ],
      { tenantId: PROJECT },
    );
    await vi.waitFor(() => expect(followCorrection).toHaveBeenCalledTimes(2));

    expect(followCorrection).toHaveBeenCalledWith({
      projectId: "project-1",
      annotationId: "changed",
      evaluationId: "evaluation-1",
    });
    expect(followCorrection).toHaveBeenCalledWith({
      projectId: "project-1",
      annotationId: "gone",
      evaluationId: "evaluation-2",
    });
    await eventing.close();
  });
});
