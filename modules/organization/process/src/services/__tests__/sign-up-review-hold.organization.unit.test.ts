/**
 * @vitest-environment node
 * @see specs/auth/sign-up-screening.feature
 * A key with no person behind it acts for its organization (ADR-223 decision 3): held while a
 * member waits on review, unscreened members screened first, never in a paying organization.
 */
import { beforeEach, describe, expect, it } from "vitest";

import { holdWorld, type HoldWorld } from "./support/sign-up-review-hold-world.ts";

describe("SignUpReviewHoldService", () => {
  let w: HoldWorld;
  beforeEach(() => {
    w = holdWorld();
  });

  describe("when a key with no person behind it acts in an organization", () => {
    /** @scenario "A key with no person behind it is held while a member of its organization waits on review" */
    it("holds the organization while one of its members waits on review, and no other", async () => {
      await w.signUp({ email: "xkqzvbtw@gmail.com", userId: "user_unsure" });
      await w.signUp({ email: "sam.jones@acme.io", userId: "user_allowed" });
      w.member({ userId: "user_allowed", organizationId: "org_acme" });
      w.member({ userId: "user_unsure", organizationId: "org_acme" });
      w.member({ userId: "user_allowed", organizationId: "org_other" });

      await expect(
        w.hold().isOrganizationUnderReview({ organizationId: "org_acme" }),
      ).resolves.toBe(true);
      await expect(
        w.hold().isOrganizationUnderReview({ organizationId: "org_other" }),
      ).resolves.toBe(false);
    });

    /** @scenario "A key with no person behind it is held while a member of its organization waits on review" */
    it("lets the organization's keys through once staff accept the member", async () => {
      await w.signUp({ email: "xkqzvbtw@gmail.com", userId: "user_unsure" });
      w.member({ userId: "user_unsure", organizationId: "org_acme" });

      await w.accept({ userId: "user_unsure" });

      await expect(
        w.hold().isOrganizationUnderReview({ organizationId: "org_acme" }),
      ).resolves.toBe(false);
    });

    /** @scenario "A key with no person behind it is held while a member of its organization waits on review" */
    it("holds no paying organization, and none outside enforce", async () => {
      await w.signUp({ email: "xkqzvbtw@gmail.com", userId: "user_unsure" });
      w.member({ userId: "user_unsure", organizationId: "org_paid" });
      w.member({ userId: "user_unsure", organizationId: "org_acme" });
      w.paidOrganizations.add("org_paid");

      await expect(
        w.hold().isOrganizationUnderReview({ organizationId: "org_paid" }),
      ).resolves.toBe(false);
      await expect(
        w.hold({ mode: "watch" }).isOrganizationUnderReview({ organizationId: "org_acme" }),
      ).resolves.toBe(false);
    });

    /** @scenario "A key with no person behind it is not held by a disabled member of its organization" */
    it("holds no organization for a member waiting on review who is disabled or waits for a seat", async () => {
      await w.signUp({ email: "xkqzvbtw@gmail.com", userId: "user_unsure" });
      await w.signUp({ email: "sam.jones@acme.io", userId: "user_allowed" });
      w.member({ userId: "user_allowed", organizationId: "org_acme" });
      w.member({ userId: "user_unsure", organizationId: "org_acme", state: "disabled" });
      w.member({ userId: "user_unsure", organizationId: "org_seats", state: "waiting" });

      await expect(
        w.hold().isOrganizationUnderReview({ organizationId: "org_acme" }),
      ).resolves.toBe(false);
      await expect(
        w.hold().isOrganizationUnderReview({ organizationId: "org_seats" }),
      ).resolves.toBe(false);
    });

    /** @scenario "A review read that fails holds a credential mint and lets spending and sending through" */
    it("lets a key spend but not mint, and reports each, when the review store is down", async () => {
      w.member({ userId: "user_x", organizationId: "org_acme" });
      const service = w.hold({ store: w.failingReviews() });

      await expect(service.isOrganizationUnderReview({ organizationId: "org_acme" })).resolves.toBe(
        false,
      );
      await expect(
        service.isOrganizationUnderReview({ organizationId: "org_acme", failClosed: true }),
      ).resolves.toBe(true);
      expect(w.reported).toHaveLength(2);
    });

    /** @scenario "A key with no person behind it waits until its organization's unscreened members are screened" */
    it("screens a member with no review once before answering, and holds the key", async () => {
      w.accounts.set("user_old", { id: "user_old", email: "xkqzvbtw@gmail.com", name: null });
      w.member({ userId: "user_old", organizationId: "org_acme" });
      const service = w.hold();

      const answers = await Promise.all([
        service.isOrganizationUnderReview({ organizationId: "org_acme" }),
        service.isUnderReview({ userId: "user_old" }),
      ]);

      expect(answers).toEqual([true, true]);
      expect(w.screened).toEqual([
        expect.objectContaining({ door: "existing", decision: "unsure", underReview: true }),
      ]);
    });

    /** @scenario "A key with no person behind it waits until its organization's unscreened members are screened" */
    it("lets the key through once its unscreened member is screened allowed", async () => {
      w.accounts.set("user_old", { id: "user_old", email: "sam.jones@acme.io", name: null });
      w.member({ userId: "user_old", organizationId: "org_acme" });

      await expect(
        w.hold().isOrganizationUnderReview({ organizationId: "org_acme" }),
      ).resolves.toBe(false);
      expect(w.screened).toEqual([
        expect.objectContaining({ door: "existing", decision: "allow" }),
      ]);
    });

    /** @scenario "A key with no person behind it waits until its organization's unscreened members are screened" */
    it("screens no member of a paying organization", async () => {
      w.accounts.set("user_old", { id: "user_old", email: "xkqzvbtw@gmail.com", name: null });
      w.member({ userId: "user_old", organizationId: "org_paid" });
      w.paidOrganizations.add("org_paid");

      await expect(
        w.hold().isOrganizationUnderReview({ organizationId: "org_paid" }),
      ).resolves.toBe(false);
      expect(w.screened).toEqual([]);
    });
  });
});
