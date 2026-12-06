/**
 * @vitest-environment node
 * The report intake's per-caller allowance and its Slack alert cap, over the memory twins and
 * the Redis repository on a stand-in connection.
 * @see modules/ops/specs/bug-report-intake-limit.feature
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import type { BugReportNotifier } from "../../app/ops.app.ts";
import { MemoryBugReportNotifierChannel } from "../../channels/memory/memory.ops.channels.ts";
import {
  type OpsSlackAlertTransport,
  SlackBugReportNotifierChannel,
} from "../../channels/slack/slack.bug-report-notifier.channel.ts";
import type { BugReportRateLimitRepository } from "../../repositories/bug-report.repository.ts";
import { MemoryBugReportRateLimitRepository } from "../../repositories/memory/memory.bug-report-rate-limit.repository.ts";
import { MemoryBugReportRepository } from "../../repositories/memory/memory.bug-report.repository.ts";
import { MemoryOpsStore } from "../../repositories/memory/memory.ops.store.ts";
import {
  type CounterConnection,
  RedisBugReportRateLimitRepository,
} from "../../repositories/redis/redis.bug-report-rate-limit.repository.ts";
import { callerBucketKeyOf } from "../../rules/bug-report-screening.rules.ts";
import { toCallerKey } from "../../rules/ops-door.rules.ts";
import { BugReportIntakeService } from "../bug-report-intake.service.ts";
import { BugReportScreeningService } from "../bug-report-screening.service.ts";

const flooder = "203.0.113.7";

/**
 * A title in the caller's own words, so screening never reads callers as one repeated shape:
 * digits collapse in a shape, so the address is spelled in letters.
 */
const titleFor = (callerAddress: string): string =>
  `The CLI could not reach the API from ${callerAddress.replace(/\d/g, (d) => "abcdefghij"[Number(d)] ?? "")}`;

function intake({
  notifier = MemoryBugReportNotifierChannel.create(),
  rateLimiter = MemoryBugReportRateLimitRepository.create(),
}: { notifier?: BugReportNotifier; rateLimiter?: BugReportRateLimitRepository } = {}): {
  reports: MemoryBugReportRepository;
  submit: (callerAddress: string) => Promise<{ id: string }>;
} {
  const reports = MemoryBugReportRepository.create({ store: MemoryOpsStore.create() });
  const service = BugReportIntakeService.create({
    reports,
    rateLimiter,
    notifier,
    screening: BugReportScreeningService.create({
      reports,
      counters: rateLimiter,
      callerBucketKey: callerBucketKeyOf({ secret: "test-deployment-secret" }),
    }),
  });
  const submit = (callerAddress: string): Promise<{ id: string }> =>
    service.submit({
      input: { source: "cli", kind: "summary", title: titleFor(callerAddress) },
      callerKey: toCallerKey(callerAddress),
      linkedProjectId: null,
    });
  return { reports, submit };
}

/** The Slack notifier over a transport that records each post's trigger, failing if asked. */
function slackNotifier({ failing = false }: { failing?: boolean } = {}) {
  const triggers: string[] = [];
  const transport: OpsSlackAlertTransport = {
    post: async ({ triggerName }) => {
      triggers.push(triggerName);
      if (failing) throw new Error("slack unavailable");
    },
  };
  const notifier = SlackBugReportNotifierChannel.create({
    transport,
    config: { botToken: "bot-token-marker", channel: "#bugs" },
  });
  return { triggers, notifier };
}

function unreachable(): Promise<number> {
  return Promise.reject(new Error("connection refused"));
}

/** Redis counting every INCR at once, while each answer waits as `answerAfter` says. */
function countingConnection({
  answerAfter,
}: {
  answerAfter: (sent: { key: string; count: number }) => number | "never";
}): CounterConnection {
  const counts = new Map<string, number>();
  return {
    incr: (key: string) => {
      const count = (counts.get(key) ?? 0) + 1;
      counts.set(key, count);
      const wait = answerAfter({ key, count });
      if (wait === "never") return new Promise<number>(() => void 0);
      if (wait === 0) return Promise.resolve(count);
      return new Promise<number>((resolve) => setTimeout(() => resolve(count), wait));
    },
    ttl: () => Promise.resolve(3600),
    expire: () => Promise.resolve(1),
    eval: () => Promise.resolve(1),
  };
}

/** The start of a clock hour, so a test that moves time never crosses into the next window. */
const HOUR_START = Date.parse("2026-12-06T10:00:00Z");

/** Distinct callers, so the per-caller allowance never refuses. */
const caller = (n: number) => `198.51.${Math.floor(n / 250)}.${n % 250}`;

afterEach(() => {
  vi.useRealTimers();
});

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
});

describe("given the bug report intake's Slack alert cap", () => {
  describe("when more reports than the hourly alert cap arrive", () => {
    /** @scenario "Past the hourly alert cap, reports are stored without a Slack alert" */
    it("stores every report but alerts only the first thirty", async () => {
      const notifier = MemoryBugReportNotifierChannel.create();
      const { reports, submit } = intake({ notifier });
      for (let n = 0; n < 35; n++) await submit(caller(n));

      expect(await reports.count()).toBe(35);
      expect(notifier.reports).toHaveLength(30);
    });

    /** @scenario "The team is told once when the hourly alert cap is reached" */
    it("sends one cap notice for the window", async () => {
      const notifier = MemoryBugReportNotifierChannel.create();
      const { submit } = intake({ notifier });
      for (let n = 0; n < 40; n++) await submit(caller(n));

      expect(notifier.capNotices).toBe(1);
    });
  });
});

describe("given the bug report intake's Slack alert cap under a slow Redis", () => {
  describe("when the count that crosses the alert cap answers late", () => {
    /** @scenario "The cap notice is still sent when the count that crossed the cap answered late" */
    it("sends the cap notice on a later report", async () => {
      vi.useFakeTimers({ now: HOUR_START });
      const notifier = MemoryBugReportNotifierChannel.create();
      const lateAtTheCap = countingConnection({
        answerAfter: ({ key, count }) =>
          key.includes("bug-report-alert:all") && count === 31 ? "never" : 0,
      });
      const { submit } = intake({
        notifier,
        rateLimiter: RedisBugReportRateLimitRepository.create({ connection: lateAtTheCap }),
      });

      for (let n = 0; n < 33; n++) {
        const pending = submit(caller(n));
        await vi.advanceTimersByTimeAsync(500);
        await pending;
      }

      expect(notifier.reports).toHaveLength(30);
      expect(notifier.capNotices).toBe(1);
    });
  });

  describe("when the cap is reached again in the next clock hour", () => {
    /** @scenario "Each hour that reaches the alert cap sends its own notice" */
    it("sends one notice per hour", async () => {
      vi.useFakeTimers({ now: HOUR_START });
      const notifier = MemoryBugReportNotifierChannel.create();
      const { submit } = intake({ notifier });
      for (let n = 0; n < 35; n++) await submit(caller(n));
      vi.setSystemTime(HOUR_START + 3_600_000);
      for (let n = 35; n < 70; n++) await submit(caller(n));

      expect(notifier.reports).toHaveLength(60);
      expect(notifier.capNotices).toBe(2);
    });
  });

  describe("when the notice claim answers after the deadline", () => {
    /** @scenario "A notice claim that answers late still sends the notice" */
    it("sends the notice once the claim lands", async () => {
      vi.useFakeTimers({ now: HOUR_START });
      const notifier = MemoryBugReportNotifierChannel.create();
      // The notice claim answers 300 ms after the deadline.
      const lateNoticeClaim = countingConnection({
        answerAfter: ({ key }) => (key.includes("bug-report-alert-notice") ? 800 : 0),
      });
      const { submit } = intake({
        notifier,
        rateLimiter: RedisBugReportRateLimitRepository.create({ connection: lateNoticeClaim }),
      });

      for (let n = 0; n < 31; n++) {
        const pending = submit(caller(n));
        await vi.advanceTimersByTimeAsync(500);
        await pending;
      }
      expect(notifier.capNotices).toBe(0);
      await vi.advanceTimersByTimeAsync(500);

      expect(notifier.capNotices).toBe(1);
    });
  });

  describe("when Redis cannot be reached for the shared alert count", () => {
    /** @scenario "The alert cap sends no alert when the shared count is unreachable" */
    it("stores the report and sends no alert", async () => {
      const { triggers, notifier } = slackNotifier();
      const { reports, submit } = intake({
        notifier,
        rateLimiter: RedisBugReportRateLimitRepository.create({
          connection: {
            incr: unreachable,
            ttl: unreachable,
            expire: unreachable,
            eval: unreachable,
          },
        }),
      });

      await expect(submit(flooder)).resolves.toMatchObject({ id: expect.any(String) });
      expect(await reports.count()).toBe(1);
      expect(triggers).toEqual([]);
    });
  });

  describe("when the shared alert count does not answer", () => {
    /** @scenario "A stalled shared alert count never holds the response" */
    it("answers with the stored id after the deadline and sends no alert", async () => {
      vi.useFakeTimers();
      const { triggers, notifier } = slackNotifier();
      // Every count answers except the shared alert count, which never does.
      const stalledOnAlertCount: CounterConnection = {
        incr: (key: string) =>
          key.includes("bug-report-alert:all")
            ? new Promise<number>(() => void 0)
            : Promise.resolve(1),
        ttl: () => Promise.resolve(3600),
        expire: () => Promise.resolve(1),
        eval: () => Promise.resolve(1),
      };
      const { reports, submit } = intake({
        notifier,
        rateLimiter: RedisBugReportRateLimitRepository.create({ connection: stalledOnAlertCount }),
      });

      const pending = submit(flooder);
      await vi.advanceTimersByTimeAsync(500);

      await expect(pending).resolves.toMatchObject({ id: expect.any(String) });
      expect(await reports.count()).toBe(1);
      expect(triggers).toEqual([]);
    });
  });

  describe("when the cap notice cannot reach Slack", () => {
    /** @scenario "A failing alert cap notice never fails the intake" */
    it("still stores the report and answers with its id", async () => {
      const { triggers, notifier } = slackNotifier({ failing: true });
      const { reports, submit } = intake({ notifier });
      for (let n = 0; n < 30; n++) await submit(caller(n));

      await expect(submit(caller(30))).resolves.toMatchObject({ id: expect.any(String) });
      expect(triggers.filter((trigger) => trigger === "agent-report-cap")).toHaveLength(1);
      expect(await reports.count()).toBe(31);
    });
  });
});
