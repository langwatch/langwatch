/**
 * What a started or renewed session tells Customer.io, and how rarely: once a day per person.
 * @see specs/features/customer-io-nurturing-integration.feature
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  appActiveCacheSize,
  cacheSize,
  fire,
  resetCache,
} from "../nurturing-activity-tracking-service.rules.ts";

const ONE_HOUR_MS = 60 * 60 * 1000;
const ONE_DAY_MS = 24 * ONE_HOUR_MS;

beforeEach(() => resetCache());
afterEach(() => vi.useRealTimers());

describe("fire", () => {
  describe("given a person whose session has just been established", () => {
    describe("when the session callback fires", () => {
      /** @scenario "User login pushes last_active_at to Customer.io" */
      /** @scenario "Customer.io date attributes are sent as Unix seconds" */
      it("decides to identify them with the moment they were last active, in Unix seconds", () => {
        vi.useFakeTimers();
        vi.setSystemTime(1_792_664_000_123);

        const calls = fire({ userId: "user-1" });

        expect(calls[0]).toEqual({
          type: "identify",
          userId: "user-1",
          traits: { last_active_at: 1_792_664_000 },
        });
      });

      it("decides to track app_active for them next to the identify", () => {
        const calls = fire({ userId: "user-1" });

        expect(calls).toHaveLength(2);
        expect(calls[1]).toEqual({ type: "track", userId: "user-1", event: "app_active" });
      });
    });
  });

  describe("given a person refreshing their session repeatedly within the day", () => {
    describe("when the session callback fires each time", () => {
      /** @scenario "Activity tracking is debounced to avoid excessive API calls" */
      it("decides to identify them once, not once per refresh", () => {
        expect(fire({ userId: "user-1" }).map((call) => call.type)).toEqual(["identify", "track"]);
        expect(fire({ userId: "user-1" })).toHaveLength(0);
        expect(fire({ userId: "user-1" })).toHaveLength(0);
        expect(cacheSize()).toBe(1);
      });

      /** @scenario Activity tracking fires an app_active event with the same debounce */
      it("decides to track app_active once, not once per refresh", () => {
        const tracked = [fire({ userId: "user-1" }), fire({ userId: "user-1" })]
          .flat()
          .filter((call) => call.type === "track");

        expect(tracked).toEqual([{ type: "track", userId: "user-1", event: "app_active" }]);
        expect(appActiveCacheSize()).toBe(1);
      });
    });

    describe("when an hour has passed since the last activity", () => {
      /** @scenario "last_active_at is sent at most once a day per person" */
      it("decides nothing yet, so the person is identified at most once a day", () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date("2026-03-15T12:00:00.000Z"));
        fire({ userId: "user-1" });

        vi.advanceTimersByTime(ONE_HOUR_MS + 1);

        expect(fire({ userId: "user-1" })).toEqual([]);
      });
    });

    describe("when a day has passed since the last activity", () => {
      /** @scenario "last_active_at is sent at most once a day per person" */
      it("decides the identify and app_active again", () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date("2026-03-15T12:00:00.000Z"));
        fire({ userId: "user-1" });

        vi.advanceTimersByTime(ONE_DAY_MS + 1);

        expect(fire({ userId: "user-1" }).map((call) => call.type)).toEqual(["identify", "track"]);
      });
    });
  });

  describe("given people identified earlier", () => {
    describe("when another person's session fires", () => {
      beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date("2026-03-15T12:00:00.000Z"));
        fire({ userId: "user-1" });
        fire({ userId: "user-2" });
      });

      it("evicts the identify entries older than one day", () => {
        expect(cacheSize()).toBe(2);

        vi.advanceTimersByTime(ONE_DAY_MS + 1);
        fire({ userId: "user-3" });

        expect(cacheSize()).toBe(1);
      });

      it("keeps the entries younger than one day, so their window holds", () => {
        vi.advanceTimersByTime(ONE_HOUR_MS + 1);
        fire({ userId: "user-3" });

        expect(cacheSize()).toBe(3);
      });

      it("evicts the app_active entries older than one day as well", () => {
        expect(appActiveCacheSize()).toBe(2);

        vi.advanceTimersByTime(ONE_DAY_MS + 1);
        fire({ userId: "user-3" });

        expect(appActiveCacheSize()).toBe(1);
      });
    });
  });

  describe("given a person without an organization", () => {
    describe("when the session callback fires", () => {
      it("decides nothing, to avoid creating a ghost profile", () => {
        expect(fire({ userId: "user-1", hasOrganization: false })).toEqual([]);
        expect(cacheSize()).toBe(0);
        expect(appActiveCacheSize()).toBe(0);
      });
    });
  });
});
