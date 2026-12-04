/**
 * @vitest-environment node
 *
 * signup_screening: the screened fact holds ids and enums only (ADR-219, §9); a daily sweep and
 * an erased account delete attempts. @see specs/auth/sign-up-screening.feature
 */
import { createTenantId, type EventSubscriberDefinition } from "@langwatch/eventing";
import {
  SIGN_UP_SCREENED_EVENT_TYPE,
  SIGN_UP_SCREENING_ACCEPTED_EVENT_TYPE,
  SIGN_UP_SCREENING_SWITCHED_OFF_EVENT_TYPE,
  signUpScreenedEventDataSchema,
  signUpScreeningAcceptedEventDataSchema,
} from "@langwatch/organization-contract";
import { USER_DEACTIVATED_EVENT_TYPE, USER_ERASED_EVENT_TYPE } from "@langwatch/user-contract";
import { describe, expect, it, vi } from "vitest";

import {
  SIGN_UP_REFUSAL_DIGEST_INTERVAL_MS,
  SIGN_UP_REFUSAL_DIGEST_PROCESS_NAME,
} from "../sign-up-refusal-digest.process.ts";
import {
  AcceptSignUpScreeningCommand,
  RecordSignUpScreenedCommand,
  RecordSignUpScreeningSwitchedOffCommand,
} from "../sign-up-screening.commands.ts";
import type { RecordSignUpScreenedCommandData } from "../sign-up-screening.events.ts";
import {
  buildSignUpScreeningPipeline,
  SIGN_UP_CARD_DELAY_MS,
} from "../sign-up-screening.pipeline.ts";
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
  const announcements = {
    announce: vi.fn(async (_input: { screeningId: string }) => undefined),
    digest: vi.fn(async () => undefined),
  };
  const reviews = {
    switchedOff: vi.fn(async (_input: { userId: string; occurredAt: number }) => undefined),
  };
  const definition = buildSignUpScreeningPipeline({
    attempts,
    announcements,
    reviews,
    retention,
  });
  const subscribers = new Map<string, EventSubscriberDefinition>();
  const registry = {
    registerEventSubscriber: (subscriber: EventSubscriberDefinition) =>
      void subscribers.set(subscriber.name, subscriber),
  };
  for (const projection of definition.globalProjections ?? [])
    projection.register(registry as never);
  return { attempts, announcements, reviews, retention, definition, subscribers };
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

  /** @scenario "The screened fact carries ids and enums only" */
  it("adds the model's answer and reason code, and refuses free text for either", () => {
    const [event] = new RecordSignUpScreenedCommand().handle({
      tenantId: createTenantId("platform"),
      aggregateId: "screening_1",
      type: RecordSignUpScreenedCommand.schema.type,
      data: { ...SCREENED, modelAnswer: "refuse", modelReason: "random_identity" },
    });

    expect(event?.data).toMatchObject({ modelAnswer: "refuse", modelReason: "random_identity" });
    expect(Object.keys(event?.data ?? {})).toHaveLength(9);
    expect(
      signUpScreenedEventDataSchema.validate({ ...event?.data, modelReason: "looks random" }),
    ).toBe(false);
    expect(signUpScreenedEventDataSchema.validate({ ...event?.data, modelAnswer: "block" })).toBe(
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

  /** @scenario "Each screened sign-up is posted once, coloured by its verdict" */
  it("posts the card from a worker subscriber on the screened fact, after the door links the account", async () => {
    const { definition, announcements } = built();
    const card = definition.eventSubscribers.get("signUpScreenedCard");

    expect(card?.eventTypes).toEqual([SIGN_UP_SCREENED_EVENT_TYPE]);
    expect(card?.options?.delay).toBe(SIGN_UP_CARD_DELAY_MS);
    const [event] = new RecordSignUpScreenedCommand().handle({
      tenantId: createTenantId("platform"),
      aggregateId: "screening_1",
      type: RecordSignUpScreenedCommand.schema.type,
      data: SCREENED,
    });
    await card?.handle(event as never, { tenantId: "platform", aggregateId: "screening_1" });

    expect(announcements.announce).toHaveBeenCalledWith({ screeningId: "screening_1" });
  });

  /** @scenario "Past 10 refusals in 15 minutes the rest wait for one digest" */
  it("wakes the refusal digest every 15 minutes", async () => {
    const { definition, announcements } = built();
    const process = definition.processManagers.get(SIGN_UP_REFUSAL_DIGEST_PROCESS_NAME);

    expect(process?.config.schedule?.everyMs).toBe(SIGN_UP_REFUSAL_DIGEST_INTERVAL_MS);
    expect(SIGN_UP_REFUSAL_DIGEST_INTERVAL_MS).toBe(15 * 60 * 1000);
    await process?.config.intents?.digest?.run(
      { scheduledFor: 1 },
      {
        processName: SIGN_UP_REFUSAL_DIGEST_PROCESS_NAME,
        projectId: "global",
        processKey: "global",
        tenantId: "global",
        messageKey: "digest:1",
        attempt: 1,
      },
    );

    expect(announcements.digest).toHaveBeenCalledTimes(1);
  });

  /** @scenario "Switching an account off while under review is recorded with ids only" */
  it("closes an account's open reviews when the user deactivated fact arrives", async () => {
    const { reviews, subscribers } = built();
    const lane = subscribers.get("signup_screening.signUpReviewUserDeactivated");

    expect(lane?.eventTypes).toEqual([USER_DEACTIVATED_EVENT_TYPE]);
    await lane?.handle(
      {
        id: "event-deactivated",
        aggregateId: "user_sam",
        aggregateType: "user_account",
        tenantId: "user_sam",
        createdAt: 7,
        occurredAt: 7,
        type: USER_DEACTIVATED_EVENT_TYPE,
        version: "2026-10-01",
        data: { tenantId: "user_sam", userId: "user_sam", occurredAt: 7 },
      } as never,
      { tenantId: "user_sam", aggregateId: "user_sam" } as never,
    );

    expect(reviews.switchedOff).toHaveBeenCalledWith({ userId: "user_sam", occurredAt: 7 });
  });

  /** @scenario "Accept clears the review and records an accepted fact with ids only" */
  it("records accept and switch-off once per screening, with ids only", () => {
    const tenantId = createTenantId("platform");
    const [accepted] = new AcceptSignUpScreeningCommand().handle({
      tenantId,
      aggregateId: "screening_1",
      type: AcceptSignUpScreeningCommand.schema.type,
      data: {
        tenantId: "platform",
        screeningId: "screening_1",
        userId: "user_sam",
        operatorId: "user_ops",
        occurredAt: 9,
      },
    });
    const [switchedOff] = new RecordSignUpScreeningSwitchedOffCommand().handle({
      tenantId,
      aggregateId: "screening_1",
      type: RecordSignUpScreeningSwitchedOffCommand.schema.type,
      data: { tenantId: "platform", screeningId: "screening_1", userId: "user_sam", occurredAt: 9 },
    });

    expect(accepted?.type).toBe(SIGN_UP_SCREENING_ACCEPTED_EVENT_TYPE);
    expect(accepted?.idempotencyKey).toBe("screening_1:accepted");
    expect(Object.keys(accepted?.data ?? {}).toSorted()).toEqual([
      "occurredAt",
      "operatorId",
      "screeningId",
      "userId",
    ]);
    expect(
      signUpScreeningAcceptedEventDataSchema.validate({ ...accepted?.data, email: "sam@acme.io" }),
    ).toBe(false);
    expect(switchedOff?.type).toBe(SIGN_UP_SCREENING_SWITCHED_OFF_EVENT_TYPE);
    expect(switchedOff?.idempotencyKey).toBe("screening_1:switched_off");
    expect(Object.keys(switchedOff?.data ?? {}).toSorted()).toEqual([
      "occurredAt",
      "screeningId",
      "userId",
    ]);
  });
});
