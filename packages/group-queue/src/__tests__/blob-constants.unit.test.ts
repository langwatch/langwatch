/** How long a released payload stays in Redis; specs/payload-store-content-addressed.feature. */

import { describe, expect, it } from "vitest";

import {
  BLOB_BACKSTOP_TTL_SECONDS,
  BLOB_RECLAIM_SAFETY_MARGIN_SECONDS,
  BLOB_RECLAIM_TTL_THRESHOLD_SECONDS,
  BLOB_RELEASE_GRACE_TTL_SECONDS,
  BLOB_UNLEASED_REPAIR_TTL_SECONDS,
} from "../blobConstants.ts";

/** The reclaim line of every release before #10044: 3600 s grace minus the 600 s margin. */
const PREVIOUS_RELEASE_RECLAIM_TTL_THRESHOLD_SECONDS = 3000;

describe("released blob lifetime", () => {
  /** @scenario "A released blob is kept only a few minutes past the reclaim safety margin" */
  it("keeps a released blob 15 minutes and reclaims it only after the safety margin", () => {
    expect(BLOB_RELEASE_GRACE_TTL_SECONDS).toBe(15 * 60);
    expect(BLOB_RECLAIM_TTL_THRESHOLD_SECONDS).toBeGreaterThan(0);
    expect(BLOB_RELEASE_GRACE_TTL_SECONDS - BLOB_RECLAIM_TTL_THRESHOLD_SECONDS).toBe(
      BLOB_RECLAIM_SAFETY_MARGIN_SECONDS,
    );
  });
});

describe("unleased blob repair", () => {
  describe("when a release before #10044 still sweeps beside this one", () => {
    /** @scenario "A payload just written and not yet leased survives a sweep from this release followed by one from the previous release" */
    it("repairs to a deadline the previous release's sweep will not reclaim", () => {
      expect(BLOB_UNLEASED_REPAIR_TTL_SECONDS).toBeGreaterThan(
        PREVIOUS_RELEASE_RECLAIM_TTL_THRESHOLD_SECONDS,
      );
    });
  });

  describe("when only this release sweeps", () => {
    it("still leaves a repaired blob the safety margin before it can be reclaimed", () => {
      expect(
        BLOB_UNLEASED_REPAIR_TTL_SECONDS - BLOB_RECLAIM_TTL_THRESHOLD_SECONDS,
      ).toBeGreaterThanOrEqual(BLOB_RECLAIM_SAFETY_MARGIN_SECONDS);
      expect(BLOB_UNLEASED_REPAIR_TTL_SECONDS).toBeLessThan(BLOB_BACKSTOP_TTL_SECONDS);
    });
  });
});
