/**
 * @vitest-environment node
 * User's erased fact reaches experiment's own subscriber, which clears experiment's rows (§9.1).
 * @see modules/experiment/specs/experiment-result-feedback.feature
 */
import {
  createTenantId,
  defineAggregate,
  definePipeline,
  EventSchema,
  EventSourcing,
} from "@langwatch/eventing";
import { EventStoreMemory } from "@langwatch/eventing/testing";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { USER_ERASED_EVENT_TYPE, userErasedEventDataSchema } from "@langwatch/user-contract";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { newRunHistory } from "../../__tests__/support/stored-cells.ts";
import type { ExperimentPeopleRepository } from "../../repositories/experiment-people.repository.ts";
import { MemoryExperimentResultFeedbackRepository } from "../../repositories/memory/memory.experiment-result-feedback.repository.ts";
import { ExperimentResultFeedbackService } from "../../services/experiment-result-feedback.service.ts";
import type { ExperimentService } from "../../services/experiment.service.ts";
import { buildExperimentLifecyclePipeline } from "../experiment-lifecycle.pipeline.ts";

const ANA = "user_ana";
const BEN = "user_ben";
const closers: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

/** User's pipeline as its contract names the event. */
const userStandIn = () =>
  definePipeline({
    name: "user_stand_in",
    aggregate: defineAggregate({ type: "user_account" }),
  })
    .withEvents([
      z.object({
        ...EventSchema.shape,
        type: z.literal(USER_ERASED_EVENT_TYPE),
        data: userErasedEventDataSchema,
      }),
    ])
    .build();

/** Ana and Ben each rated one output in a kept project and one in a project Ana owns alone. */
async function harness() {
  const feedback = MemoryExperimentResultFeedbackRepository.create();
  for (const projectId of ["kept", "owned"]) {
    for (const userId of [ANA, BEN]) {
      await feedback.upsert({
        id: `${projectId}:${userId}`,
        projectId,
        experimentId: "experiment_1",
        resultKey: "v1:key",
        runId: "run_1",
        rowIndex: 0,
        targetId: "target_a",
        traceId: null,
        userId,
        verdict: "down",
        comment: "Too curt",
      });
    }
  }
  const service = ExperimentResultFeedbackService.create({
    feedback,
    runs: newRunHistory(),
    experiments: createApiFixture<ExperimentService>({}),
    people: createApiFixture<ExperimentPeopleRepository>({}),
    newId: () => "unused",
  });
  const forgetUser = vi.fn(service.forgetUser.bind(service));
  const eventing = new EventSourcing({ eventStore: EventStoreMemory.createForTesting() });
  closers.push(() => eventing.close());
  const user = eventing.register(userStandIn());
  eventing.register(buildExperimentLifecyclePipeline({ forgetUser }));
  let delivered = 0;
  /** Records the fact and waits until experiment has handled it. */
  const erased = async (projects: { erasedProjectIds?: string[] }) => {
    delivered += 1;
    const tenantId = createTenantId(ANA);
    await user.service.storeEvents(
      [
        {
          id: `event-${delivered}`,
          aggregateId: ANA,
          aggregateType: "user_account",
          tenantId,
          type: USER_ERASED_EVENT_TYPE,
          version: "2026-10-01",
          createdAt: delivered,
          occurredAt: delivered,
          data: { tenantId: ANA, userId: ANA, occurredAt: delivered, ...projects },
        },
      ],
      { tenantId },
    );
    await vi.waitFor(() => expect(forgetUser.mock.settledResults).toHaveLength(delivered));
    expect(forgetUser.mock.settledResults.at(-1)?.type).toBe("fulfilled");
  };
  const rows = () =>
    feedback
      .findEvery()
      .map((row) => [row.id, row.userId, row.comment])
      .toSorted(([a], [b]) => String(a).localeCompare(String(b)));
  return { erased, rows };
}

describe("experiment's verdicts when user records an account erased", () => {
  /** @scenario "An erased person's verdicts stay without their name" */
  it("takes the name off in every project and keeps the rest, however often delivered", async () => {
    const { erased, rows } = await harness();

    // A fact recorded before it named projects.
    await erased({});
    await erased({});

    expect(rows()).toEqual([
      [`kept:${ANA}`, null, "Too curt"],
      [`kept:${BEN}`, BEN, "Too curt"],
      [`owned:${ANA}`, null, "Too curt"],
      [`owned:${BEN}`, BEN, "Too curt"],
    ]);
  });

  /** @scenario "Verdicts in a project erased with its owner are deleted" */
  it("deletes every verdict of the projects erased with the account, and no other's", async () => {
    const { erased, rows } = await harness();

    await erased({ erasedProjectIds: ["owned"] });
    await erased({ erasedProjectIds: ["owned"] });

    expect(rows()).toEqual([
      [`kept:${ANA}`, null, "Too curt"],
      [`kept:${BEN}`, BEN, "Too curt"],
    ]);
  });
});
