import type { AuthzAccessBinding, AuthzApi } from "@langwatch/authz-contract";
import type { MailSender } from "@langwatch/mail";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { TraceApi } from "@langwatch/trace-contract";
import type { UserApi } from "@langwatch/user-contract";
import { describe, expect, it, vi } from "vitest";

import { userProfile } from "../../__tests__/fixtures/user-profile.fixture.ts";
import { AutomationRunawayMetricsNullService } from "../../__tests__/support/automation-runaway-metrics-null.service.ts";
import { AutomationRunawayService } from "../../features/runaway/services/automation-runaway.service.ts";
import { MemoryAutomationContainmentClaimRepository } from "../../repositories/memory/memory.automation-containment-claim.repository.ts";

class NoopMailer implements MailSender {
  send(): Promise<unknown> {
    return Promise.resolve(undefined);
  }
}

const administrators = [
  userProfile({ id: "ada", email: "ada@example.com" }),
  userProfile({ id: "grace", email: "grace@example.com" }),
  userProfile({ id: "gone", email: "gone@example.com", deactivatedAt: new Date(1) }),
  userProfile({ id: "mailless", email: null }),
];

/** Every profile on record; Carl is a colleague with a personal project of his own. */
const people = [
  ...administrators,
  userProfile({ id: "olive", email: "olive@example.com" }),
  userProfile({ id: "carl", email: "carl@example.com" }),
];

const profilesOf: UserApi["getProfiles"] = async ({ userIds }) =>
  people.filter(({ id }) => userIds.includes(id));

const olivesBinding: AuthzAccessBinding = {
  id: "binding-olive",
  organizationId: "org-1",
  userId: "olive",
  groupId: null,
  apiKeyId: null,
  role: "MEMBER",
  customRoleId: null,
  scopeType: "ORGANIZATION",
  scopeId: "org-1",
  createdAt: new Date(0),
  user: null,
  group: null,
  apiKey: null,
  customRole: null,
};

function adapter(
  filterSuppressed: (input: {
    projectId: string;
    triggerId: string;
    emails: string[];
  }) => Promise<string[]>,
  {
    getProfiles = profilesOf,
    personalOf = null,
  }: {
    getProfiles?: UserApi["getProfiles"];
    personalOf?: { ownerUserId: string | null } | null;
  } = {},
) {
  return AutomationRunawayService.create({
    claims: MemoryAutomationContainmentClaimRepository.create(),
    directories: {
      projects: {
        getOrganizationId: vi.fn().mockResolvedValue("org-1"),
        findById: vi.fn().mockResolvedValue({ id: "project-1", name: "Project", slug: "project" }),
        findPersonalWorkspaceOwner: async () => personalOf,
      },
      // Each fixture throws on any other call, so a whole-organization read fails the test.
      authorization: createApiFixture<AuthzApi>({
        findActiveOrganizationAdministrators: async () => ["ada", "grace", "gone", "mailless"],
        listUserBindings: async ({ userId }) => (userId === "olive" ? [olivesBinding] : []),
      }),
      users: createApiFixture<UserApi>({ getProfiles }),
    },
    suppression: { filterSuppressed },
    mailer: new NoopMailer(),
    traces: createApiFixture<TraceApi>({ countTracesOnUtcDay: async () => 0 }),
    metrics: AutomationRunawayMetricsNullService.create(),
    baseHost: "https://app.langwatch.test",
  });
}

describe("given the project's automation limit-email recipients", () => {
  describe("when the limit email is addressed", () => {
    /** @scenario "Addressing a limit email reads only the organization's administrators" */
    it("looks up the administrators alone and mails those who can sign in", async () => {
      const getProfiles = vi.fn(profilesOf);
      const recipients = await adapter(async ({ emails }) => emails, {
        getProfiles,
      }).notificationRecipients({ projectId: "project-1", triggerId: "trigger-1" });

      expect(recipients).toEqual(["ada@example.com", "grace@example.com"]);
      expect(getProfiles).toHaveBeenCalledExactlyOnceWith({
        userIds: ["ada", "grace", "gone", "mailless"],
      });
    });
  });

  describe("when an org admin has unsubscribed from this project's automations", () => {
    /** @scenario "An unsubscribed admin is not mailed about a limit" */
    it("is not among the recipients", async () => {
      const filterSuppressed = vi.fn().mockResolvedValue(["grace@example.com"]);
      const recipients = await adapter(filterSuppressed).notificationRecipients({
        projectId: "project-1",
        triggerId: "trigger-1",
      });

      expect(recipients).toEqual(["grace@example.com"]);
      expect(recipients).not.toContain("ada@example.com");
    });
  });

  describe("when the suppression list cannot be read", () => {
    /** @scenario "An unreadable suppression list still lets the mail out" */
    it("still notifies every org admin", async () => {
      const filterSuppressed = vi.fn().mockRejectedValue(new Error("network down"));
      const recipients = await adapter(filterSuppressed).notificationRecipients({
        projectId: "project-1",
        triggerId: "trigger-1",
      });

      expect(recipients).toEqual(["ada@example.com", "grace@example.com"]);
    });
  });

  describe("when the automation runs in a personal project", () => {
    const addressed = (ownerUserId: string | null) =>
      adapter(async ({ emails }) => emails, {
        personalOf: { ownerUserId },
      }).notificationRecipients({ projectId: "project-1", triggerId: "trigger-1" });

    /** @scenario "The limit email of a personal project goes to its owner alone" */
    it("mails the owner, and neither an org admin nor a colleague who is admin of their own personal team", async () => {
      await expect(addressed("olive")).resolves.toEqual(["olive@example.com"]);
    });

    /** @scenario "The limit email of a personal project goes to its owner alone" */
    it("mails nobody where no owner is on record", async () => {
      await expect(addressed(null)).resolves.toEqual([]);
    });

    /** @scenario "The limit email of a personal project goes to its owner alone" */
    it("mails nobody once the owner holds nothing in the organization", async () => {
      await expect(addressed("carl")).resolves.toEqual([]);
    });
  });
});

describe("given a trigger whose condition is a search query", () => {
  describe("when the limit email is addressed", () => {
    /** @scenario "The limit email links to a drawer that can edit the condition" */
    it("opens the automation authoring drawer on that automation", async () => {
      const url = await adapter(vi.fn()).automationUrl({
        projectId: "project-1",
        triggerId: "trigger-1",
      });

      expect(url).toBe(
        "https://app.langwatch.test/project/automations?drawer.open=automation&drawer.automationId=trigger-1",
      );
    });
  });
});

describe("given a worker holding an automation containment claim", () => {
  describe("when another worker has since retaken it", () => {
    /** @scenario "A stale claim release never frees another worker's claim" */
    it("releasing the stale claim never frees the current holder", async () => {
      vi.useFakeTimers();
      try {
        vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
        const worker1 = AutomationRunawayService.create({
          claims: MemoryAutomationContainmentClaimRepository.create(),
          directories: {
            projects: createApiFixture<ProjectApi>(),
            authorization: createApiFixture<AuthzApi>(),
            users: createApiFixture<UserApi>(),
          },
          suppression: { filterSuppressed: vi.fn() },
          mailer: new NoopMailer(),
          traces: createApiFixture<TraceApi>(),
          metrics: AutomationRunawayMetricsNullService.create(),
          baseHost: "https://app.langwatch.test",
        });

        const stale = await worker1.claimOnce("automation-cap-mail:trigger-1:20454", 10);
        if (stale === "already-claimed") throw new Error("expected the first claim to succeed");

        vi.setSystemTime(new Date("2026-01-01T00:00:11Z"));
        const current = await worker1.claimOnce("automation-cap-mail:trigger-1:20454", 10);
        expect(current).not.toBe("already-claimed");

        await worker1.releaseClaim(stale);

        const thirdAttempt = await worker1.claimOnce("automation-cap-mail:trigger-1:20454", 10);
        expect(thirdAttempt).toBe("already-claimed");
      } finally {
        vi.useRealTimers();
      }
    });
  });
});

describe("given a project whose traces the runaway check counts", () => {
  describe("when one UTC day's traces are counted", () => {
    it("asks the trace owner for the project's count", async () => {
      const countTracesOnUtcDay = vi.fn(async () => 42);
      const service = AutomationRunawayService.create({
        claims: MemoryAutomationContainmentClaimRepository.create(),
        directories: {
          projects: createApiFixture<ProjectApi>(),
          authorization: createApiFixture<AuthzApi>(),
          users: createApiFixture<UserApi>(),
        },
        suppression: { filterSuppressed: vi.fn() },
        mailer: new NoopMailer(),
        traces: createApiFixture<TraceApi>({ countTracesOnUtcDay }),
        metrics: AutomationRunawayMetricsNullService.create(),
        baseHost: "https://app.langwatch.test",
      });

      await expect(
        service.countProjectTracesOnDay({ projectId: "project-1", day: 20_000 }),
      ).resolves.toBe(42);
      expect(countTracesOnUtcDay).toHaveBeenCalledWith({ projectId: "project-1", day: 20_000 });
    });
  });
});
