import { beforeEach, describe, expect, it } from "vitest";

/**
 * @vitest-environment node
 * @see specs/auth/sign-up-screening.feature
 * Which company names the series check reads as a series; the model is asked with the company name.
 */
import { PrismaSignUpAttemptRepository } from "../../repositories/prisma/prisma.sign-up-attempt.repository.ts";
import { screeningWorld, type ScreeningWorld } from "./support/sign-up-screening-world.ts";
import { unreachableDatabase } from "./support/unreachable-database.ts";

describe("SignUpScreeningService company series", () => {
  let w: ScreeningWorld;
  beforeEach(() => {
    w = screeningWorld();
  });

  describe("when the earlier names differ by more than their number", () => {
    /** @scenario "Company names that differ by more than their number are not a series" */
    it.each([
      [["B2B Leads", "B2B Growth"], "B2C Shop"],
      [["Web3 Labs", "Web3 Capital"], "Web3 Studio"],
    ])("does not read %j then %s as a series", async (earlier, companyName) => {
      for (const name of earlier) await w.screenedCompany({ companyName: name, hoursAgo: 1 });

      await w.screening().screenCompany({ userId: "user_sam", companyName });

      expect(w.companyAttempt()).toMatchObject({ companyName });
      expect(w.companyAttempt()?.decidedBy).not.toBe("series");
    });
  });

  describe("when a short numbered name has no series behind it", () => {
    /** @scenario "A short numbered company name with no series behind it is not flagged" */
    it("is not decided by series", async () => {
      await w.screenedCompany({ companyName: "Northwind Traders", hoursAgo: 1 });
      await w.screenedCompany({ companyName: "AI21 Research", hoursAgo: 1 });

      await w.screening().screenCompany({ userId: "user_sam", companyName: "AI21 Labs" });

      expect(w.companyAttempt()).toMatchObject({ companyName: "AI21 Labs" });
      expect(w.companyAttempt()?.decidedBy).not.toBe("series");
    });
  });

  describe("when the look-alikes are the founder's own earlier names", () => {
    /** @scenario "A founder's own earlier company names are not a series" */
    it("does not count them", async () => {
      await w.screenedCompany({ companyName: "Studio 54", hoursAgo: 3, userId: "user_sam" });
      await w.screenedCompany({ companyName: "Studio 55", hoursAgo: 2, userId: "user_sam" });

      await w.screening().screenCompany({ userId: "user_sam", companyName: "Studio 56" });

      expect(w.companyAttempt()).toMatchObject({ companyName: "Studio 56" });
      expect(w.companyAttempt()?.decidedBy).not.toBe("series");
    });
  });

  describe("when other founders created the same name", () => {
    /** @scenario "The same company name from other founders is not a series" */
    it("does not count them, however they cased or spaced it", async () => {
      await w.screenedCompany({ companyName: "Northwind 7 Systems", hoursAgo: 3 });
      await w.screenedCompany({ companyName: "northwind-7-systems", hoursAgo: 2 });

      await w.screening().screenCompany({ userId: "user_sam", companyName: "NORTHWIND 7 SYSTEMS" });

      expect(w.companyAttempt()).toMatchObject({ companyFoldedName: "northwind7systems" });
      expect(w.companyAttempt()?.decidedBy).not.toBe("series");
    });

    /** @scenario "The same company name from other founders is not a series" */
    it("still finds look-alikes behind newer copies of the same name", async () => {
      await w.screenedCompany({ companyName: "acme1001", hoursAgo: 5 });
      await w.screenedCompany({ companyName: "acme1002", hoursAgo: 4 });
      for (const hoursAgo of [3, 2, 1]) {
        await w.screenedCompany({ companyName: "acme1003", hoursAgo });
      }

      await w.screening().screenCompany({ userId: "user_sam", companyName: "ACME 1003" });

      expect(w.companyAttempt()?.decidedBy).toBe("series");
    });
  });

  describe("when the number sits inside the name, or the tag has two letters", () => {
    /** @scenario "A company name that differs from recent company names only by its number is a series" */
    /** @scenario "A two-letter tag with a number is still read as a series" */
    it.each([
      [["Northwind 7 Systems", "northwind-9-systems"], "Northwind 12 Systems"],
      [["ab1001", "ab-1002"], "AB 1003"],
    ])("reads %j then %s as a series", async (earlier, companyName) => {
      for (const name of earlier) await w.screenedCompany({ companyName: name, hoursAgo: 1 });

      await w.screening().screenCompany({ userId: "user_sam", companyName });

      expect(w.companyAttempt()?.decidedBy).toBe("series");
    });
  });

  describe("when only one look-alike is recent and another is outside the window", () => {
    /** @scenario "One look-alike, or look-alikes outside the window, are not a series" */
    it("is not decided by series", async () => {
      await w.screenedCompany({ companyName: "acme1001", hoursAgo: 2 });
      await w.screenedCompany({ companyName: "acme1000", hoursAgo: 72 });

      await w.screening().screenCompany({ userId: "user_sam", companyName: "acme1002" });

      expect(w.companyAttempt()).toMatchObject({ companyName: "acme1002" });
      expect(w.companyAttempt()?.decidedBy).not.toBe("series");
      expect(w.companyAttempt()?.signalIds).not.toContain("company_name_series");
    });
  });

  describe("when the company name is no series", () => {
    /** @scenario "A company name with no series is put to the decision model with the company name" */
    it("asks the model with the company name and lets its refuse decide", async () => {
      w.answers(0.9);

      await w.screening({ modelMode: "enforce" }).screenCompany({
        userId: "user_sam",
        companyName: "Northwind Traders",
      });

      expect(w.channel.asked[0]?.text).toContain("company: Northwind Traders");
      expect(w.channel.asked[0]?.text).toContain("door: company");
      expect(w.companyAttempt()).toMatchObject({
        door: "company",
        decision: "refuse",
        decidedBy: "model",
        underReview: true,
      });
    });

    /** @scenario "A company name is kept capped in the attempt store and never in the fact" */
    it("keeps 200 characters of a long company name, and none of it in the fact", async () => {
      const companyName = `Northwind ${"Traders ".repeat(40)}`;

      await w.screening().screenCompany({ userId: "user_sam", companyName });

      expect(w.companyAttempt()?.companyName).toBe(companyName.trim().slice(0, 200));
      expect(JSON.stringify(w.sent)).not.toContain("Northwind");
      expect(w.sent[0]).not.toHaveProperty("companyName");
    });

    /** @scenario "Every way to create a company asks the company-name check, and a failed check never stops the company" */
    it("reports a check that fails and does not throw", async () => {
      const store = PrismaSignUpAttemptRepository.create(unreachableDatabase());

      await expect(
        w.screening({ store }).screenCompany({ userId: "user_sam", companyName: "Northwind" }),
      ).resolves.toBeUndefined();

      expect(w.reported).toHaveLength(1);
    }, 15_000);

    it("screens nothing with screening off", async () => {
      await w.screening({ mode: "off" }).screenCompany({ userId: "user_sam", companyName: "x1" });

      expect(w.attempts.rows).toHaveLength(0);
    });
  });
});
