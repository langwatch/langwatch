import type { MailSender } from "@langwatch/mail";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { TraceApi } from "@langwatch/trace-contract";
import { describe, expect, it, vi } from "vitest";

import { AutomationRunawayMetricsNullService } from "../../__tests__/support/automation-runaway-metrics-null.service.ts";
import { AutomationRunawayService } from "../../features/runaway/services/automation-runaway.service.ts";
import { MemoryAutomationContainmentClaimRepository } from "../../repositories/memory/memory.automation-containment-claim.repository.ts";

class NoopMailer implements MailSender {
  send(): Promise<unknown> {
    return Promise.resolve(undefined);
  }
}

/** Olive and Carl are organization members, each ADMIN of the team of their own workspace only. */
const PERSONAL_TEAM_ADMINS = ["olive", "carl"].flatMap((id) => {
  const user = { id, email: `${id}@example.com` };
  return [
    { role: "MEMBER", scopeType: "ORGANIZATION", scopeId: "org-1", user },
    { role: "ADMIN", scopeType: "TEAM", scopeId: `team-of-${id}`, user },
  ];
});

function adapter(
  filterSuppressed: (input: {
    projectId: string;
    triggerId: string;
    emails: string[];
  }) => Promise<string[]>,
  { personalOf = null }: { personalOf?: { ownerUserId: string | null } | null } = {},
) {
  return AutomationRunawayService.create({
    claims: MemoryAutomationContainmentClaimRepository.create(),
    directories: {
      projects: {
        getOrganizationId: vi.fn().mockResolvedValue("org-1"),
        findById: vi.fn().mockResolvedValue({ id: "project-1", name: "Project", slug: "project" }),
        findPersonalWorkspaceOwner: async () => personalOf,
      },
      authorization: {
        listOrganizationBindings: vi
          .fn()
          .mockResolvedValue([
            { role: "ADMIN", user: { id: "ada", email: "ada@example.com" } },
            { role: "ADMIN", user: { id: "grace", email: "grace@example.com" } },
            { role: "MEMBER", user: { id: "member", email: "member@example.com" } },
            ...(personalOf ? PERSONAL_TEAM_ADMINS : []),
          ]),
      },
    },
    suppression: { filterSuppressed },
    mailer: new NoopMailer(),
    traces: createApiFixture<TraceApi>({ countTracesInLastDay: async () => 0 }),
    metrics: AutomationRunawayMetricsNullService.create(),
    baseHost: "https://app.langwatch.test",
  });
}

describe("given the project's automation limit-email recipients", () => {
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
            authorization: { listOrganizationBindings: vi.fn() },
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
  describe("when the last day's traces are counted", () => {
    it("asks the trace owner for the project's count", async () => {
      const countTracesInLastDay = vi.fn(async () => 42);
      const service = AutomationRunawayService.create({
        claims: MemoryAutomationContainmentClaimRepository.create(),
        directories: {
          projects: createApiFixture<ProjectApi>(),
          authorization: { listOrganizationBindings: vi.fn() },
        },
        suppression: { filterSuppressed: vi.fn() },
        mailer: new NoopMailer(),
        traces: createApiFixture<TraceApi>({ countTracesInLastDay }),
        metrics: AutomationRunawayMetricsNullService.create(),
        baseHost: "https://app.langwatch.test",
      });

      await expect(service.countProjectTraces24h("project-1")).resolves.toBe(42);
      expect(countTracesInLastDay).toHaveBeenCalledWith({ projectId: "project-1" });
    });
  });
});
