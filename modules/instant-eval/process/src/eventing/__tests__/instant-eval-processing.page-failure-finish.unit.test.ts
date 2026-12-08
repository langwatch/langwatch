/**
 * A page that fails for good ends its run as failed: the process manager emits the finish, the
 * finish step records it once the bus answers, and the run's projection reports it failed.
 * @see modules/instant-eval/specs/instant-eval-pipeline.feature
 */

import type { IntentContext } from "@langwatch/eventing";
import {
  INSTANT_EVAL_AGGREGATE_TYPE,
  INSTANT_EVAL_EVENT_TYPES,
  INSTANT_EVAL_EVENT_VERSIONS,
  instantEvalFinishedEventSchema,
} from "@langwatch/instant-eval-contract";
import { describe, expect, it } from "vitest";

import { handleInstantEvalPageFailed } from "../instant-eval-processing-evolution.process.ts";
import type { createInstantEvalFinishHandler } from "../instant-eval-processing.intent.ts";
import {
  applyInstantEvalRunEvent,
  INITIAL_INSTANT_EVAL_RUN_STATE,
} from "../instant-eval-run.projection.ts";
import {
  context,
  deliverFinishAfterOneBlink,
  PROJECT_ID,
  RUN_ID,
  running,
  view,
} from "./instant-eval-process.fixtures.ts";

type FinishPayload = Parameters<ReturnType<typeof createInstantEvalFinishHandler>>[0];

const intentContext = (attempt: number): IntentContext => ({
  processName: "instantEval",
  projectId: PROJECT_ID,
  processKey: RUN_ID,
  tenantId: PROJECT_ID,
  messageKey: `finish:${RUN_ID}:failed`,
  attempt,
});

/** Fails the page, then delivers its finish across one failed write and one that lands. */
async function redeliverPageFailureFinish() {
  const { ctx, emitted } = context();
  handleInstantEvalPageFailed(running, view({ page: 2, errorCode: "instant_eval_not_found" }), ctx);

  return deliverFinishAfterOneBlink({
    payload: emitted[0]!.payload as FinishPayload,
    intentContext,
  });
}

describe("given a run whose page failed because its run row was never visible", () => {
  describe("when the finish it asked for is recorded on a redelivery", () => {
    /** @scenario "A page failure whose finish is redelivered ends the run failed" */
    it("rethrows the first attempt's failed write so the outbox redelivers", async () => {
      const { blip, firstError } = await redeliverPageFailureFinish();

      expect(firstError).toBe(blip);
    });

    /** @scenario "A page failure whose finish is redelivered ends the run failed" */
    it("records the redelivered finish as failed with the page's code", async () => {
      const { recorded } = await redeliverPageFailureFinish();

      expect(recorded).toEqual([
        expect.objectContaining({ outcome: "failed", errorCode: "instant_eval_not_found" }),
      ]);
    });

    /** @scenario "A page failure whose finish is redelivered ends the run failed" */
    it("projects the run as failed with that code", async () => {
      const { recorded } = await redeliverPageFailureFinish();
      const { tenantId: _tenantId, occurredAt, ...data } = recorded[0]!;
      const finished = instantEvalFinishedEventSchema.parse({
        id: "evt-finished",
        aggregateId: RUN_ID,
        aggregateType: INSTANT_EVAL_AGGREGATE_TYPE,
        tenantId: PROJECT_ID,
        createdAt: occurredAt,
        occurredAt,
        version: INSTANT_EVAL_EVENT_VERSIONS.FINISHED,
        type: INSTANT_EVAL_EVENT_TYPES.FINISHED,
        data,
      });

      expect(applyInstantEvalRunEvent(INITIAL_INSTANT_EVAL_RUN_STATE, finished)).toMatchObject({
        status: "FAILED",
        error: "instant_eval_not_found",
      });
    });
  });
});
