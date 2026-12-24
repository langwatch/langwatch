/**
 * @vitest-environment node
 *
 * The side-effect-free read of who waits on review, and what Accept says of it (ADR-223).
 * @see specs/auth/sign-up-screening.feature
 */
import { beforeEach, describe, expect, it } from "vitest";

import { holdWorld, type HoldWorld } from "./support/sign-up-review-hold-world.ts";

const HELD = "xkqzvbtw@gmail.com";

describe("SignUpReviewHoldService.findHeld()", () => {
  let w: HoldWorld;
  beforeEach(() => {
    w = holdWorld();
  });

  describe("given enforce", () => {
    /** @scenario "The accounts waiting on review can be read without screening anyone" */
    it("names the held account and not the allowed or accepted one", async () => {
      await w.signUp({ email: HELD, userId: "user_held" });
      await w.signUp({ email: "sam.jones@acme.io", userId: "user_allowed" });
      const userIds = ["user_held", "user_allowed"];

      await expect(w.hold().findHeld({ userIds })).resolves.toEqual(["user_held"]);
      await w.accept({ userId: "user_held" });
      await expect(w.hold().findHeld({ userIds })).resolves.toEqual([]);
    });

    /** @scenario "The accounts waiting on review can be read without screening anyone" */
    it("names an account whose door has not linked its screening yet", async () => {
      await w.screening().screen({ email: HELD, door: "email" });
      w.accounts.set("user_new", { id: "user_new", email: HELD, name: null });

      await expect(w.hold().findHeld({ userIds: ["user_new"] })).resolves.toEqual(["user_new"]);
      expect(w.reviews.rows.size).toBe(0);
    });

    /** @scenario "The accounts waiting on review can be read without screening anyone" */
    it("names nobody with no verdict, and screens nobody", async () => {
      w.accounts.set("user_old", { id: "user_old", email: HELD, name: null });

      await expect(w.hold().findHeld({ userIds: ["user_old"] })).resolves.toEqual([]);
      expect(w.screened).toEqual([]);
    });

    /** @scenario "The accounts waiting on review can be read without screening anyone" */
    it("names nobody when the read fails", async () => {
      const hold = w.hold({ store: w.failingReviews() });

      await expect(hold.findHeld({ userIds: ["user_held"] })).resolves.toEqual([]);
      expect(w.reported).toHaveLength(1);
    });
  });

  describe("given watch or off", () => {
    /** @scenario "The accounts waiting on review can be read without screening anyone" */
    it.each(["watch", "off"] as const)("names nobody in %s", async (mode) => {
      await w.signUp({ email: HELD, userId: "user_held" });

      await expect(w.hold({ mode }).findHeld({ userIds: ["user_held"] })).resolves.toEqual([]);
    });
  });

  describe("when staff accept", () => {
    /** @scenario "The accepted fact says whether the account was waiting" */
    it("says a held account was held", async () => {
      await w.signUp({ email: HELD, userId: "user_held" });

      await w.accept({ userId: "user_held" });

      expect(w.accepted).toEqual([expect.objectContaining({ wasHeld: true })]);
    });

    /** @scenario "The accepted fact says whether the account was waiting" */
    it("says an account watch recorded was not held", async () => {
      await w.signUp({ email: HELD, userId: "user_watched", mode: "watch" });

      await w.accept({ userId: "user_watched" });

      expect(w.accepted).toEqual([expect.objectContaining({ wasHeld: false })]);
    });
  });
});
