/**
 * A page that fails for good ends its run as failed: the process manager emits the finish, the
 * finish step records it once the bus answers, and the run's projection reports it failed.
 * @see modules/instant-eval/specs/instant-eval-pipeline.feature
 */

import type { IntentContext } from "@langwatch/eventing";
import {
  instantEvalFinishedEventSchema,
  type InstantEvalProcessingEvent,
} from "@langwatch/instant-eval-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { beforeEach, describe, expect, it } from "vitest";

import { handleInstantEvalPageFailed } from "../instant-eval-processing-evolution.process.ts";
import {
  createInstantEvalFinishHandler,
  type InstantEvalOutcomeCommands,
  type InstantEvalRunExecutor,
} from "../instant-eval-processing.intent.ts";
import {
  applyInstantEvalRunEvent,
  INITIAL_INSTANT_EVAL_RUN_STATE,
  type InstantEvalRunProjectionState,
} from "../instant-eval-run.projection.ts";
import {
  context,
  NOW,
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

describe("given a run whose page failed because its run row was never visible", () => {
  describe("when the finish it asked for is recorded on a redelivery", () => {
    let firstAttempt: Promise<unknown>;
    let recorded: Record<string, unknown>[];
    let folded: InstantEvalRunProjectionState;

    beforeEach(async () => {
      const { ctx, emitted } = context();
      handleInstantEvalPageFailed(
        running,
        view({ page: 2, errorCode: "instant_eval_not_found" }),
        ctx,
      );
      const payload = emitted[0]!.payload as FinishPayload;

      let calls = 0;
      recorded = [];
      const handler = createInstantEvalFinishHandler({
        executor: createApiFixture<InstantEvalRunExecutor>(
          { finish: async () => ({ costUsd: 0, priceUsd: 0 }) },
          "executor",
        ),
        commands: () =>
          createApiFixture<InstantEvalOutcomeCommands>(
            {
              recordFinished: async (args: Record<string, unknown>) => {
                calls += 1;
                if (calls === 1) throw new Error("bus is away");
                recorded.push(args);

                return undefined;
              },
            },
            "commands",
          ),
        clock: () => NOW,
      });

      firstAttempt = handler(payload, intentContext(1)).catch((error: Error) => error.message);
      await firstAttempt;
      await handler(payload, intentContext(2));

      const { tenantId: _tenantId, occurredAt, ...data } = recorded[0]!;
      const finished: InstantEvalProcessingEvent = instantEvalFinishedEventSchema.parse({
        id: "evt-finished",
        aggregateId: RUN_ID,
        aggregateType: "instant_eval_run",
        tenantId: PROJECT_ID,
        createdAt: occurredAt,
        occurredAt,
        version: "2026-09-18",
        type: "lw.obs.instant_eval.finished",
        data,
      });
      folded = applyInstantEvalRunEvent(INITIAL_INSTANT_EVAL_RUN_STATE, finished);
    });

    /** @scenario "A page failure whose finish is redelivered ends the run failed" */
    it("rethrows the first attempt's failed write so the outbox redelivers", async () => {
      expect(await firstAttempt).toBe("bus is away");
    });

    /** @scenario "A page failure whose finish is redelivered ends the run failed" */
    it("records the redelivered finish as failed with the page's code", () => {
      expect(recorded).toEqual([
        expect.objectContaining({ outcome: "failed", errorCode: "instant_eval_not_found" }),
      ]);
    });

    /** @scenario "A page failure whose finish is redelivered ends the run failed" */
    it("projects the run as failed with that code", () => {
      expect(folded).toMatchObject({ status: "FAILED", error: "instant_eval_not_found" });
    });
  });
});
