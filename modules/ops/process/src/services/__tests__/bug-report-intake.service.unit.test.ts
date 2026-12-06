/**
 * @vitest-environment node
 * The report intake's per-caller allowance and its Slack alert cap, over the memory twins.
 * @see modules/ops/specs/bug-report-intake-limit.feature
 */
import { describe, expect, it } from "vitest";

import type { BugReportNotifier } from "../../app/ops.app.ts";
import { MemoryBugReportRateLimitRepository } from "../../repositories/memory/memory.bug-report-rate-limit.repository.ts";
import { MemoryBugReportRepository } from "../../repositories/memory/memory.bug-report.repository.ts";
import { MemoryOpsStore } from "../../repositories/memory/memory.ops.store.ts";
import { toCallerKey } from "../../rules/ops-door.rules.ts";
import { BugReportIntakeService } from "../bug-report-intake.service.ts";

const flooder = "203.0.113.7";

/**
 * A title in the caller's own words, so screening never reads callers as one repeated shape:
 * digits collapse in a shape, so the address is spelled in letters.
 */
const titleFor = (callerAddress: string): string =>
  `The CLI could not reach the API from ${callerAddress.replace(/\d/g, (d) => "abcdefghij"[Number(d)] ?? "")}`;

function intake({ notifier }: { notifier?: BugReportNotifier } = {}): {
  reports: MemoryBugReportRepository;
  submit: (callerAddress: string) => Promise<{ id: string }>;
} {
  const reports = MemoryBugReportRepository.create({ store: MemoryOpsStore.create() });
  const service = BugReportIntakeService.create({
    reports,
    rateLimiter: MemoryBugReportRateLimitRepository.create(),
    notifier: notifier ?? {
      notify: () => Promise.resolve(),
      notifyAlertCapReached: () => Promise.resolve(),
    },
  });
  const submit = (callerAddress: string): Promise<{ id: string }> =>
    service.submit({
      input: { source: "cli", kind: "summary", title: titleFor(callerAddress) },
      callerKey: toCallerKey(callerAddress),
      linkedProjectId: null,
    });
  return { reports, submit };
}

function countingNotifier({ failing = false }: { failing?: boolean } = {}) {
  const sent = { alerts: 0, capNotices: 0 };
  const notifier: BugReportNotifier = {
    notify: async () => {
      sent.alerts += 1;
    },
    notifyAlertCapReached: async () => {
      sent.capNotices += 1;
      if (failing) throw new Error("slack unavailable");
    },
  };
  return { sent, notifier };
}

/** Distinct callers, so the per-caller allowance never refuses. */
const caller = (n: number) => `198.51.${Math.floor(n / 250)}.${n % 250}`;

describe("given the bug report intake", () => {
  describe("when a caller sends an eleventh report within the hour", () => {
    /** @scenario "A caller past the hourly allowance is refused" */
    it("refuses it with the rate-limit error and stores only the first ten", async () => {
      const { reports, submit } = intake();
      for (let sent = 0; sent < 10; sent++) await submit(flooder);

      await expect(submit(flooder)).rejects.toMatchObject({ code: "agent_report_rate_limited" });
      expect(await reports.count()).toBe(10);
    });
  });

  describe("when another caller sends a report after the first used up the allowance", () => {
    /** @scenario "Another caller keeps their own allowance" */
    it("stores it", async () => {
      const { reports, submit } = intake();
      for (let sent = 0; sent < 10; sent++) await submit(flooder);
      await expect(submit(flooder)).rejects.toMatchObject({ code: "agent_report_rate_limited" });

      await submit("198.51.100.4");

      expect(await reports.count()).toBe(11);
    });
  });

  describe("when an IPv6 caller rotates addresses inside one /64", () => {
    /** @scenario "IPv6 callers in one /64 network share one allowance" */
    it("refuses the eleventh report from that network", async () => {
      const { reports, submit } = intake();
      for (let sent = 0; sent < 10; sent++) await submit(`2001:db8:1:2::${sent.toString(16)}`);

      await expect(submit("2001:db8:1:2:abcd:ef01:2345:6789")).rejects.toMatchObject({
        code: "agent_report_rate_limited",
      });
      await submit("2001:db8:1:3::1");
      expect(await reports.count()).toBe(11);
    });
  });

  describe("when an IPv4 caller comes back as an IPv4-mapped IPv6 address", () => {
    /** @scenario "An IPv4-mapped IPv6 caller counts as its IPv4 address" */
    it("counts it against the same allowance", async () => {
      const { submit } = intake();
      for (let sent = 0; sent < 10; sent++) await submit(flooder);

      await expect(submit(`::ffff:${flooder}`)).rejects.toMatchObject({
        code: "agent_report_rate_limited",
      });
    });
  });

  describe("when more reports than the hourly alert cap arrive", () => {
    /** @scenario "Past the hourly alert cap, reports are stored without a Slack alert" */
    it("stores every report but alerts only the first thirty", async () => {
      const { sent, notifier } = countingNotifier();
      const { reports, submit } = intake({ notifier });
      for (let n = 0; n < 35; n++) await submit(caller(n));

      expect(await reports.count()).toBe(35);
      expect(sent.alerts).toBe(30);
    });

    /** @scenario "The team is told once when the hourly alert cap is reached" */
    it("sends one cap notice for the window", async () => {
      const { sent, notifier } = countingNotifier();
      const { submit } = intake({ notifier });
      for (let n = 0; n < 40; n++) await submit(caller(n));

      expect(sent.capNotices).toBe(1);
    });
  });

  describe("when the shared alert count cannot be reached", () => {
    /** @scenario "The alert cap sends no alert when the shared count is unreachable" */
    it("stores the report and sends no alert", async () => {
      const { sent, notifier } = countingNotifier();
      const reports = MemoryBugReportRepository.create({ store: MemoryOpsStore.create() });
      const perCaller = MemoryBugReportRateLimitRepository.create();
      const service = BugReportIntakeService.create({
        reports,
        rateLimiter: {
          consume: (window) => perCaller.consume(window),
          consumeShared: () => Promise.reject(new Error("connection refused")),
          countDistinct: (input) => perCaller.countDistinct(input),
        },
        notifier,
      });

      await expect(
        service.submit({
          input: { source: "cli", kind: "summary", title: "Redis is down" },
          callerKey: toCallerKey(flooder),
          linkedProjectId: null,
        }),
      ).resolves.toMatchObject({ id: expect.any(String) });
      expect(await reports.count()).toBe(1);
      expect(sent).toEqual({ alerts: 0, capNotices: 0 });
    });
  });

  describe("when the cap notice cannot reach Slack", () => {
    /** @scenario "A failing alert cap notice never fails the intake" */
    it("still stores the report and answers with its id", async () => {
      const { sent, notifier } = countingNotifier({ failing: true });
      const { reports, submit } = intake({ notifier });
      for (let n = 0; n < 30; n++) await submit(caller(n));

      await expect(submit(caller(30))).resolves.toMatchObject({ id: expect.any(String) });
      expect(sent.capNotices).toBe(1);
      expect(await reports.count()).toBe(31);
    });
  });
});
