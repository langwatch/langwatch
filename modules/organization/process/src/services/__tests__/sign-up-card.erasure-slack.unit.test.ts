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
    const calls = world.channel.calls;
    await world.happen(allowed);
    // Not one Slack call: a post taken back afterwards would also leave nothing posted.
    expect(world.channel.calls).toBe(calls);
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
    await expect(world.happen(allowed)).rejects.toMatchObject({
      code: "sign_up_card_messages_not_removed",
    });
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
    await expect(world.happen(companyCreated)).rejects.toMatchObject({
      code: "sign_up_card_messages_not_removed",
    });
    await world.replayLast();
    expect(world.channel.posted).toEqual([]);
  });

  /** @scenario "Erasing a person tombstones their card, and cards are swept with the attempts" */
  it("takes back an edit whose save threw while the card was erased", async () => {
    await world.happen(allowed);
    world.channel.afterNextUpdate = async () => {
      await world.service.eraseForPerson({ userId: null, email: JORDAN });
      world.cards.failNextSave = true;
    };
    await world.happen(companyCreated).catch(() => undefined);
    await world.replayLast().catch(() => undefined);
    expect(world.channel.posted).toEqual([]);
  });

  /** @scenario "Erasing a person tombstones their card, and cards are swept with the attempts" */
  it("deletes the message a crashed post left when the card was erased before the retry", async () => {
    world.channel.afterNextPost = async () => {
      world.cards.failNextSave = true;
    };
    await expect(world.happen(allowed)).rejects.toMatchObject({ code: "test_save_failed" });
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
    await expect(world.happen(allowed)).rejects.toMatchObject({ code: "test_save_failed" });
    await world.service.eraseForPerson({ userId: null, email: JORDAN });
    await world.replayLast();
    expect(world.channel.posted).toEqual([]);
  });

  /** The erased card's row, with Slack messages a lane left on it to remove. */
  const leftBehind = async (refs: { channel: string; ts: string }[]) => {
    await world.service.eraseForPerson({ userId: null, email: JORDAN });
    const [row] = [...world.cards.rows.values()].filter((one) => one.erased && one.email === "");
    await world.cards.keepLeftovers({ cardKey: row!.cardKey, refs });
    return row!.cardKey;
  };
  const erasedPostOf = (cardKey: string) => world.cards.rows.get(cardKey)?.erasedPost;

  /** @scenario "Erasing a person tombstones their card, and cards are swept with the attempts" */
  it("keeps a message another run left while this run removed the earlier ones", async () => {
    await world.happen(allowed);
    const [posted] = world.channel.posted;
    const later = { channel: "C_SIGNUPS", ts: "9.000" };
    const cardKey = await leftBehind([{ channel: "C_SIGNUPS", ts: posted!.ts }]);
    world.channel.afterNextRemove = () => world.cards.keepLeftovers({ cardKey, refs: [later] });
    await world.replayLast();
    expect(world.channel.posted).toEqual([]);
    expect(erasedPostOf(cardKey)).toEqual({ search: null, leftovers: [later] });
  });

  /** @scenario "Erasing a person tombstones their card, and cards are swept with the attempts" */
  it("keeps a message whose removal failed, and forgets the ones removed", async () => {
    await world.happen(allowed);
    const [posted] = world.channel.posted;
    const stuck = { channel: "C_SIGNUPS", ts: "8.000" };
    const cardKey = await leftBehind([stuck, { channel: "C_SIGNUPS", ts: posted!.ts }]);
    world.channel.failNextRemove = true;
    await expect(world.replayLast()).rejects.toMatchObject({
      code: "sign_up_card_messages_not_removed",
    });
    expect(world.channel.posted).toEqual([]);
    expect(erasedPostOf(cardKey)).toEqual({ search: null, leftovers: [stuck] });
    await world.replayLast();
    expect(erasedPostOf(cardKey)).toBeNull();
  });

  /** @scenario "Erasing a person tombstones their card, and cards are swept with the attempts" */
  it("removes a known leftover even when the search for a crashed post fails, keeping the search", async () => {
    world.channel.afterNextPost = async () => {
      world.cards.failNextSave = true;
    };
    await expect(world.happen(allowed)).rejects.toMatchObject({ code: "test_save_failed" });
    await world.service.eraseForPerson({ userId: null, email: JORDAN });
    const [row] = [...world.cards.rows.values()].filter((one) => one.erased && one.erasedPost);
    const left = { channel: "C_SIGNUPS", ts: "7.000" };
    await world.cards.keepLeftovers({ cardKey: row!.cardKey, refs: [left] });
    const { search } = row!.erasedPost!;
    world.channel.failNextFind = true;
    await expect(world.replayLast()).rejects.toMatchObject({ code: "test_slack_history_down" });
    expect(erasedPostOf(row!.cardKey)).toEqual({ search, leftovers: [] });
    await world.replayLast();
    expect(erasedPostOf(row!.cardKey)).toBeNull();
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
