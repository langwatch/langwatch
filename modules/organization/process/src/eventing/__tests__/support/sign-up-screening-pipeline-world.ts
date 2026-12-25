/**
 * signup_screening over the real services and memory stores, fresh per test, with one stored
 * attempt and one screened fact as the door leaves them (ADR-223).
 */
import { type EventSubscriberDefinition } from "@langwatch/eventing";
import { InMemoryProcessStore } from "@langwatch/eventing/testing";
import { createTestLogger } from "@langwatch/test-harness";
import { Temporal } from "@langwatch/time";

import { MemoryBlockedSignUpChannel } from "../../../channels/memory/memory.blocked-sign-up.channel.ts";
import { MemorySignUpCardChannel } from "../../../channels/memory/memory.sign-up-card.channel.ts";
import { MemorySignUpScreeningTraceChannel } from "../../../channels/memory/memory.sign-up-screening-trace.channel.ts";
import { MemorySignUpAttemptRepository } from "../../../repositories/memory/memory.sign-up-attempt.repository.ts";
import { MemorySignUpCardRepository } from "../../../repositories/memory/memory.sign-up-card.repository.ts";
import { MemorySignUpReviewRepository } from "../../../repositories/memory/memory.sign-up-review.repository.ts";
import type { SignUpAttemptRow } from "../../../repositories/sign-up-attempt.repository.ts";
import { SignUpAwaitingReviewService } from "../../../services/sign-up-awaiting-review.service.ts";
import { SignUpCardService } from "../../../services/sign-up-card.service.ts";
import { SignUpReviewService } from "../../../services/sign-up-review.service.ts";
import { SignUpScreeningTraceService } from "../../../services/sign-up-screening-trace.service.ts";
import { SignUpScreeningService } from "../../../services/sign-up-screening.service.ts";
import type {
  RecordSignUpScreenedCommandData,
  RecordSignUpScreeningSwitchedOffCommandData,
} from "../../sign-up-screening.events.ts";
import { buildSignUpScreeningPipeline } from "../../sign-up-screening.pipeline.ts";

export const NOW = Temporal.Instant.from("2026-12-04T12:00:00Z");

/** The pipeline over the real services, on the memory attempt store and process store. */
export function built() {
  const attempts = MemorySignUpAttemptRepository.create();
  const channel = MemorySignUpCardChannel.create();
  const cardRows = MemorySignUpCardRepository.create();
  const retention = InMemoryProcessStore.createForTesting();
  const holds = MemorySignUpReviewRepository.create();
  const awaiting = SignUpAwaitingReviewService.create({
    attempts,
    users: { getProfiles: async () => [] },
    now: () => NOW,
  });
  const reviews = SignUpReviewService.create({ attempts, holds, awaiting, now: () => NOW });
  const screening = SignUpScreeningService.create({
    mode: "watch",
    modelMode: "watch",
    facts: { readScreeningFacts: async () => ({}) as never },
    attempts,
    reviews: holds,
    addressHolds: reviews,
    users: { findById: async () => null, listLinkedAccounts: async () => [] },
    memberships: { findMembershipStates: async () => [], findMemberUserIds: async () => [] },
    plans: { getActivePlan: async () => ({ free: true }) },
    model: { decide: async () => "unsure" as never },
    companySeries: { windowHours: 48, minMatches: 2 },
    signals: { reportError: () => undefined },
    now: () => NOW,
    newId: () => "screening_unused",
  });
  const cards = SignUpCardService.create({
    cards: cardRows,
    channel,
    blockedSignUps: MemoryBlockedSignUpChannel.create(),
    appUrl: "https://app.langwatch.example",
    now: () => NOW,
    logger: createTestLogger().logger,
  });
  cards.useScreening({ attempts, companySeriesWindowHours: 48, mode: "watch" });
  /** The card lane runs at once here, as the worker would run signup_card's subscriber. */
  cards.connect({
    send: async (data) => {
      await cards.sync({ event: data });
    },
  });
  const switchedOff: RecordSignUpScreeningSwitchedOffCommandData[] = [];
  reviews.connect({
    acceptSignUpScreening: { send: async () => undefined },
    recordSignUpScreeningSwitchedOff: { send: async (data) => void switchedOff.push(data) },
  });
  const traceChannel = MemorySignUpScreeningTraceChannel.create();
  const traces = SignUpScreeningTraceService.create({
    channel: traceChannel,
    projectId: "project_screening",
  });
  const definition = buildSignUpScreeningPipeline({
    attempts: screening,
    cards,
    reviews,
    traces,
    retention,
  });
  const subscribers = new Map<string, EventSubscriberDefinition>();
  const registry = {
    registerEventSubscriber: (subscriber: EventSubscriberDefinition) =>
      void subscribers.set(subscriber.name, subscriber),
  };
  for (const projection of definition.globalProjections ?? [])
    projection.register(registry as never);
  return { attempts, cardRows, channel, traceChannel, switchedOff, definition, subscribers };
}

/** One stored attempt, as the door's screening leaves it. */
export function attempt(overrides: Partial<SignUpAttemptRow> = {}): SignUpAttemptRow {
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

export const SCREENED: RecordSignUpScreenedCommandData = {
  tenantId: "platform",
  screeningId: "screening_1",
  door: "social",
  decision: "unsure",
  decidedBy: "model",
  signalIds: ["random_address"],
  underReview: true,
  occurredAt: Date.UTC(2026, 11, 4, 12),
};
