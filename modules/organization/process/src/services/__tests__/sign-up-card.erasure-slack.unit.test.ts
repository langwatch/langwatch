/**
 * @vitest-environment node
 *
 * The card's Slack writes around erasure (ADR-228): nothing goes out for an erased card, what a
 * run posted meanwhile is taken back, and the Slack key is never the card key.
 * @see specs/internal-notices/sign-up-cards.feature
 */
import { describe, expect, it } from "vitest";

import {
  JORDAN,
  allowed,
  cardWorld,
  companyCreated,
} from "./support/sign-up-card-service-world.ts";

describe("SignUpCardService erasure and Slack", () => {
  const world = cardWorld();

  /** @scenario "Erasing a person tombstones their card, and cards are swept with the attempts" */
  it("posts nothing for a card erased after its lane read it", async () => {
    world.cards.afterNextRead = () => world.service.eraseForPerson({ userId: null, email: JORDAN });
    await world.happen(allowed);
    expect(world.channel.posted).toEqual([]);
  });

  /** @scenario "Erasing a person tombstones their card, and cards are swept with the attempts" */
  it("takes back the card it posted when the card was erased during the post", async () => {
    world.channel.afterNextPost = () =>
      world.service.eraseForPerson({ userId: null, email: JORDAN });
    await world.happen(allowed);
    expect(world.channel.posted).toEqual([]);
  });

  /** @scenario "Erasing a person tombstones their card, and cards are swept with the attempts" */
  it("fails the run when taking back an erased card's post fails, so its retry removes it", async () => {
    world.channel.afterNextPost = async () => {
      world.channel.failNextRemove = true;
      await world.service.eraseForPerson({ userId: null, email: JORDAN });
    };
    await expect(world.happen(allowed)).rejects.toThrow("not removed");
    await world.replayLast();
    expect(world.channel.posted).toEqual([]);
  });

  /** @scenario "Erasing a person tombstones their card, and cards are swept with the attempts" */
  it("keeps what a failed take-back left of an edited card, so its retry removes it", async () => {
    await world.happen(allowed);
    world.channel.afterNextUpdate = async () => {
      world.channel.failNextRemove = true;
      await world.service.eraseForPerson({ userId: null, email: JORDAN });
    };
    await expect(world.happen(companyCreated)).rejects.toThrow("not removed");
    await world.replayLast();
    expect(world.channel.posted).toEqual([]);
  });

  /** @scenario "Erasing a person tombstones their card, and cards are swept with the attempts" */
  it("deletes the message a crashed post left when the card was erased before the retry", async () => {
    world.channel.afterNextPost = async () => {
      world.cards.failNextSave = true;
    };
    await expect(world.happen(allowed)).rejects.toThrow("save failed");
    // The retry's lane reads the card live, then the person is erased.
    world.cards.afterNextRead = () => world.service.eraseForPerson({ userId: null, email: JORDAN });
    await world.replayLast();
    expect(world.channel.posted).toEqual([]);
  });

  /** @scenario "Erasing a person tombstones their card, and cards are swept with the attempts" */
  it("deletes a crashed post when the card was erased before its retry ran", async () => {
    world.channel.afterNextPost = async () => {
      world.cards.failNextSave = true;
    };
    await expect(world.happen(allowed)).rejects.toThrow("save failed");
    await world.service.eraseForPerson({ userId: null, email: JORDAN });
    await world.replayLast();
    expect(world.channel.posted).toEqual([]);
  });

  /** @scenario "Erasing a person tombstones their card, and cards are swept with the attempts" */
  it("keys the Slack message with its own random key, never the card key in the event log", async () => {
    await world.happen(allowed);
    const [card] = world.channel.posted;
    expect(card!.messageKey).toMatch(/^[0-9a-f]{64}$/);
    const log = JSON.stringify(world.sent);
    expect(log).not.toContain(card!.messageKey!);
    for (const line of card!.lines) expect(log).not.toContain(line.key);
    expect(card!.messageKey).not.toBe(world.sent[0]!.cardKey);
  });
});
