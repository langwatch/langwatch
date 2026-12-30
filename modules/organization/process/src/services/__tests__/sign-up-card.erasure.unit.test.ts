/**
 * @vitest-environment node
 *
 * The card lane's erasure (ADR-228): an erased person's card is a tombstone that never comes
 * back, and cards are swept with the attempts.
 * @see specs/internal-notices/sign-up-cards.feature
 */
import { describe, expect, it } from "vitest";

import { MemorySignUpAttemptRepository } from "../../repositories/memory/memory.sign-up-attempt.repository.ts";
import {
  JORDAN,
  START,
  aliasTry,
  allowed,
  cardWorld,
  companyHeld,
  shown,
} from "./support/sign-up-card-service-world.ts";

describe("SignUpCardService erasure", () => {
  const world = cardWorld();

  /** @scenario "Erasing a person tombstones their card, and cards are swept with the attempts" */
  it("deletes an erased person's card and sweeps cards older than 90 days", async () => {
    await world.happen(allowed);
    await world.service.eraseForPerson({ userId: "user_jordan", email: null });
    expect(world.tombstonesOnly()).toBe(true);
    const sentBefore = world.sent.length;
    await world.service.recordRefusal({
      email: "holder+2@mailbox.example",
      door: "email",
      verdict: {
        allowed: false,
        reason: "inbox_taken",
        holderEmail: "holder@mailbox.example",
        holderUserId: "user_holder",
      },
    });
    const sent = world.sent.slice(sentBefore);
    expect(sent).toHaveLength(1);
    for (const { tenantId: _, ...event } of sent) await world.service.sync({ event });
    // The holder's card took the alias try and the account, before it is erased.
    const [holder] = [...world.cards.rows.values()].filter((row) => !row.erased);
    expect(holder).toMatchObject({ email: "holder@mailbox.example", userIds: ["user_holder"] });
    expect(Object.values(holder!.details)).toContainEqual(
      expect.objectContaining({ aliasEmail: "holder+2@mailbox.example", userId: "user_holder" }),
    );
    await world.service.eraseForPerson({ userId: "user_holder", email: null });
    expect(world.tombstonesOnly()).toBe(true);
    const attempts = MemorySignUpAttemptRepository.create();
    world.service.useScreening({ attempts, companySeriesWindowHours: 48, mode: "watch" });
    // A fresh address: JORDAN's inbox is tombstoned above, so a card for it would never exist.
    const late = "late.screening@acme.example";
    await world.happen({
      ...allowed,
      email: late,
      details: {},
      event: { ...allowed.event, eventKey: "screened:s9" },
    });
    await attempts.create({
      row: {
        screeningId: "s9",
        email: late,
        name: null,
        door: "email",
        decision: "allow",
        decidedBy: "score",
        signalIds: [],
        underReview: false,
        userId: "user_late",
        createdAt: START,
      },
    });
    // Live and linked to no account: only the attempt's address can find it.
    expect([...world.cards.rows.values()].filter((row) => !row.erased)).toMatchObject([
      { email: late, userIds: [] },
    ]);
    await world.service.eraseForPerson({ userId: "user_late", email: null });
    expect(world.tombstonesOnly()).toBe(true);
    await world.happen({
      ...allowed,
      email: "old@acme.example",
      details: { userId: "user_old" },
      event: { ...allowed.event, eventKey: "screened:o1" },
    });
    world.now = START.add({ hours: 24 * 91 });
    await world.service.sweep();
    expect(world.cards.rows.size).toBe(0);
  });

  /** @scenario "Erasing a person tombstones their card, and cards are swept with the attempts" */
  it("never brings an erased person's card back from a late event or a late lane run", async () => {
    await world.happen(allowed);
    await world.service.record(companyHeld);
    const late = world.sent.at(-1)!;
    await world.service.eraseForPerson({ userId: "user_jordan", email: null });
    const { tenantId: _, ...event } = late;
    const calls = world.channel.calls;
    await world.service.sync({ event });
    const before = world.sent.length;
    await world.happen(aliasTry);
    await world.happen({
      ...allowed,
      email: "jordan.new@acme.example",
      event: { ...allowed.event, eventKey: "screened:s2" },
    });
    expect(world.sent).toHaveLength(before);
    expect(world.channel.calls).toBe(calls);
    expect(world.tombstonesOnly()).toBe(true);
  });

  /** @scenario "Erasing a person tombstones their card, and cards are swept with the attempts" */
  it("links a new account to the refusal card its address already has, so erasing it finds the card", async () => {
    await world.happen({
      email: "sam@acme.example",
      event: {
        eventKey: "refused:email:invite_only:1",
        kind: "refused",
        door: "email",
        refusal: "invite_only",
      },
    });
    const before = world.sent.length;
    await world.service.recordAccount({ userId: "user_sam", email: "sam+work@acme.example" });
    for (const { tenantId: _, ...event } of world.sent.slice(before))
      await world.service.sync({ event });
    await world.service.eraseForPerson({ userId: "user_sam", email: null });
    expect(world.tombstonesOnly()).toBe(true);
  });

  /** @scenario "Erasing a person tombstones their card, and cards are swept with the attempts" */
  it("finds a refusal card that arrives after the account was linked, shown on no card", async () => {
    await world.service.recordAccount({ userId: "user_late", email: "late@acme.example" });
    expect(world.channel.posted).toEqual([]);
    world.blocked.kept.set("block_late", {
      email: "late@acme.example",
      reason: "challenge_failed",
      door: "email",
      country: null,
      occurredAt: START.epochMilliseconds,
    });
    const before = world.sent.length;
    await world.service.recordBlocked({
      blockId: "block_late",
      occurredAt: START.epochMilliseconds,
    });
    for (const { tenantId: _, ...event } of world.sent.slice(before))
      await world.service.sync({ event });
    // The refusal reached the account's card before the erasure, so the erasure removes it.
    const [card] = world.channel.posted;
    expect(world.channel.posted).toHaveLength(1);
    expect(shown(card!.message)).toContain("late@acme.example");
    expect(card!.lines.map((line) => line.text)).toEqual(["Refused · Email"]);
    const [row] = [...world.cards.rows.values()].filter((one) => !one.erased);
    expect(row?.userIds).toEqual(["user_late"]);

    await world.service.eraseForPerson({ userId: "user_late", email: null });
    expect(world.tombstonesOnly()).toBe(true);
  });

  /** @scenario "Every event for one person edits one message and adds one thread line" */
  it("shows the account button once the door links the account to a watch refusal", async () => {
    const attempts = MemorySignUpAttemptRepository.create();
    world.service.useScreening({ attempts, companySeriesWindowHours: 48, mode: "watch" });
    await attempts.create({
      row: {
        screeningId: "s5",
        email: JORDAN,
        name: null,
        door: "email",
        decision: "refuse",
        decidedBy: "score",
        signalIds: [],
        underReview: false,
        userId: null,
        createdAt: START,
      },
    });
    await world.happen({
      email: JORDAN,
      event: {
        eventKey: "screened:s5",
        kind: "screened",
        door: "email",
        decision: "refuse",
        decidedBy: "score",
        signalIds: [],
        underReview: false,
        mode: "watch",
      },
    });
    expect(shown(world.channel.posted[0]!.message)).toContain("Would be refused");
    expect(shown(world.channel.posted[0]!.message)).not.toContain("/ops/users");
    const before = world.sent.length;
    await world.service.recordLinked({ screeningId: "s5", userId: "user_jordan" });
    for (const { tenantId: _, ...event } of world.sent.slice(before))
      await world.service.sync({ event });
    expect(shown(world.channel.posted[0]!.message)).toContain("/ops/users?q=user_jordan");
    expect(JSON.stringify(world.sent)).not.toContain("user_jordan");
  });

  /** @scenario "Erasing a person tombstones their card, and cards are swept with the attempts" */
  it("finds a card linked to a new account even before its lane ran", async () => {
    await world.happen({
      email: "sam@acme.example",
      event: {
        eventKey: "refused:email:invite_only:2",
        kind: "refused",
        door: "email",
        refusal: "invite_only",
      },
    });
    await world.service.recordAccount({ userId: "user_sam", email: "sam@acme.example" });
    await world.service.eraseForPerson({ userId: "user_sam", email: null });
    expect(world.tombstonesOnly()).toBe(true);
  });

  /** @scenario "Erasing a person tombstones their card, and cards are swept with the attempts" */
  it("keeps the account link when a refusal is drawn before the link event", async () => {
    await world.happen({
      email: "sam@acme.example",
      event: {
        eventKey: "refused:email:invite_only:3",
        kind: "refused",
        door: "email",
        refusal: "invite_only",
      },
    });
    await world.service.recordAccount({ userId: "user_sam", email: "sam@acme.example" });
    await world.happen({
      email: "sam@acme.example",
      event: {
        eventKey: "refused:email:invite_only:4",
        kind: "refused",
        door: "email",
        refusal: "invite_only",
      },
    });
    await world.service.eraseForPerson({ userId: "user_sam", email: null });
    expect(world.tombstonesOnly()).toBe(true);
  });

  /** @scenario "Erasing a person tombstones their card, and cards are swept with the attempts" */
  it("keeps no details a late request writes onto a card erased since it was claimed", async () => {
    await world.happen(allowed);
    const [row] = [...world.cards.rows.values()];
    await world.service.eraseForPerson({ userId: "user_jordan", email: null });
    await world.cards.keepDetails({
      cardKey: row!.cardKey,
      eventKey: "late",
      details: { email: JORDAN },
    });
    expect(world.tombstonesOnly()).toBe(true);
  });
  /** @scenario "Erasing a person tombstones their card, and cards are swept with the attempts" */
  it("sends nothing when the card is erased between its claim and its details", async () => {
    await world.happen({ ...allowed, email: "sam@acme.example", details: { userId: "user_sam" } });
    const claim = world.cards.claimCard.bind(world.cards);
    world.cards.claimCard = async (input) => {
      world.cards.claimCard = claim;
      const keys = await claim(input);
      await world.service.eraseForPerson({ userId: "user_sam", email: "sam@acme.example" });
      return keys;
    };
    const before = world.sent.length;

    await world.service.record({
      email: "sam@acme.example",
      event: { eventKey: "refused:email:invite_only:9", kind: "refused", door: "email" },
    });

    expect(world.sent.slice(before)).toEqual([]);
    expect(world.tombstonesOnly()).toBe(true);
  });
  it("adds each door a taken alias tries within ten minutes to the holder's card", async () => {
    const taken = (door: "google" | "github") =>
      world.service.recordRefusal({
        email: "holder+2@mailbox.example",
        door,
        verdict: {
          allowed: false,
          reason: "inbox_taken",
          holderEmail: "holder@mailbox.example",
          holderUserId: "user_holder",
        },
      });
    const before = world.sent.length;
    await taken("google");
    await taken("github");
    await taken("github");
    for (const { tenantId: _, ...event } of world.sent.slice(before))
      await world.service.sync({ event });
    const [card] = [...world.cards.rows.values()].filter((row) => !row.erased);
    // Both at the same instant: the doors' order is the fold's tie-break, not delivery order.
    expect(card?.state?.doors.map((one) => one.door).toSorted()).toEqual(["github", "google"]);
    expect(card?.state?.lines).toHaveLength(2);
  });
});
