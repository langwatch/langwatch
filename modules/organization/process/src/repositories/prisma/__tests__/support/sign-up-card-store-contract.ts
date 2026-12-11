import { createLogger } from "@langwatch/observability";
/**
 * The sign-up card store contract's shared setup (ADR-228): one memory and one Prisma store over
 * the test database, a namespace each suite cleans after itself, and the helpers its cases use.
 */
import type { SignUpCardEventRecordedData } from "@langwatch/organization-contract";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaShutdownService,
  PrismaTenancyGuardService,
} from "@langwatch/prisma-client";
import { Temporal } from "@langwatch/time";
import { nanoid } from "nanoid";
import { afterAll } from "vitest";

import type { SignUpCardState } from "../../../../rules/sign-up-card-state.rules.ts";
import { MemorySignUpCardRepository } from "../../../memory/memory.sign-up-card.repository.ts";
import type { SignUpCardRepository } from "../../../sign-up-card.repository.ts";
import { PrismaSignUpCardRepository } from "../../prisma.sign-up-card.repository.ts";

// Long past, so the sweeps reach only these suites' own rows in a shared database.
export const START = Temporal.Instant.from("2001-02-01T12:00:00Z").add({
  seconds: Math.floor(Math.random() * 1e6),
});

/** The memory and Prisma stores for one suite; its rows are deleted after it. */
export function contractStores(): readonly (readonly [string, SignUpCardRepository, string])[] {
  const DB_URL = process.env.LANGWATCH_TEST_DATABASE_URL;
  const namespace = nanoid(8)
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "x");
  const connection = DB_URL
    ? PrismaConnectionService.create({
        guard: PrismaTenancyGuardService.create(),
        logger: createLogger("langwatch:organization:test:sign-up-card-repository"),
      }).connect(PrismaConfigService.create().resolve({ databaseUrl: DB_URL, log: ["error"] }))
    : null;
  afterAll(async () => {
    if (!connection) return;
    try {
      await connection.client.signUpCard.deleteMany({
        where: {
          OR: [
            { email: { contains: `-${namespace}-` } },
            { inbox: { contains: `-${namespace}-` } },
            { cardKey: { contains: namespace } },
          ],
        },
      });
    } finally {
      await PrismaShutdownService.create().shutdown(connection);
    }
  });
  return [
    ["memory", MemorySignUpCardRepository.create(), namespace],
    ...(connection
      ? [["prisma", PrismaSignUpCardRepository.create(connection.client), namespace] as const]
      : []),
  ];
}

/** A scrubbed card's cleanup event; its own card key is opaque to the store: any hex key. */
export const scrubbedEventOf = (): SignUpCardEventRecordedData => ({
  cardKey: "d".repeat(64),
  eventKey: "scrubbed:test",
  kind: "scrubbed",
  occurredAt: START.epochMilliseconds,
});

export const stateFor = ({
  email,
  verdict,
  announcement,
  userId = null,
}: {
  email: string;
  verdict: "refused" | "allowed";
  announcement: SignUpCardState["announcement"];
  userId?: string | null;
}): SignUpCardState => ({
  email,
  verdict: { word: verdict, at: START.epochMilliseconds, rank: 1 },
  decidedBy: { kind: "rule", words: "Trash email" },
  doors: [{ door: "email", at: START.epochMilliseconds }],
  company: null,
  userId,
  lines: [{ key: "refused:1", at: START.epochMilliseconds, words: "Refused · Email" }],
  appliedKeys: ["refused:1"],
  announcement,
  postedVerdict: null,
  decidedAt: null,
});

/** A suite's own inboxes and card keys, and a card made in one step. */
export function cardsIn({
  store,
  repository,
  namespace,
}: {
  store: string;
  repository: SignUpCardRepository;
  namespace: string;
}) {
  const scope = `${store}-${namespace}-${nanoid(6).toLowerCase()}`;
  const keyOf = (name: string) => `${name}${scope}`.padEnd(64, "0").slice(0, 64);

  async function card({
    name,
    minutes = 0,
    state,
    userId = null,
  }: {
    name: string;
    minutes?: number;
    state?: SignUpCardState;
    userId?: string | null;
  }) {
    const email = `${name}-${scope}@acme.example`;
    const [cardKey] = await repository.claimCard({
      inbox: email,
      userId,
      email,
      newCardKey: keyOf(name),
      at: START.add({ minutes }),
    });
    if (!cardKey) throw new Error("a fresh inbox should get a card");
    await repository.keepDetails({ cardKey, eventKey: "refused:1", details: { email } });
    if (state) {
      await repository.save({
        cardKey,
        // Shown at the minute the card began, so the flood count reads this suite's own clock.
        state: { ...state, email, announcedAt: START.add({ minutes }).epochMilliseconds },
        postedLineKeys: ["refused:1"],
        pendingLineKey: null,
        slackChannel: "C0SIGNUPS",
        slackTs: "1796750100.000100",
        scrubs: 0,
      });
    }
    return { cardKey, email };
  }

  return { scope, keyOf, card };
}

export type ContractCards = ReturnType<typeof cardsIn>;
