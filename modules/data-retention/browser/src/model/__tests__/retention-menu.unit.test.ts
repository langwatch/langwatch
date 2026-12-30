import { describe, expect, it } from "vitest";

import {
  buildRetentionMenuItems,
  CUSTOM_PRESET_VALUE,
  INDEFINITE_PRESET_VALUE,
  LEGACY_PRESET_VALUE,
  retentionLengthBillsStorage,
} from "../retention-constants.ts";

const labels = (items: { label: string }[]) => items.map((i) => i.label);
const values = (items: { value: string }[]) => items.map((i) => i.value);

const PRESET_LABELS = ["7 days", "14 days", "30 days", "60 days", "90 days", "180 days", "1 year"];

/** The one-year ceiling of a paid cloud plan below Enterprise. */
const ONE_YEAR_PLAN = 371;

describe("buildRetentionMenuItems", () => {
  describe("given a paid org", () => {
    const items = buildRetentionMenuItems({
      isPlatformAdmin: false,
      legacyDays: null,
      maxRetentionDays: ONE_YEAR_PLAN,
    });

    /**
     * @scenario "A paid organization sees the full menu and a custom value"
     * @scenario "Growth administrators can pick the same options later in settings"
     */
    it("offers one and two weeks and the Growth presets up to one year, then custom", () => {
      expect(labels(items)).toEqual([...PRESET_LABELS, "Custom…"]);
    });

    /** @scenario "A paid organization can save a retention as short as one week" */
    it("offers 7 days as a one-week preset", () => {
      expect(items[0]).toEqual({ value: "7", label: "7 days" });
    });

    /**
     * @scenario "A paid organization sees the full menu and a custom value"
     * @scenario "Keep-forever stays a platform-admin capability on every plan"
     * @scenario The "no retention" option is hidden from non-platform-admins
     */
    it("does not offer keep-forever to a non-admin", () => {
      expect(values(items)).not.toContain(INDEFINITE_PRESET_VALUE);
    });
  });

  describe("given a plan that may keep data longer than one year", () => {
    /** @scenario "An Enterprise or self-hosted organization can also keep data for 5 years" */
    it("adds five years after one year", () => {
      const items = buildRetentionMenuItems({ isPlatformAdmin: false, legacyDays: null });
      expect(labels(items)).toEqual([...PRESET_LABELS, "5 years", "Custom…"]);
    });
  });

  describe("given a platform admin", () => {
    it("adds keep-forever before the custom option", () => {
      const items = buildRetentionMenuItems({ isPlatformAdmin: true, legacyDays: null });
      expect(values(items)).toContain(INDEFINITE_PRESET_VALUE);
      // Custom stays last so keep-forever doesn't hide beneath it.
      expect(values(items).at(-1)).toBe(CUSTOM_PRESET_VALUE);
    });
  });

  describe("given a grandfathered value the reader cannot pick being edited", () => {
    /** @scenario "A grandfathered value is shown but never silently changed" */
    it("prepends a read-only keep-forever 'current (legacy)' entry", () => {
      const items = buildRetentionMenuItems({ isPlatformAdmin: false, legacyDays: 0 });
      expect(items[0]).toEqual({
        value: LEGACY_PRESET_VALUE,
        label: "Current: keep forever (legacy)",
      });
      // The real plan options still follow.
      expect(labels(items).slice(1)).toEqual([...PRESET_LABELS, "5 years", "Custom…"]);
    });
  });
});

describe("given a plan that bills storage and a reader without subscription:manage", () => {
  const items = buildRetentionMenuItems({
    isPlatformAdmin: true,
    legacyDays: null,
    billedLocked: true,
    maxRetentionDays: ONE_YEAR_PLAN,
  });

  it("disables every length above 90 days and keeping forever, naming why", () => {
    expect(items.filter((item) => item.disabled).map((item) => item.label)).toEqual([
      "180 days (needs billing access)",
      "1 year (needs billing access)",
      "No retention (keep forever) (needs billing access)",
    ]);
  });

  it("keeps Custom enabled, since a custom length inside the included 91 days needs no billing access", () => {
    const custom = items.find((item) => item.value === CUSTOM_PRESET_VALUE);
    expect(custom).toBeDefined();
    expect(custom?.disabled).not.toBe(true);
  });
});

describe("retentionLengthBillsStorage", () => {
  it("bills above 90 days and forever only on a plan that bills storage", () => {
    const bills = (storageBilled: boolean, retentionDays: number) =>
      retentionLengthBillsStorage({ storageBilled, retentionDays });

    expect([bills(true, 91), bills(true, 182), bills(true, 0), bills(false, 371)]).toEqual([
      false,
      true,
      true,
      false,
    ]);
  });
});
