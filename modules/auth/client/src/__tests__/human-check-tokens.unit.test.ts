/**
 * One Turnstile token per press, from whichever widget a page mounted (ADR-211 v5).
 * @see modules/auth/specs/turnstile-provider-sign-in.feature
 * @see modules/auth/specs/turnstile-invites.feature
 */
import { describe, expect, it, vi } from "vitest";

import { HUMAN_CHECK_FRESH_FOR_MS, HumanCheckTokens } from "../human-check.ts";

describe("HumanCheckTokens", () => {
  describe("when no widget is on the page", () => {
    it("answers no token at once, so the request goes as it would without the check", async () => {
      await expect(new HumanCheckTokens().take()).resolves.toBeUndefined();
    });
  });

  describe("when the widget already issued a token", () => {
    it("hands it out once and starts a fresh round", async () => {
      const tokens = new HumanCheckTokens();
      tokens.mount();
      tokens.issued("token-1");

      await expect(tokens.take()).resolves.toBe("token-1");
      expect(tokens.round()).toBe(1);

      tokens.issued("token-2");
      await expect(tokens.take()).resolves.toBe("token-2");
      expect(tokens.round()).toBe(2);
    });
  });

  describe("when a press comes before the widget answered", () => {
    it("waits for the next token", async () => {
      const tokens = new HumanCheckTokens();
      tokens.mount();

      const taken = tokens.take();
      tokens.issued("token-late");

      await expect(taken).resolves.toBe("token-late");
    });

    /** @scenario "Two presses waiting on the same check each send a token of their own" */
    it("gives each waiting press its own token, never one token to both", async () => {
      const tokens = new HumanCheckTokens();
      tokens.mount();

      const first = tokens.take();
      const second = tokens.take();
      tokens.issued("token-one");
      await expect(first).resolves.toBe("token-one");
      tokens.issued("token-two");

      await expect(second).resolves.toBe("token-two");
    });

    it("goes on without a token when the check fails, or never answers", async () => {
      vi.useFakeTimers();
      try {
        const tokens = new HumanCheckTokens();
        tokens.mount();

        const failed = tokens.take();
        tokens.lapsed();
        await expect(failed).resolves.toBeUndefined();

        const silent = tokens.take({ waitMs: 1_000 });
        await vi.advanceTimersByTimeAsync(1_000);
        await expect(silent).resolves.toBeUndefined();
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe("when the last widget leaves the page", () => {
    it("forgets its token, so a later press asks nothing", async () => {
      const tokens = new HumanCheckTokens();
      const unmount = tokens.mount();
      tokens.issued("token-1");
      unmount();

      await expect(tokens.take()).resolves.toBeUndefined();
    });
  });

  describe("when a press must not go on without the check, as before buying seats", () => {
    it("refuses as the server would where the page's check issued no token", async () => {
      const tokens = new HumanCheckTokens();
      tokens.mount();

      const missed = tokens.require();
      tokens.lapsed();

      await expect(missed).rejects.toMatchObject({ code: "auth_human_check_failed" });
    });

    it("hands out the token, or nothing at all where the page has no check", async () => {
      const tokens = new HumanCheckTokens();
      await expect(tokens.require()).resolves.toBeUndefined();

      tokens.mount();
      tokens.issued("token-1");
      await expect(tokens.require()).resolves.toBe("token-1");
    });
  });

  describe("when a token is reserved before an overlay hides the widget", () => {
    it("hands the reserved token to the next require while it is fresh", async () => {
      const tokens = new HumanCheckTokens();
      tokens.mount();
      tokens.issued("token-early");

      await tokens.reserve();
      tokens.issued("token-later");

      await expect(tokens.require()).resolves.toBe("token-early");
    });

    /** @scenario "A held token gone stale refuses at once rather than waiting behind a dialog" */
    it("judges a token's age by the clock, with no timer that could run late", async () => {
      let now = 1_000;
      const clock = vi.spyOn(performance, "now").mockImplementation(() => now);
      try {
        const tokens = new HumanCheckTokens();
        tokens.mount();
        tokens.issued("token-early");
        await tokens.reserve();

        // Only the clock moves: no timer callback runs, as when a background tab is throttled.
        now += HUMAN_CHECK_FRESH_FOR_MS + 1;

        await expect(tokens.require()).rejects.toMatchObject({ code: "auth_human_check_failed" });
      } finally {
        clock.mockRestore();
      }
    });

    /** @scenario "A held token gone stale refuses at once rather than waiting behind a dialog" */
    it("refuses a held token once the wall clock passes its freshness while the device slept", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      const steady = vi.spyOn(performance, "now").mockReturnValue(1_000);
      try {
        const tokens = new HumanCheckTokens();
        tokens.mount();
        tokens.issued("token-before-sleep");
        await tokens.reserve();

        // The steady clock stood still through the sleep; only the wall clock moved on.
        vi.setSystemTime(Date.now() + HUMAN_CHECK_FRESH_FOR_MS + 1);

        await expect(tokens.require()).rejects.toMatchObject({ code: "auth_human_check_failed" });
      } finally {
        steady.mockRestore();
        vi.useRealTimers();
      }
    });

    it("refuses a held token when the wall clock went back, as its age is then unknown", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      try {
        const tokens = new HumanCheckTokens();
        tokens.mount();
        tokens.issued("token-early");
        await tokens.reserve();

        vi.setSystemTime(Date.now() - 60_000);

        await expect(tokens.require()).rejects.toMatchObject({ code: "auth_human_check_failed" });
      } finally {
        vi.useRealTimers();
      }
    });

    it("counts freshness from when Cloudflare issued the token, not from the reservation", async () => {
      vi.useFakeTimers();
      try {
        const tokens = new HumanCheckTokens();
        tokens.mount();
        tokens.issued("token-early");
        vi.advanceTimersByTime(HUMAN_CHECK_FRESH_FOR_MS - 1_000);
        await tokens.reserve();

        vi.advanceTimersByTime(1_001);

        await expect(tokens.require()).rejects.toMatchObject({ code: "auth_human_check_failed" });
      } finally {
        vi.useRealTimers();
      }
    });

    /** @scenario "A held token gone stale refuses at once rather than waiting behind a dialog" */
    it("refuses at once once the reservation went stale, so nothing waits under a dialog", async () => {
      vi.useFakeTimers();
      try {
        const tokens = new HumanCheckTokens();
        tokens.mount();
        tokens.issued("token-early");
        await tokens.reserve();
        vi.advanceTimersByTime(HUMAN_CHECK_FRESH_FOR_MS + 1);

        // No token is issued meanwhile: a refusal that waited would hang here.
        await expect(tokens.require()).rejects.toMatchObject({ code: "auth_human_check_failed" });
      } finally {
        vi.useRealTimers();
      }
    });

    it("does not reserve a held token already too old, and waits for a fresh one", async () => {
      vi.useFakeTimers();
      try {
        const tokens = new HumanCheckTokens();
        tokens.mount();
        tokens.issued("token-old");
        vi.advanceTimersByTime(HUMAN_CHECK_FRESH_FOR_MS + 1);

        const reserving = tokens.reserve();
        tokens.issued("token-fresh");
        await reserving;

        await expect(tokens.require()).resolves.toBe("token-fresh");
      } finally {
        vi.useRealTimers();
      }
    });

    it("refuses to reserve where the page's check issued no token", async () => {
      const tokens = new HumanCheckTokens();
      tokens.mount();

      const reserving = tokens.reserve();
      tokens.lapsed();

      await expect(reserving).rejects.toMatchObject({ code: "auth_human_check_failed" });
    });
  });
});
