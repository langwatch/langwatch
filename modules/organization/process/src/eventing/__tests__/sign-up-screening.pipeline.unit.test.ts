/**
 * @vitest-environment node
 *
 * signup_screening: the screened fact holds ids and enums only (ADR-219, §9); a daily sweep and
 * an erased account delete attempts. @see specs/auth/sign-up-screening.feature
 */
import { createTenantId, type EventSubscriberDefinition } from "@langwatch/eventing";
import {
  SIGN_UP_SCREENED_EVENT_TYPE,
  signUpScreenedEventDataSchema,
} from "@langwatch/organization-contract";
import { USER_ERASED_EVENT_TYPE } from "@langwatch/user-contract";
import { describe, expect, it, vi } from "vitest";

import { RecordSignUpScreenedCommand } from "../sign-up-screening.commands.ts";
import type { RecordSignUpScreenedCommandData } from "../sign-up-screening.events.ts";
import { buildSignUpScreeningPipeline } from "../sign-up-screening.pipeline.ts";
import {
  SIGN_UP_ATTEMPT_SWEEP_INTERVAL_MS,
  SIGN_UP_ATTEMPT_SWEEP_PROCESS_NAME,
} from "../sign-up-screening.process.ts";

/** The pipeline over doubles of the attempt store and the process store, and its peer lanes. */
function built() {
  const attempts = {
    sweep: vi.fn(async () => 2),
    eraseForUser: vi.fn(async (_input: { userId: string }) => undefined),
  };
  const retention = { deleteDispatchedBefore: vi.fn(async () => 0) };
  const definition = buildSignUpScreeningPipeline({ attempts, retention });
  const subscribers = new Map<string, EventSubscriberDefinition>();
  const registry = {
    registerEventSubscriber: (subscriber: EventSubscriberDefinition) =>
      void subscribers.set(subscriber.name, subscriber),
  };
  for (const projection of definition.globalProjections ?? [])
    projection.register(registry as never);
  return { attempts, retention, definition, subscribers };
}

const SCREENED: RecordSignUpScreenedCommandData = {
  tenantId: "platform",
  screeningId: "screening_1",
  door: "social",
  decision: "unsure",
  decidedBy: "model",
  signalIds: ["random_address"],
  underReview: true,
  occurredAt: Date.UTC(2026, 11, 4, 12),
};

describe("organization's signup_screening pipeline", () => {
  /** @scenario "The screened fact carries ids and enums only" */
  it("records one fact on the screening, with no tenant, address or name in its data", () => {
    const [event] = new RecordSignUpScreenedCommand().handle({
      tenantId: createTenantId("platform"),
      aggregateId: "screening_1",
      type: RecordSignUpScreenedCommand.schema.type,
      data: SCREENED,
    });

    expect(event?.type).toBe(SIGN_UP_SCREENED_EVENT_TYPE);
    expect(event?.aggregateId).toBe("screening_1");
    expect(event?.tenantId).toBe("platform");
    expect(Object.keys(event?.data ?? {}).toSorted()).toEqual([
      "decidedBy",
      "decision",
      "door",
      "occurredAt",
      "screeningId",
      "signalIds",
      "underReview",
    ]);
    expect(signUpScreenedEventDataSchema.validate({ ...event?.data, email: "sam@acme.io" })).toBe(
      false,
    );
  });

  /** @scenario "The sweep wakes daily and an erased account reaches the attempt store" */
  it("wakes its sweep daily, and the sweep deletes expired attempts and prunes its outbox", async () => {
    const { attempts, retention, definition } = built();
    const process = definition.processManagers.get(SIGN_UP_ATTEMPT_SWEEP_PROCESS_NAME);

    expect(process?.config.schedule?.everyMs).toBe(SIGN_UP_ATTEMPT_SWEEP_INTERVAL_MS);
    await process?.config.intents?.sweep?.run(
      { scheduledFor: 1 },
      {
        processName: SIGN_UP_ATTEMPT_SWEEP_PROCESS_NAME,
        projectId: "global",
        processKey: "global",
        tenantId: "global",
        messageKey: "sweep:1",
        attempt: 1,
      },
    );

    expect(attempts.sweep).toHaveBeenCalledTimes(1);
    expect(retention.deleteDispatchedBefore).toHaveBeenCalledWith(
      expect.objectContaining({ processName: SIGN_UP_ATTEMPT_SWEEP_PROCESS_NAME }),
    );
  });

  /** @scenario "The sweep wakes daily and an erased account reaches the attempt store" */
  it("deletes an erased account's attempts when the user erased fact arrives", async () => {
    const { attempts, subscribers } = built();
    const lane = subscribers.get("signup_screening.signUpAttemptsUserErased");

    expect(lane?.eventTypes).toEqual([USER_ERASED_EVENT_TYPE]);
    await lane?.handle(
      {
        id: "event-erased",
        aggregateId: "user_sam",
        aggregateType: "user",
        tenantId: "platform",
        createdAt: 1,
        occurredAt: 1,
        type: USER_ERASED_EVENT_TYPE,
        version: "2026-10-09",
        data: { tenantId: "platform", userId: "user_sam", occurredAt: 1 },
      } as never,
      { tenantId: "platform", aggregateId: "user_sam" } as never,
    );

    expect(attempts.eraseForUser).toHaveBeenCalledWith({ userId: "user_sam" });
  });
});
