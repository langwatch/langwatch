/**
 * @vitest-environment node
 * One contract for the sign-up card store (ADR-228), run against the memory and Prisma versions:
 * details merged per event key, the saved state, the flood reads, erasure and the sweep.
 * @see specs/internal-notices/sign-up-cards.feature
 */
import { createLogger } from "@langwatch/observability";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaShutdownService,
  PrismaTenancyGuardService,
} from "@langwatch/prisma-client";
import { Temporal } from "@langwatch/time";
import { nanoid } from "nanoid";
import { afterAll, describe, expect, it } from "vitest";

import type { SignUpCardState } from "../../../rules/sign-up-card.rules.ts";
import { MemorySignUpCardRepository } from "../../memory/memory.sign-up-card.repository.ts";
import type { SignUpCardRepository } from "../../sign-up-card.repository.ts";
import { PrismaSignUpCardRepository } from "../prisma.sign-up-card.repository.ts";

const DB_URL = process.env.LANGWATCH_TEST_DATABASE_URL;
const START = Temporal.Instant.from("2031-02-01T12:00:00Z").add({
  seconds: Math.floor(Math.random() * 1e6),
});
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
      where: { email: { contains: `-${namespace}-` } },
    });
  } finally {
    await PrismaShutdownService.create().shutdown(connection);
  }
});

const stores: readonly (readonly [string, SignUpCardRepository])[] = [
  ["memory", MemorySignUpCardRepository.create()],
  ...(connection
    ? [["prisma", PrismaSignUpCardRepository.create(connection.client)] as const]
    : []),
];

const stateFor = ({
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
});

describe.each(stores)("SignUpCardRepository (%s)", (store, repository) => {
  const scope = `${store}-${namespace}-${nanoid(6).toLowerCase()}`;
  const keyOf = (name: string) => `${name}${scope}`.padEnd(64, "0").slice(0, 64);

  async function card({
    name,
    minutes = 0,
    state,
  }: {
    name: string;
    minutes?: number;
    state?: SignUpCardState;
  }) {
    const email = `${name}-${scope}@acme.example`;
    const cardKey = await repository.claimCard({
      inbox: email,
      email,
      newCardKey: keyOf(name),
      at: START.add({ minutes }),
    });
    await repository.keepDetails({ cardKey, eventKey: "refused:1", details: { email } });
    if (state) {
      await repository.save({
        cardKey,
        state: { ...state, email },
        postedLineKeys: ["refused:1"],
        pendingLineKey: null,
        slackChannel: "C0SIGNUPS",
        slackTs: "1796750100.000100",
      });
    }
    return { cardKey, email };
  }

  it("keeps one card per inbox and each event's details once, merging a second event's", async () => {
    const { cardKey, email } = await card({ name: "a" });
    await expect(
      repository.claimCard({
        inbox: email,
        email: "a+2@acme.example",
        newCardKey: keyOf("a2"),
        at: START.add({ minutes: 9 }),
      }),
    ).resolves.toBe(cardKey);
    await repository.keepDetails({
      cardKey,
      eventKey: "refused:1",
      details: { email: "other@acme.example" },
    });
    await repository.keepDetails({
      cardKey,
      eventKey: "company:acme",
      details: { email, companyName: "ACME" },
    });

    const [found] = await repository.findCard({ cardKey });
    expect(found?.email).toBe(email);
    expect(found?.details).toEqual({
      "refused:1": { email },
      "company:acme": { email, companyName: "ACME" },
    });
    expect(found?.createdAt.epochMilliseconds).toBe(START.epochMilliseconds);
    expect(await repository.findCard({ cardKey: keyOf("missing") })).toEqual([]);
  });

  it("stores the folded state, the posted lines and the Slack message, and reads them back", async () => {
    const state = stateFor({
      email: "",
      verdict: "allowed",
      announcement: "card",
      userId: "user_b",
    });
    const { cardKey, email } = await card({ name: "b", state });

    const [found] = await repository.findCard({ cardKey });
    expect(found).toMatchObject({
      state: { ...state, email },
      postedLineKeys: ["refused:1"],
      pendingLineKey: null,
      slackChannel: "C0SIGNUPS",
      slackTs: "1796750100.000100",
    });
  });

  /** @scenario "Past 10 refusals in 15 minutes the rest wait for one digest" */
  it("counts shown refusals from an instant and lists the held ones oldest first", async () => {
    const since = START.add({ minutes: 100 });
    const refused = (announcement: SignUpCardState["announcement"]) =>
      stateFor({ email: "", verdict: "refused", announcement });
    await card({ name: "c", minutes: 99, state: refused("card") });
    await card({ name: "d", minutes: 101, state: refused("card") });
    const held = await card({ name: "e", minutes: 102, state: refused("held") });
    await card({
      name: "f",
      minutes: 103,
      state: stateFor({ email: "", verdict: "allowed", announcement: "card" }),
    });
    await card({ name: "g", minutes: 104 });

    const counted = await repository.countRefusalsShownSince({ since });
    expect(counted).toBeGreaterThanOrEqual(2);
    const mine = (await repository.findHeld({ limit: 1_000 })).filter((row) =>
      row.email.includes(scope),
    );
    expect(mine.map((row) => row.cardKey)).toEqual([held.cardKey]);
  });

  /** @scenario "Erasing a person deletes their card, and cards are swept with the attempts" */
  it("deletes an erased person's cards by account or address, and sweeps cards created before an instant", async () => {
    const linked = await card({
      name: "h",
      minutes: 500,
      state: stateFor({
        email: "",
        verdict: "allowed",
        announcement: "card",
        userId: `user_${scope}`,
      }),
    });
    const byAddress = await card({ name: "i", minutes: 500 });

    await expect(
      repository.deleteForPerson({ userId: `user_${scope}`, inbox: null }),
    ).resolves.toBe(1);
    await expect(
      repository.deleteForPerson({ userId: null, inbox: byAddress.email }),
    ).resolves.toBe(1);
    await expect(repository.deleteForPerson({ userId: null, inbox: null })).resolves.toBe(0);
    expect(await repository.findCard({ cardKey: linked.cardKey })).toEqual([]);

    const old = await card({ name: "j", minutes: -10 });
    await expect(
      repository.deleteCreatedBefore({ before: START.subtract({ minutes: 5 }) }),
    ).resolves.toBeGreaterThanOrEqual(1);
    expect(await repository.findCard({ cardKey: old.cardKey })).toEqual([]);
  });
});
