/**
 * @vitest-environment node
 *
 * signup_screening over the real services and memory stores: ids-only facts (ADR-223, §9), the
 * sweep, erasure, the card, the digest and switch-off. @see specs/auth/sign-up-screening.feature
 */
import { createTenantId } from "@langwatch/eventing";
import { NOTICE_COLOURS } from "@langwatch/internal-slack";
import {
  SIGN_UP_SCREENED_EVENT_TYPE,
  SIGN_UP_SCREENING_ACCEPTED_EVENT_TYPE,
  SIGN_UP_SCREENING_REFUSED_EVENT_TYPE,
  SIGN_UP_SCREENING_SWITCHED_OFF_EVENT_TYPE,
  signUpScreenedEventDataSchema,
  signUpScreeningAcceptedEventDataSchema,
} from "@langwatch/organization-contract";
import { USER_DEACTIVATED_EVENT_TYPE, USER_ERASED_EVENT_TYPE } from "@langwatch/user-contract";
import { describe, expect, it } from "vitest";

import {
  SIGN_UP_REFUSAL_DIGEST_INTERVAL_MS,
  SIGN_UP_REFUSAL_DIGEST_PROCESS_NAME,
} from "../sign-up-refusal-digest.process.ts";
import {
  AcceptSignUpScreeningCommand,
  RecordSignUpScreenedCommand,
  RecordSignUpScreeningSwitchedOffCommand,
} from "../sign-up-screening.commands.ts";
import { SIGN_UP_CARD_DELAY_MS } from "../sign-up-screening.pipeline.ts";
import {
  SIGN_UP_ATTEMPT_SWEEP_INTERVAL_MS,
  SIGN_UP_ATTEMPT_SWEEP_PROCESS_NAME,
} from "../sign-up-screening.process.ts";
import { attempt, built, NOW, SCREENED } from "./support/sign-up-screening-pipeline-world.ts";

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
  it("adds the model's answer, refuse probability and prompt version, and refuses free text", () => {
    const prompt = { promptHandle: "screening/account-question", promptVersion: 2 };
    const [event] = new RecordSignUpScreenedCommand().handle({
      tenantId: createTenantId("platform"),
      aggregateId: "screening_1",
      type: RecordSignUpScreenedCommand.schema.type,
      data: { ...SCREENED, modelAnswer: "unsure", modelRefuseProbability: 0.6, ...prompt },
    });

    expect(event?.data).toMatchObject({ modelAnswer: "unsure", modelRefuseProbability: 0.6 });
    expect(event?.data).toMatchObject(prompt);
    expect(Object.keys(event?.data ?? {})).toHaveLength(11);
    const data = event?.data ?? {};
    expect(signUpScreenedEventDataSchema.validate({ ...data, modelReason: "looks random" })).toBe(
      false,
    );
    expect(signUpScreenedEventDataSchema.validate({ ...data, modelAnswer: "maybe" })).toBe(false);
    expect(
      signUpScreenedEventDataSchema.validate({
        ...data,
        promptHandle: "Decide whether this is real",
      }),
    ).toBe(false);
    expect(signUpScreenedEventDataSchema.validate({ ...data, promptVersion: 2.5 })).toBe(false);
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

  /** @scenario "In enforce mode a company the screening refuses switches its founder's account off" */
  it("records a refused company's founder in a second fact of the same write, ids only", () => {
    const events = new RecordSignUpScreenedCommand().handle({
      tenantId: createTenantId("platform"),
      aggregateId: "screening_1",
      type: RecordSignUpScreenedCommand.schema.type,
      data: { ...SCREENED, door: "company", decision: "refuse", switchOffUserId: "user_sam" },
    });

    expect(events.map((event) => event.type)).toEqual([
      SIGN_UP_SCREENED_EVENT_TYPE,
      SIGN_UP_SCREENING_REFUSED_EVENT_TYPE,
    ]);
    expect(events[0]?.data).not.toHaveProperty("switchOffUserId");
    expect(events[1]?.idempotencyKey).toBe("screening_1:refused");
    expect(events[1]?.data).toEqual({
      screeningId: SCREENED.screeningId,
      userId: "user_sam",
      occurredAt: SCREENED.occurredAt,
    });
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

  /** @scenario "The screening's outcome is recorded on its gateway trace in the screening prompt project" */
  it("records the outcome on the gateway trace from a worker subscriber on the screened fact", async () => {
    const { traceChannel, definition } = built();
    const subscriber = definition.eventSubscribers.get("signUpScreenedTrace");

    expect(subscriber?.eventTypes).toEqual([SIGN_UP_SCREENED_EVENT_TYPE]);
    const [event] = new RecordSignUpScreenedCommand().handle({
      tenantId: createTenantId("platform"),
      aggregateId: "screening_1",
      type: RecordSignUpScreenedCommand.schema.type,
      data: { ...SCREENED, modelAnswer: "unsure", modelRefuseProbability: 0.55, promptVersion: 3 },
    });
    await subscriber?.handle(event as never, { tenantId: "platform", aggregateId: "screening_1" });

    expect(traceChannel.recorded.map((recorded) => recorded.tenantId)).toEqual([
      "project_screening",
    ]);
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
