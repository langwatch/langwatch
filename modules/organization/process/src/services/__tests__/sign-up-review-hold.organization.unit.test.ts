/**
 * @vitest-environment node
 * @see specs/auth/sign-up-screening.feature
 * A key with no person behind it answers for its organization's founder and for whoever made it
 * (ADR-223 v27): never for the other members, and never in a paying organization.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { holdWorld, type HoldWorld } from "./support/sign-up-review-hold-world.ts";

const HELD = "xkqzvbtw@gmail.com";
const ALLOWED = "sam.jones@acme.io";

describe("SignUpReviewHoldService", () => {
  let w: HoldWorld;
  beforeEach(() => {
    w = holdWorld();
  });

  const heldIn = (
    organizationId: string,
    { people = [], ...options }: { people?: readonly string[]; failClosed?: boolean } = {},
  ) =>
    w
      .hold()
      .isOrganizationUnderReview({ organizationId, keyPeople: async () => people, ...options });

  describe("when a key with no person behind it acts in an organization", () => {
    /** @scenario "A key with no person behind it is held while the organization's founder waits on review" */
    it("holds the organization its held founder created, and no other", async () => {
      await w.signUp({ email: HELD, userId: "user_unsure" });
      await w.signUp({ email: ALLOWED, userId: "user_allowed" });
      w.founded({ userId: "user_unsure", organizationId: "org_acme" });
      w.member({ userId: "user_allowed", organizationId: "org_acme" });
      w.founded({ userId: "user_allowed", organizationId: "org_other" });

      await expect(heldIn("org_acme")).resolves.toBe(true);
      await expect(heldIn("org_other")).resolves.toBe(false);
    });

    /** @scenario "A key with no person behind it is held while the organization's founder waits on review" */
    it("lets the organization's keys through once staff accept the founder", async () => {
      await w.signUp({ email: HELD, userId: "user_unsure" });
      w.founded({ userId: "user_unsure", organizationId: "org_acme" });

      await w.accept({ userId: "user_unsure" });

      await expect(heldIn("org_acme")).resolves.toBe(false);
    });

    /** @scenario "A key with no person behind it is held while the organization's founder waits on review" */
    it("holds no paying organization, and none outside enforce", async () => {
      await w.signUp({ email: HELD, userId: "user_unsure" });
      w.founded({ userId: "user_unsure", organizationId: "org_acme" });

      await expect(
        w.hold({ mode: "watch" }).isOrganizationUnderReview({ organizationId: "org_acme" }),
      ).resolves.toBe(false);

      w.paidOrganizations.add("org_acme");
      await expect(heldIn("org_acme", { people: ["user_unsure"] })).resolves.toBe(false);
    });

    /** @scenario "The people behind a key are read only where one of them could be held" */
    it("reads nobody behind a key in a paying organization or outside enforce", async () => {
      await w.signUp({ email: HELD, userId: "user_unsure" });
      w.founded({ userId: "user_unsure", organizationId: "org_acme" });
      w.founded({ userId: "user_unsure", organizationId: "org_paying" });
      w.paidOrganizations.add("org_paying");
      const keyPeople = vi.fn(async () => ["user_unsure"]);

      const held = {
        outsideEnforce: await w
          .hold({ mode: "watch" })
          .isOrganizationUnderReview({ organizationId: "org_acme", keyPeople }),
        paying: await w
          .hold()
          .isOrganizationUnderReview({ organizationId: "org_paying", keyPeople }),
      };

      expect(held).toEqual({ outsideEnforce: false, paying: false });
      expect(keyPeople).not.toHaveBeenCalled();
      await w.hold().isOrganizationUnderReview({ organizationId: "org_acme", keyPeople });
      expect(keyPeople).toHaveBeenCalledOnce();
    });

    /** @scenario "A review read that fails holds a credential mint and lets spending and sending through" */
    it("lets a key spend but not mint, and reports each, when the review store is down", async () => {
      w.founded({ userId: "user_x", organizationId: "org_acme" });
      const service = w.hold({ store: w.failingReviews() });

      await expect(service.isOrganizationUnderReview({ organizationId: "org_acme" })).resolves.toBe(
        false,
      );
      await expect(
        service.isOrganizationUnderReview({ organizationId: "org_acme", failClosed: true }),
      ).resolves.toBe(true);
      expect(w.reported).toHaveLength(2);
    });
  });

  describe("when a held person joins an organization somebody else created", () => {
    /** @scenario "A held person who joins a team does not hold the team's keys" */
    it("leaves the team's keys alone and still holds the person", async () => {
      await w.signUp({ email: ALLOWED, userId: "user_founder" });
      await w.signUp({ email: HELD, userId: "user_joiner" });
      w.founded({ userId: "user_founder", organizationId: "org_team" });
      w.member({ userId: "user_joiner", organizationId: "org_team" });

      await expect(heldIn("org_team")).resolves.toBe(false);
      await expect(heldIn("org_team", { people: ["user_founder"] })).resolves.toBe(false);
      await expect(w.hold().isUnderReview({ userId: "user_joiner" })).resolves.toBe(true);
    });
  });

  describe("when the person who made a key is held", () => {
    /** @scenario "A key made by a person who is held later is held with them" */
    it("holds that key from the moment its maker is held, and no other key", async () => {
      await w.signUp({ email: ALLOWED, userId: "user_founder" });
      w.accounts.set("user_maker", { id: "user_maker", email: ALLOWED, name: null });
      w.founded({ userId: "user_founder", organizationId: "org_team" });
      w.member({ userId: "user_maker", organizationId: "org_team" });
      await expect(heldIn("org_team", { people: ["user_maker"] })).resolves.toBe(false);

      await w.reviews.holdForReview({
        userId: "user_maker",
        screeningId: "screening_later",
        decision: "refuse",
      });

      await expect(heldIn("org_team", { people: ["user_maker"] })).resolves.toBe(true);
      await expect(heldIn("org_team", { people: ["user_founder"] })).resolves.toBe(false);
      await expect(heldIn("org_team")).resolves.toBe(false);
    });

    /** @scenario "A key made by a person who is held later is held with them" */
    it("holds the key of a maker who has left the organization", async () => {
      await w.signUp({ email: ALLOWED, userId: "user_founder" });
      await w.signUp({ email: HELD, userId: "user_maker" });
      w.founded({ userId: "user_founder", organizationId: "org_team" });

      await expect(heldIn("org_team", { people: ["user_maker"] })).resolves.toBe(true);
    });

    /** @scenario "A key made by a person who is held later is held with them" */
    it("answers for the founder alone when nobody is recorded as the key's maker", async () => {
      await w.signUp({ email: HELD, userId: "user_founder" });
      w.founded({ userId: "user_founder", organizationId: "org_team" });

      await expect(heldIn("org_team", { people: [] })).resolves.toBe(true);
    });
  });

  describe("when a held founder is no longer an active member", () => {
    /** @scenario "The organization's keys stay held when its held founder leaves" */
    it("keeps the keys held after the founder leaves or is removed, until staff accept", async () => {
      await w.signUp({ email: HELD, userId: "user_founder" });
      await w.signUp({ email: ALLOWED, userId: "user_second" });
      w.founded({ userId: "user_founder", organizationId: "org_acme" });
      w.member({ userId: "user_second", organizationId: "org_acme" });

      w.removeMember({ userId: "user_founder", organizationId: "org_acme" });

      await expect(heldIn("org_acme")).resolves.toBe(true);
      await w.accept({ userId: "user_founder" });
      await expect(heldIn("org_acme")).resolves.toBe(false);
    });

    /** @scenario "The organization's keys stay held when its held founder leaves" */
    it("keeps the keys held while the founder is disabled", async () => {
      await w.signUp({ email: HELD, userId: "user_founder" });
      w.organization({ organizationId: "org_acme", foundedByUserId: "user_founder" });
      w.member({ userId: "user_founder", organizationId: "org_acme", state: "disabled" });

      await expect(heldIn("org_acme")).resolves.toBe(true);
    });

    /** @scenario "An organization with no founder recorded keeps its earliest member as its founder" */
    it("records the first member of an older organization, so their leaving frees nothing", async () => {
      await w.signUp({ email: HELD, userId: "user_first" });
      await w.signUp({ email: ALLOWED, userId: "user_second" });
      w.organization({ organizationId: "org_old" });
      w.member({ userId: "user_first", organizationId: "org_old", state: "disabled" });
      w.member({ userId: "user_second", organizationId: "org_old" });
      await expect(heldIn("org_old")).resolves.toBe(true);

      w.removeMember({ userId: "user_first", organizationId: "org_old" });

      await expect(heldIn("org_old")).resolves.toBe(true);
    });
  });

  describe("when the founder or the maker has no review", () => {
    /** @scenario "A key with no person behind it waits until the founder and the maker are screened" */
    it("screens the founder once before answering, and holds the key", async () => {
      w.accounts.set("user_old", { id: "user_old", email: HELD, name: null });
      w.founded({ userId: "user_old", organizationId: "org_acme" });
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

    /** @scenario "A key with no person behind it waits until the founder and the maker are screened" */
    it("lets the key through once its founder is screened allowed, screening no other member", async () => {
      w.accounts.set("user_old", { id: "user_old", email: ALLOWED, name: null });
      w.accounts.set("user_member", { id: "user_member", email: HELD, name: null });
      w.founded({ userId: "user_old", organizationId: "org_acme" });
      w.member({ userId: "user_member", organizationId: "org_acme" });

      await expect(heldIn("org_acme")).resolves.toBe(false);
      expect(w.screened).toEqual([
        expect.objectContaining({ door: "existing", decision: "allow" }),
      ]);
    });

    /** @scenario "A key with no person behind it waits until the founder and the maker are screened" */
    it("screens nobody in a paying organization", async () => {
      w.accounts.set("user_old", { id: "user_old", email: HELD, name: null });
      w.founded({ userId: "user_old", organizationId: "org_paid" });
      w.paidOrganizations.add("org_paid");

      await expect(heldIn("org_paid")).resolves.toBe(false);
      expect(w.screened).toEqual([]);
    });
  });
});
