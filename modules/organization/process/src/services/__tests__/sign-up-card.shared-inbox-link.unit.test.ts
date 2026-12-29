/**
 * @vitest-environment node
 *
 * A screening that lands before its account exists names no account; the door's link then binds
 * it, in either delivery order, so a shared card's buttons never act on another account (ADR-228).
 * @see specs/internal-notices/sign-up-cards.feature
 */
import { describe, expect, it } from "vitest";

import { MemorySignUpAttemptRepository } from "../../repositories/memory/memory.sign-up-attempt.repository.ts";
import type { SignUpCardRecord } from "../sign-up-card.service.ts";
import { START, cardWorld, shown } from "./support/sign-up-card-service-world.ts";

const FIRST = { userId: "user_riley_first", email: "riley@mailbox.example" };
const SECOND = { userId: "user_riley_second", email: "riley+qa@mailbox.example" };

/** A held screening of the second sign-up, made before its account existed. */
const heldBeforeAccount: SignUpCardRecord = {
  email: SECOND.email,
  details: { screeningId: "s2" },
  event: {
    eventKey: "screened:s2",
    kind: "screened",
    door: "email",
    decision: "unsure",
    decidedBy: "score",
    signalIds: ["random_address"],
    underReview: true,
  },
};

/** The door wrote the second account and linked it to its screening. */
const linkedToScreening: SignUpCardRecord = {
  email: SECOND.email,
  details: { userId: SECOND.userId, screeningId: "s2" },
  event: { eventKey: "linked:s2", kind: "linked" },
};

describe("SignUpCardService binding a late account to its screening", () => {
  const world = cardWorld();

  async function runLanes({ sent }: { sent: typeof world.sent }): Promise<void> {
    for (const { tenantId: _, ...event } of sent) await world.service.sync({ event });
  }

  async function firstAllowed(): Promise<void> {
    await world.happen({
      email: FIRST.email,
      details: { userId: FIRST.userId, screeningId: "s1" },
      event: {
        eventKey: "screened:s1",
        kind: "screened",
        door: "email",
        decision: "allow",
        decidedBy: "score",
        signalIds: [],
        underReview: false,
      },
    });
    world.now = START.add({ minutes: 1 });
  }

  const card = (): string => shown(world.channel.posted[0]!.message);

  function expectButtonsFor({ userId }: { userId: string }): void {
    expect(card()).toContain(`/ops/users?q=${userId}&review=accept`);
    expect(card()).toContain(`/ops/suspensions?suspend=${userId}`);
  }

  /** @scenario "Two accounts on one inbox share a card, and erasing one leaves only the other" */
  it("shows no review buttons for a hold whose account is not known yet, then the right ones", async () => {
    await firstAllowed();
    await world.happen(heldBeforeAccount);

    expect(card()).not.toContain("review=accept");
    expect(card()).not.toContain("suspend=");

    await world.service.recordAccount(SECOND);
    await runLanes({ sent: world.sent.slice(-1) });
    await world.happen(linkedToScreening);

    expectButtonsFor(SECOND);
    expect(card()).not.toContain(FIRST.userId);
  });

  /** @scenario "Two accounts on one inbox share a card, and erasing one leaves only the other" */
  it("binds the account when its link reaches the card before the screening", async () => {
    await firstAllowed();
    const before = world.sent.length;
    await world.service.record(heldBeforeAccount);
    await world.service.record(linkedToScreening);
    const [screened, linked] = world.sent.slice(before);

    await runLanes({ sent: [linked!, screened!] });

    expectButtonsFor(SECOND);
    expect(card()).not.toContain(FIRST.userId);
  });

  /** @scenario "Two accounts on one inbox share a card, and erasing one leaves only the other" */
  it("leaves the first account's move alone when the second's link lands", async () => {
    await firstAllowed();
    await world.happen(heldBeforeAccount);
    await world.happen(linkedToScreening);

    const [row] = [...world.cards.rows.values()];
    const owners = Object.fromEntries(
      (row!.state?.moves ?? []).map((move) => [move.word, move.userId]),
    );
    expect(owners).toEqual({ allowed: FIRST.userId, held: SECOND.userId });
  });

  /** @scenario "Two accounts on one inbox share a card, and erasing one leaves only the other" */
  it("keeps nothing of a linked account once it is erased", async () => {
    await firstAllowed();
    await world.service.recordAccount(SECOND);
    await runLanes({ sent: world.sent.slice(-1) });
    await world.happen(heldBeforeAccount);
    await world.happen(linkedToScreening);
    const before = world.sent.length;

    await world.service.eraseForPerson({ userId: SECOND.userId, email: SECOND.email });
    await runLanes({ sent: world.sent.slice(before) });

    const live = [...world.cards.rows.values()].filter((row) => !row.erased);
    expect(live).toHaveLength(1);
    expect(JSON.stringify(live[0])).not.toContain(SECOND.userId);
    expect(card()).not.toContain(SECOND.userId);
  });

  /** @scenario "Two accounts on one inbox share a card, and erasing one leaves only the other" */
  it("binds the door's link to the screening it names, through the intake", async () => {
    const attempts = MemorySignUpAttemptRepository.create();
    world.service.useScreening({ attempts, companySeriesWindowHours: 48, mode: "enforce" });
    await firstAllowed();
    await attempts.create({
      row: {
        screeningId: "s2",
        email: SECOND.email,
        name: null,
        door: "email",
        decision: "unsure",
        decidedBy: "score",
        signalIds: ["random_address"],
        underReview: true,
        userId: null,
        createdAt: START,
      },
    });
    const before = world.sent.length;
    await world.service.recordScreened({
      fact: {
        screeningId: "s2",
        door: "email",
        decision: "unsure",
        decidedBy: "score",
        signalIds: ["random_address"],
        underReview: true,
        occurredAt: START.add({ minutes: 1 }).epochMilliseconds,
      },
    });
    await world.service.recordLinked({ screeningId: "s2", userId: SECOND.userId });

    await runLanes({ sent: world.sent.slice(before) });

    expectButtonsFor(SECOND);
    expect(card()).not.toContain(FIRST.userId);
  });

  it("records the mode the screening ran in, and the current one for a fact queued without it", async () => {
    const attempts = MemorySignUpAttemptRepository.create();
    world.service.useScreening({ attempts, companySeriesWindowHours: 48, mode: "watch" });
    const fact = {
      door: "email" as const,
      decision: "refuse" as const,
      decidedBy: "score" as const,
      signalIds: ["random_address" as const],
      underReview: true,
      occurredAt: START.epochMilliseconds,
    };
    for (const screeningId of ["s4", "s5"]) {
      await attempts.create({
        row: {
          ...fact,
          screeningId,
          email: FIRST.email,
          name: null,
          userId: null,
          createdAt: START,
        },
      });
    }
    const before = world.sent.length;
    await world.service.recordScreened({ fact: { ...fact, screeningId: "s4", mode: "enforce" } });
    await world.service.recordScreened({ fact: { ...fact, screeningId: "s5" } });

    expect(world.sent.slice(before).map((one) => one.mode)).toEqual(["enforce", "watch"]);
  });

  /** @scenario "A card held because the AI check could not answer says so" */
  it("draws a held card with the missing answer, from the fact, beside the door kept first", async () => {
    const attempts = MemorySignUpAttemptRepository.create();
    world.service.useScreening({ attempts, companySeriesWindowHours: 48, mode: "enforce" });
    const held = {
      screeningId: "s6",
      door: "social" as const,
      decision: "unsure" as const,
      decidedBy: "score" as const,
      signalIds: [],
      underReview: true,
    };
    await attempts.create({
      row: { ...held, email: FIRST.email, name: null, userId: null, createdAt: START },
    });
    await world.service.keepScreeningDoor({
      email: FIRST.email,
      screeningId: "s6",
      door: "google",
    });

    await world.service.recordScreened({
      fact: {
        ...held,
        mode: "enforce",
        modelReason: "model_failed",
        occurredAt: START.epochMilliseconds,
      },
    });
    await world.service.recordLinked({ screeningId: "s6", userId: FIRST.userId });
    await runLanes({ sent: world.sent });

    expect(card()).toContain("⚠️ *Held* · riley@mailbox.example");
    expect(card()).toContain("Google · AI check could not answer, so the account is held");
    expectButtonsFor(FIRST);
    expect(world.sent.every((event) => !("modelReason" in event))).toBe(true);
  });

  it("keeps the screening's account when the door kept its provider under the same key first", async () => {
    await world.service.keepScreeningDoor({
      email: FIRST.email,
      screeningId: "s3",
      door: "google",
    });
    await world.happen({
      ...heldBeforeAccount,
      email: FIRST.email,
      details: { userId: FIRST.userId, screeningId: "s3" },
      event: { ...heldBeforeAccount.event, eventKey: "screened:s3" },
    });

    expectButtonsFor(FIRST);
    expect(card()).toContain("Google");
  });

  it("gives a one-account card its buttons once the door links its screening", async () => {
    await world.happen({ ...heldBeforeAccount, email: FIRST.email });
    await world.happen({
      ...linkedToScreening,
      email: FIRST.email,
      details: { userId: FIRST.userId, screeningId: "s2" },
    });

    expectButtonsFor(FIRST);
  });
});
