/**
 * signup_screening over the real services and memory stores, fresh per test, with one stored
 * attempt and one screened fact as the door leaves them (ADR-223).
 */
import { type EventSubscriberDefinition } from "@langwatch/eventing";
import { InMemoryProcessStore } from "@langwatch/eventing/testing";
import { createTestLogger } from "@langwatch/test-harness";
import { Temporal } from "@langwatch/time";

import { MemorySignupAnnouncementChannel } from "../../../channels/memory/memory.organization.channels.ts";
import { MemorySignUpScreeningTraceChannel } from "../../../channels/memory/memory.sign-up-screening-trace.channel.ts";
import { MemorySignUpAttemptRepository } from "../../../repositories/memory/memory.sign-up-attempt.repository.ts";
import { MemorySignUpReviewRepository } from "../../../repositories/memory/memory.sign-up-review.repository.ts";
import type { SignUpAttemptRow } from "../../../repositories/sign-up-attempt.repository.ts";
import { SignUpReviewService } from "../../../services/sign-up-review.service.ts";
import { SignUpScreeningAnnouncementService } from "../../../services/sign-up-screening-announcement.service.ts";
import { SignUpScreeningTraceService } from "../../../services/sign-up-screening-trace.service.ts";
import { SignUpScreeningService } from "../../../services/sign-up-screening.service.ts";
import { SignupAnnouncementService } from "../../../services/signup-announcement.service.ts";
import type {
  RecordSignUpScreenedCommandData,
  RecordSignUpScreeningSwitchedOffCommandData,
} from "../../sign-up-screening.events.ts";
import { buildSignUpScreeningPipeline } from "../../sign-up-screening.pipeline.ts";

export const NOW = Temporal.Instant.from("2026-12-04T12:00:00Z");

/** The pipeline over the real services, on the memory attempt store and process store. */
export function built() {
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
    mode: "watch",
  });
  const reviews = SignUpReviewService.create({ attempts, holds, now: () => NOW });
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
    announcements,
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
  return { attempts, channel, traceChannel, switchedOff, definition, subscribers };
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
