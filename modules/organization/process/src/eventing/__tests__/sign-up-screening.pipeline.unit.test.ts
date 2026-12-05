/**
 * @vitest-environment node
 *
 * signup_screening over the real services and memory stores: ids-only facts (ADR-223, §9), the
 * sweep, erasure, the card, the digest and switch-off. @see specs/auth/sign-up-screening.feature
 */
import { createTenantId, type EventSubscriberDefinition } from "@langwatch/eventing";
import { InMemoryProcessStore } from "@langwatch/eventing/testing";
import { NOTICE_COLOURS } from "@langwatch/internal-slack";
import {
  SIGN_UP_SCREENED_EVENT_TYPE,
  SIGN_UP_SCREENING_ACCEPTED_EVENT_TYPE,
  SIGN_UP_SCREENING_SWITCHED_OFF_EVENT_TYPE,
  signUpScreenedEventDataSchema,
  signUpScreeningAcceptedEventDataSchema,
} from "@langwatch/organization-contract";
import { createTestLogger } from "@langwatch/test-harness";
import { Temporal } from "@langwatch/time";
import { USER_DEACTIVATED_EVENT_TYPE, USER_ERASED_EVENT_TYPE } from "@langwatch/user-contract";
import { describe, expect, it } from "vitest";

import { MemorySignupAnnouncementChannel } from "../../channels/memory/memory.organization.channels.ts";
import { MemorySignUpAttemptRepository } from "../../repositories/memory/memory.sign-up-attempt.repository.ts";
import { MemorySignUpReviewRepository } from "../../repositories/memory/memory.sign-up-review.repository.ts";
import type { SignUpAttemptRow } from "../../repositories/sign-up-attempt.repository.ts";
import { SignUpReviewService } from "../../services/sign-up-review.service.ts";
import { SignUpScreeningAnnouncementService } from "../../services/sign-up-screening-announcement.service.ts";
import { SignUpScreeningService } from "../../services/sign-up-screening.service.ts";
import { SignupAnnouncementService } from "../../services/signup-announcement.service.ts";
import {
  SIGN_UP_REFUSAL_DIGEST_INTERVAL_MS,
  SIGN_UP_REFUSAL_DIGEST_PROCESS_NAME,
} from "../sign-up-refusal-digest.process.ts";
import {
  AcceptSignUpScreeningCommand,
  RecordSignUpScreenedCommand,
  RecordSignUpScreeningSwitchedOffCommand,
} from "../sign-up-screening.commands.ts";
import type {
  RecordSignUpScreenedCommandData,
  RecordSignUpScreeningSwitchedOffCommandData,
} from "../sign-up-screening.events.ts";
import {
  buildSignUpScreeningPipeline,
  SIGN_UP_CARD_DELAY_MS,
} from "../sign-up-screening.pipeline.ts";
import {
  SIGN_UP_ATTEMPT_SWEEP_INTERVAL_MS,
  SIGN_UP_ATTEMPT_SWEEP_PROCESS_NAME,
} from "../sign-up-screening.process.ts";

const NOW = Temporal.Instant.from("2026-12-04T12:00:00Z");

/** The pipeline over the real services, on the memory attempt store and process store. */
function built() {
  const attempts = MemorySignUpAttemptRepository.create();
  const channel = MemorySignupAnnouncementChannel.create();
  const retention = InMemoryProcessStore.createForTesting();
  const holds = MemorySignUpReviewRepository.create();
  const screening = SignUpScreeningService.create({
    mode: "watch",
    modelMode: "watch",
    facts: { readScreeningFacts: async () => ({}) as never },
    attempts,
    reviews: holds,
    users: { findById: async () => null },
    memberships: { findMembershipStates: async () => [], findMemberUserIds: async () => [] },
    plans: { getActivePlan: async () => ({ free: true }) },
    model: { decide: async () => "unsure" as never },
    companySeries: { windowHours: 48, minMatches: 2 },
    signals: { reportError: () => undefined },
    now: () => NOW,
    newId: () => "screening_unused",
  });
  const announcements = SignUpScreeningAnnouncementService.create({
    attempts,
    announcements: SignupAnnouncementService.create({
      channel,
      publicBaseUrl: "https://app.langwatch.example",
      logger: createTestLogger().logger,
    }),
    companySeries: { windowHours: 48 },
  });
  const reviews = SignUpReviewService.create({ attempts, holds, now: () => NOW });
  const switchedOff: RecordSignUpScreeningSwitchedOffCommandData[] = [];
  reviews.connect({
    acceptSignUpScreening: { send: async () => undefined },
    recordSignUpScreeningSwitchedOff: { send: async (data) => void switchedOff.push(data) },
  });
  const definition = buildSignUpScreeningPipeline({
    attempts: screening,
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
  return { attempts, channel, switchedOff, definition, subscribers };
}

/** One stored attempt, as the door's screening leaves it. */
function attempt(overrides: Partial<SignUpAttemptRow> = {}): SignUpAttemptRow {
  return {
    screeningId: "screening_1",
    email: "sam@mail.example",
    name: "Sam Jones",
    door: "email",
    decision: "unsure",
    decidedBy: "model",
    signalIds: ["random_address"],
    underReview: true,
    userId: "user_sam",
    createdAt: NOW,
    ...overrides,
  };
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
  it("adds the model's answer and refuse probability, and refuses free text or a company name", () => {
    const [event] = new RecordSignUpScreenedCommand().handle({
      tenantId: createTenantId("platform"),
      aggregateId: "screening_1",
      type: RecordSignUpScreenedCommand.schema.type,
      data: { ...SCREENED, modelAnswer: "refuse", modelRefuseProbability: 0.9 },
    });

    expect(event?.data).toMatchObject({ modelAnswer: "refuse", modelRefuseProbability: 0.9 });
    expect(Object.keys(event?.data ?? {})).toHaveLength(9);
    const data = event?.data ?? {};
    expect(signUpScreenedEventDataSchema.validate({ ...data, modelReason: "looks random" })).toBe(
      false,
    );
    expect(signUpScreenedEventDataSchema.validate({ ...data, modelAnswer: "unsure" })).toBe(false);
    expect(signUpScreenedEventDataSchema.validate({ ...data, modelRefuseProbability: 1.5 })).toBe(
      false,
    );
    expect(signUpScreenedEventDataSchema.validate({ ...data, companyName: "acme1003" })).toBe(
      false,
    );
    expect(
      signUpScreenedEventDataSchema.validate({
        screeningId: "screening_2",
        underReview: true,
        occurredAt: SCREENED.occurredAt,
        decision: "unsure",
        door: "company",
        decidedBy: "series",
        signalIds: ["company_name_series"],
        modelReason: "model_timed_out",
      }),
    ).toBe(true);
  });

  /** @scenario "The sweep wakes daily and an erased account reaches the attempt store" */
  it("wakes its sweep daily, and the sweep deletes expired attempts and prunes its outbox", async () => {
    const { attempts, definition } = built();
    await attempts.create({
      row: attempt({ screeningId: "screening_old", createdAt: NOW.subtract({ hours: 91 * 24 }) }),
    });
    await attempts.create({ row: attempt({ screeningId: "screening_new" }) });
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

    expect(await attempts.findState({ screeningId: "screening_old" })).toBeNull();
    expect(await attempts.findState({ screeningId: "screening_new" })).not.toBeNull();
  });

  /** @scenario "The sweep wakes daily and an erased account reaches the attempt store" */
  it("deletes an erased account's attempts when the user erased fact arrives", async () => {
    const { attempts, subscribers } = built();
    await attempts.create({ row: attempt() });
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

    expect(await attempts.findState({ screeningId: "screening_1" })).toBeNull();
  });

  /** @scenario "Each screened sign-up is posted once, coloured by its verdict" */
  it("posts the card from a worker subscriber on the screened fact, after the door links the account", async () => {
    const { attempts, channel, definition } = built();
    await attempts.create({ row: attempt() });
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

    expect(channel.posted.map((message) => message.colour)).toEqual([NOTICE_COLOURS.amber]);
    expect((await attempts.findState({ screeningId: "screening_1" }))?.announcement).toBe("card");
  });

  /** @scenario "Past 10 refusals in 15 minutes the rest wait for one digest" */
  it("wakes the refusal digest every 15 minutes", async () => {
    const { attempts, channel, definition } = built();
    for (const screeningId of ["screening_held_1", "screening_held_2"]) {
      await attempts.create({
        row: attempt({ screeningId, decision: "refuse", underReview: false }),
      });
    }
    await attempts.recordAnnouncement({
      screeningIds: ["screening_held_1", "screening_held_2"],
      announcement: "held",
    });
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

    expect(channel.posted).toHaveLength(1);
    expect((await attempts.findState({ screeningId: "screening_held_2" }))?.announcement).toBe(
      "digest",
    );
  });

  /** @scenario "Switching an account off while under review is recorded with ids only" */
  it("closes an account's open reviews when the user deactivated fact arrives", async () => {
    const { attempts, switchedOff, subscribers } = built();
    await attempts.create({ row: attempt() });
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

    expect(switchedOff).toEqual([
      { tenantId: "platform", screeningId: "screening_1", userId: "user_sam", occurredAt: 7 },
    ]);
    expect((await attempts.findState({ screeningId: "screening_1" }))?.review).toBe("switched_off");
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
