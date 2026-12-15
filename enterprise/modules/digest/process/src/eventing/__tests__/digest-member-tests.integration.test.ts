// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
/**
 * @vitest-environment node
 * A staff session's test digests of one member (staff access `digest.send_test`): mailed to that
 * member alone, test-tagged, no send recorded, members only, five calls an hour per organization.
 * @see modules/staff-access/specs/staff-access-functions-digest.feature
 */
import type { DigestTestTemplate } from "@langwatch/enterprise-digest-contract";
import { Temporal } from "@langwatch/time";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { MEMBER_TESTS_LIMIT } from "../../services/digest-member-tests.service.ts";
import {
  emailOf,
  installDigest,
  type InstalledDigest,
  MEMBER,
  OPERATOR,
  ORGANIZATION,
  OTHER_ORGANIZATION,
  PROJECT,
  SENT_WEEK,
  WAKE_AT,
} from "./digest.fixture.ts";

let digest: InstalledDigest;

beforeEach(async () => {
  digest = installDigest();
  digest.world.clockOffsetMs = WAKE_AT - Date.now();
  await digest.seedProjectWeek({ organizationId: ORGANIZATION, projectId: PROJECT, traces: 1_200 });
});

afterEach(async () => {
  await digest.close();
});

const testsOf = (
  member: { userId: string } | { email: string },
  templates: DigestTestTemplate[] = ["auto"],
) =>
  digest.sendMemberTests({
    organizationId: ORGANIZATION,
    member,
    templates,
    approverUserId: OPERATOR,
  });

describe("a staff session sending a member test digests", () => {
  describe("when the member is active in the session's organization", () => {
    /** @scenario "digest.send_test mails the member their own week as a test, and records no send" */
    it("mails the member at their own address, marked as a test, with the release flag off", async () => {
      const answer = await testsOf({ userId: MEMBER });

      expect(answer).toEqual({
        userId: MEMBER,
        tests: [{ template: "auto", outcome: "sent", templateId: "digest-week" }],
      });
      expect(digest.mail.map((mail) => mail.to)).toEqual([emailOf(MEMBER)]);
      expect(digest.mail.every((mail) => mail.test && mail.idempotencyKey === undefined)).toBe(
        true,
      );
      expect(digest.mail[0]?.email.subject.startsWith("[Test] ")).toBe(true);
      expect(
        await digest.repositories.sends.isSent({
          userId: MEMBER,
          organizationId: ORGANIZATION,
          isoWeek: SENT_WEEK,
        }),
      ).toBe(false);
    });

    it("finds the member by their address and sends one test per template asked", async () => {
      const answer = await testsOf({ email: emailOf(MEMBER) }, ["auto", "every-row", "auto"]);

      expect(answer.userId).toBe(MEMBER);
      expect(answer.tests.map((test) => [test.template, test.outcome])).toEqual([
        ["auto", "sent"],
        ["every-row", "sent"],
      ]);
      expect(digest.mail.map((mail) => mail.to)).toEqual([emailOf(MEMBER), emailOf(MEMBER)]);
    });

    /** @scenario "A staff session sends a member every version of their digest" */
    it("mails the member both feed tests and the simple stats test, each marked [Test]", async () => {
      const answer = await testsOf({ userId: MEMBER }, ["auto", "every-row", "stats"]);

      expect(answer.tests).toEqual([
        { template: "auto", outcome: "sent", templateId: "digest-week" },
        { template: "every-row", outcome: "sent", templateId: "digest-week" },
        { template: "stats", outcome: "sent", templateId: "digest-traces-week" },
      ]);
      expect(digest.mail.map((mail) => [mail.to, mail.templateId])).toEqual([
        [emailOf(MEMBER), "digest-week"],
        [emailOf(MEMBER), "digest-week"],
        [emailOf(MEMBER), "digest-traces-week"],
      ]);
      expect(
        digest.mail.every((mail) => mail.test && mail.email.subject.startsWith("[Test] ")),
      ).toBe(true);
    });
  });

  describe("when the member's projects had no traces", () => {
    /** @scenario "A staff session's stats test where the member's projects had no traces is skipped" */
    it("reports the stats test as skipped with no data for it and mails nothing", async () => {
      digest.world.traceNumbers.delete(`${PROJECT}:${SENT_WEEK}`);

      const answer = await testsOf({ userId: MEMBER }, ["stats"]);

      expect(answer.tests).toEqual([
        { template: "stats", outcome: "skipped", reason: "no_data_for_template" },
      ]);
      expect(digest.mail).toEqual([]);
    });
  });

  describe("when the person asked for is not an active member there", () => {
    /** @scenario "digest.send_test refuses anyone who is not an active member of the organization" */
    it("refuses a person of another organization and an unknown address, mailing no one", async () => {
      digest.world.otherMembers = [{ userId: OPERATOR, role: "MEMBER", disabledAt: null }];

      await expect(testsOf({ userId: OPERATOR })).rejects.toMatchObject({
        code: "digest_member_not_found",
      });
      await expect(testsOf({ email: "someone@elsewhere.test" })).rejects.toMatchObject({
        code: "digest_member_not_found",
      });
      // An address whose account lives elsewhere answers exactly like an unknown one.
      const elsewhere = await testsOf({ email: emailOf(OPERATOR) }).catch((error) => error);
      expect(elsewhere).toMatchObject({ code: "digest_member_not_found" });
      expect(JSON.stringify({ ...elsewhere, message: elsewhere.message })).not.toContain(OPERATOR);
      await expect(
        digest.sendMemberTests({
          organizationId: OTHER_ORGANIZATION,
          member: { userId: MEMBER },
          templates: ["auto"],
          approverUserId: OPERATOR,
        }),
      ).rejects.toMatchObject({ code: "digest_member_not_found" });
      expect(digest.mail).toEqual([]);
    });

    it("refuses a member whose membership is disabled", async () => {
      digest.world.members = digest.world.members.map((member) =>
        member.userId === MEMBER
          ? { ...member, disabledAt: Temporal.Instant.fromEpochMilliseconds(0) }
          : member,
      );

      await expect(testsOf({ userId: MEMBER })).rejects.toMatchObject({
        code: "digest_member_not_found",
      });
      expect(digest.mail).toEqual([]);
    });
  });

  describe("when the member opted out of the digest", () => {
    it("mails nothing and reports the test as skipped for the opt-out", async () => {
      await digest.repositories.audience.unsubscribe({
        userId: MEMBER,
        sendId: "settings",
        at: Date.now(),
      });

      const answer = await testsOf({ userId: MEMBER });

      expect(answer.tests).toEqual([{ template: "auto", outcome: "skipped", reason: "opted_out" }]);
      expect(digest.mail).toEqual([]);
    });
  });

  describe("when the organization was asked for too many tests in the hour", () => {
    /** @scenario "digest.send_test is limited to five calls an hour per organization" */
    it("refuses the call past the cap and mails nothing for it", async () => {
      for (let call = 0; call < MEMBER_TESTS_LIMIT; call += 1) await testsOf({ userId: MEMBER });

      await expect(testsOf({ userId: MEMBER })).rejects.toMatchObject({
        code: "digest_member_tests_rate_limited",
      });
      expect(digest.mail).toHaveLength(MEMBER_TESTS_LIMIT);
    });
  });
});
