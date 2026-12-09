/**
 * One card-lane test's stores, channels and clock, fresh per test, with the helpers that drive the
 * lane as the worker would (ADR-228).
 */
import { createTestLogger } from "@langwatch/test-harness";
import { Temporal, type Instant } from "@langwatch/time";
import { beforeEach } from "vitest";

import { MemoryBlockedSignUpChannel } from "../../../channels/memory/memory.blocked-sign-up.channel.ts";
import { MemorySignUpCardChannel } from "../../../channels/memory/memory.sign-up-card.channel.ts";
import type { RecordSignUpCardEventCommandData } from "../../../eventing/sign-up-card.events.ts";
import { MemorySignUpCardRepository } from "../../../repositories/memory/memory.sign-up-card.repository.ts";
import { SignUpCardService, type SignUpCardRecord } from "../../sign-up-card.service.ts";

export const START = Temporal.Instant.from("2026-12-08T17:15:00Z");
export const JORDAN = "jordan.mvx@acme.example";

/** The text a posted coloured card shows: its two lines and its buttons. */
export function shown(message: { blocks: unknown[] }): string {
  return JSON.stringify(message.blocks);
}

export const allowed: SignUpCardRecord = {
  email: JORDAN,
  details: { userId: "user_jordan" },
  event: {
    eventKey: "screened:s1",
    kind: "screened",
    door: "email",
    decision: "allow",
    decidedBy: "score",
    signalIds: [],
    underReview: false,
  },
};
export const companyCreated: SignUpCardRecord = {
  email: JORDAN,
  details: { companyName: "acme52116", userId: "user_jordan" },
  event: {
    eventKey: "company:lw",
    kind: "company",
    decision: "allow",
    decidedBy: "score",
    underReview: false,
  },
};
export const aliasTry: SignUpCardRecord = {
  email: "jordan.mvx+lw1@acme.example",
  details: { aliasEmail: "jordan.mvx+lw1@acme.example" },
  event: { eventKey: "alias:j1", kind: "alias", door: "email" },
};
export const companyHeld: SignUpCardRecord = {
  email: JORDAN,
  details: { companyName: "acme52116", userId: "user_jordan" },
  event: {
    eventKey: "company:lw:held",
    kind: "company",
    decision: "unsure",
    decidedBy: "series",
    underReview: true,
    companySeriesCount: 37,
  },
};

/** The stores, channels, clock and service one test works with; reset before each test. */
export type CardWorld = {
  cards: MemorySignUpCardRepository;
  channel: MemorySignUpCardChannel;
  blocked: MemoryBlockedSignUpChannel;
  sent: RecordSignUpCardEventCommandData[];
  now: Instant;
  service: SignUpCardService;
  build: (slack: MemorySignUpCardChannel | undefined) => SignUpCardService;
  /** Records then runs the lane for every command sent, as the worker would. */
  happen: (record: SignUpCardRecord) => Promise<void>;
  /** The digest, then each card's own lane marking it, as the worker would run them. */
  digestAndRunLanes: () => Promise<void>;
  replayLast: () => Promise<void>;
  /** Nothing of the person is left: each row is a tombstone with no address and no details. */
  tombstonesOnly: () => boolean;
};

/** Registers a `beforeEach` that resets the world, and returns it. */
export function cardWorld(): CardWorld {
  const world: CardWorld = {
    build: (slack) => {
      const built = SignUpCardService.create({
        cards: world.cards,
        channel: slack,
        blockedSignUps: world.blocked,
        appUrl: "https://app.langwatch.ai",
        now: () => world.now,
        logger: createTestLogger().logger,
      });
      built.connect({
        send: async (data) => {
          world.sent.push(data);
        },
      });
      return built;
    },
    happen: async (record) => {
      const before = world.sent.length;
      await world.service.record(record);
      for (const data of world.sent.slice(before)) {
        const { tenantId: _, ...event } = data;
        await world.service.sync({ event });
      }
    },
    digestAndRunLanes: async () => {
      const before = world.sent.length;
      await world.service.digest();
      for (const { tenantId: _, ...event } of world.sent.slice(before)) {
        await world.service.sync({ event });
      }
    },
    replayLast: async () => {
      const { tenantId: _, ...event } = world.sent.at(-1)!;
      await world.service.sync({ event });
    },
    tombstonesOnly: () =>
      [...world.cards.rows.values()].every(
        (row) => row.erased && row.email === "" && Object.keys(row.details).length === 0,
      ),
  } as CardWorld;

  beforeEach(() => {
    world.cards = MemorySignUpCardRepository.create();
    world.channel = MemorySignUpCardChannel.create({ now: () => world.now });
    world.blocked = MemoryBlockedSignUpChannel.create();
    world.sent = [];
    world.now = START;
    world.service = world.build(world.channel);
  });

  return world;
}
