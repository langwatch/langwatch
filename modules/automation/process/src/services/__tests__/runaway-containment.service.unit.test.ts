import type {
  AutomationLimitNextStep,
  AutomationPersistCapBreach,
  AutomationRunawayTrigger,
} from "@langwatch/automation-contract";
import { Temporal } from "@langwatch/time";
import { describe, expect, it, vi } from "vitest";

import type { AutomationRunawayNotice } from "../../channels/automation-runaway-notice.channel.ts";
import type { AutomationRunawaySignals } from "../../features/runaway/services/runaway-containment.service.ts";
import {
  RunawayContainmentService,
  RUNAWAY_PAUSE_REASON,
} from "../../features/runaway/services/runaway-containment.service.ts";
import { AutomationRunawayRepository } from "../../repositories/automation-runaway.repository.ts";

const pausedRow = (action = "SEND_EMAIL") => ({
  id: "trigger-1",
  name: "Every trace",
  action,
  actionParams: { slackIntegrationId: "slack-1", slackChannelId: "C1" },
  deleted: false,
});

class TestRunawaySignals
  extends AutomationRunawayRepository
  implements AutomationRunawayNotice, AutomationRunawaySignals
{
  pausedAction = "SEND_EMAIL";
  readonly paused = vi.fn(async () => pausedRow(this.pausedAction));
  readonly emailed = vi.fn<
    (input: { kind: "ceiling_reached" | "paused"; nextStep?: unknown }) => Promise<void>
  >(async () => undefined);
  readonly nextStep = vi.fn(async () => undefined as AutomationLimitNextStep | undefined);
  private readonly claimed = new Set<string>();
  /** Every signals call in the order the policy made it. */
  readonly calls: string[] = [];
  count = 1_000;
  /** Per-day traffic, read before `count`; the days the policy asked about. */
  readonly countByDay = new Map<number, number>();
  readonly countedDays: number[] = [];
  failEmail = false;
  async countProjectTracesOnDay({ day }: { projectId: string; day: number }): Promise<number> {
    this.calls.push("count-project-traces");
    this.countedDays.push(day);
    return this.countByDay.get(day) ?? this.count;
  }
  async notificationRecipients(): Promise<string[]> {
    return ["admin@example.com"];
  }
  async sendLimitEmail(input: {
    to: string[];
    kind: "ceiling_reached" | "paused";
    automationName: string;
    projectName: string;
    dailyCeiling: number;
    skippedToday: number;
    actionUrl: string;
    nextStep?: AutomationLimitNextStep;
  }): Promise<void> {
    if (this.failEmail) throw new Error("mailer down");
    await this.emailed(input);
  }
  async findNextStep(): Promise<AutomationLimitNextStep | undefined> {
    return this.nextStep();
  }
  async claimOnce(key: string): Promise<{ key: string; token: string } | "already-claimed"> {
    this.calls.push(`claim:${key}`);
    if (this.claimed.has(key)) return "already-claimed";
    this.claimed.add(key);
    return { key, token: key };
  }
  async releaseClaim(lease: { key: string; token: string }): Promise<void> {
    this.claimed.delete(lease.key);
  }
  async projectName(): Promise<string> {
    return "Project";
  }
  async automationUrl(): Promise<string> {
    return "https://app/project/automations";
  }
  onCeilingBreach(): void {}
  onAutoPaused(): void {}
  onContainmentFailed(): void {}
  readonly logged: { level: "error" | "warn" | "info"; message: string }[] = [];
  error(_fields: Record<string, unknown>, message: string): void {
    this.logged.push({ level: "error", message });
  }
  warn(_fields: Record<string, unknown>, message: string): void {
    this.logged.push({ level: "warn", message });
  }
  info(_fields: Record<string, unknown>, message: string): void {
    this.logged.push({ level: "info", message });
  }
}

/** 2026-01-01, the day of the clock every runtime below reads. */
const TODAY = 20_454;

const trigger = (overrides: Partial<AutomationRunawayTrigger> = {}): AutomationRunawayTrigger => ({
  id: "trigger-1",
  name: "Every trace",
  triggerKind: "AUTOMATION",
  customGraphId: null,
  filterQuery: null,
  filters: {},
  ...overrides,
});

function breach(overrides: Partial<AutomationPersistCapBreach> = {}): AutomationPersistCapBreach {
  return {
    trigger: trigger(),
    projectId: "project-1",
    count: 1_000,
    cap: 100,
    skipped: 900,
    day: TODAY,
    ...overrides,
  };
}

const noSlackClaims = { updateConnectionClaim: async () => {} };

function runtime(
  signals = new TestRunawaySignals(),
  slackConnections: typeof noSlackClaims = noSlackClaims,
): {
  signals: TestRunawaySignals;
  service: RunawayContainmentService;
} {
  const service = RunawayContainmentService.create({
    runaway: signals,
    triggers: { update: signals.paused } as never,
    clock: { now: () => Temporal.Instant.from("2026-01-01T00:00:00Z") } as never,
    slackConnections,
  });
  return { signals, service };
}

describe("runaway containment policy", () => {
  describe("when a selective automation passes its daily ceiling", () => {
    /** @scenario "Passing the daily ceiling is logged as a warning, not an error" */
    it("logs the breach as a warning and reports no error", async () => {
      const { signals, service } = runtime();

      await service.handle(
        breach({ trigger: trigger({ filters: { status: ["error"] } }), count: 899, skipped: 799 }),
      );

      expect(signals.logged).toContainEqual(
        expect.objectContaining({
          level: "warn",
          message: expect.stringContaining("daily ceiling"),
        }),
      );
      expect(signals.logged.filter(({ level }) => level === "error")).toEqual([]);
    });

    describe("when several breaches arrive within the containment window", () => {
      /** @scenario "Repeated breaches within the containment window are logged once" */
      it("logs the breach once", async () => {
        const { signals, service } = runtime();
        const selective = trigger({ filters: { status: ["error"] } });

        for (let i = 0; i < 3; i++) {
          await service.handle(breach({ trigger: selective, count: 899, skipped: 799 }));
        }

        expect(
          signals.logged.filter(({ message }) => message.includes("daily ceiling")),
        ).toHaveLength(1);
      });
    });
  });

  /** @scenario "A grandfathered match-everything automation is paused on breach" */
  it("pauses a condition-less automation and sends a paused notification", async () => {
    const { signals, service } = runtime();
    await service.handle(breach());
    expect(signals.paused).toHaveBeenCalledWith({
      id: "trigger-1",
      projectId: "project-1",
      active: false,
      pausedReason: RUNAWAY_PAUSE_REASON,
      pausedAt: new Date("2026-01-01T00:00:00Z"),
    });
    expect(signals.emailed).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "paused", dailyCeiling: 100 }),
    );
  });

  /** @scenario "Persist-cap containment pauses a condition-less automation once" */
  /** @scenario "The customer is emailed once on the first day a trigger breaches" */
  it("claims the containment check first and mails once for the UTC day", async () => {
    const { signals, service } = runtime();
    const check = {
      key: "automation-containment-check:trigger-1:20454",
      token: "automation-containment-check:trigger-1:20454",
    };
    const pause = { key: "automation-pause:trigger-1", token: "automation-pause:trigger-1" };

    await service.handle(breach());
    await signals.releaseClaim(check);
    await signals.releaseClaim(pause);
    await service.handle(breach());

    // The check is claimed before anything else, and a condition-less trigger
    // is contained without reading the project's traffic at all.
    expect(signals.calls[0]).toBe(`claim:${check.key}`);
    expect(signals.calls).not.toContain("count-project-traces");
    expect(signals.paused).toHaveBeenCalledTimes(2);
    expect(signals.emailed).toHaveBeenCalledTimes(1);
  });

  /** @scenario "Persist-cap containment leaves a busy filtered automation active" */
  /** @scenario "A busy but selective automation is never paused" */
  /** @scenario "A throttled automation stays active" */
  it("leaves a filtered automation active below the traffic-share threshold", async () => {
    const { signals, service } = runtime();
    const filtered = () =>
      breach({
        trigger: trigger({ filters: { status: ["error"] } }),
        count: 899,
        skipped: 799,
      });
    const check = {
      key: "automation-containment-check:trigger-1:20454",
      token: "automation-containment-check:trigger-1:20454",
    };

    await service.handle(filtered());
    await signals.releaseClaim(check);
    await service.handle(filtered());

    expect(signals.paused).not.toHaveBeenCalled();
    expect(signals.emailed).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "ceiling_reached" }),
    );
    expect(signals.emailed).toHaveBeenCalledTimes(1);
  });

  /** @scenario "A ceiling-reached notice offers the next tier" */
  it("passes the resolved next step for a ceiling that was reached", async () => {
    const signals = new TestRunawaySignals();
    signals.nextStep.mockResolvedValue({
      kind: "self_serve",
      name: "Accelerate",
      url: "https://app/settings/subscription/checkout/accelerate",
      price: 199,
      currency: "USD",
      billingPeriod: "monthly",
      dailyCeiling: 300,
    });
    const { service } = runtime(signals);
    const filtered = () =>
      breach({ trigger: trigger({ filters: { status: ["error"] } }), count: 899, skipped: 799 });

    await service.handle(filtered());

    expect(signals.emailed).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "ceiling_reached",
        nextStep: expect.objectContaining({ kind: "self_serve", name: "Accelerate" }),
      }),
    );
  });

  /** @scenario "A paused runaway automation is never offered the next tier" */
  it("never resolves or sends a next step for a paused automation", async () => {
    const { signals, service } = runtime();

    await service.handle(breach());

    expect(signals.nextStep).not.toHaveBeenCalled();
    expect(signals.emailed).toHaveBeenCalledWith(expect.objectContaining({ kind: "paused" }));
    expect(signals.emailed.mock.calls[0]?.[0]).not.toHaveProperty("nextStep");
  });

  /** @scenario "A limit email that could not be sent is tried again" */
  it("contains notifier failures and releases the day claim for retry", async () => {
    const signals = new TestRunawaySignals();
    signals.failEmail = true;
    const releaseClaim = vi.spyOn(signals, "releaseClaim");
    const { service } = runtime(signals);
    await expect(
      service.handle(
        breach({
          trigger: trigger({ filters: { status: ["error"] } }),
          count: 100,
          cap: 10,
          skipped: 90,
        }),
      ),
    ).resolves.toBeUndefined();
    expect(releaseClaim).toHaveBeenCalledWith(
      expect.objectContaining({ key: "automation-cap-mail:trigger-1:20454" }),
    );
  });

  /** @scenario "An automation matching nearly all traffic is paused" */
  it("pauses a filtered trigger whose confirmed matches cover almost all project traffic", async () => {
    const signals = new TestRunawaySignals();
    signals.count = 1_000;
    const { service } = runtime(signals);
    await service.handle(
      breach({
        trigger: trigger({ filters: { status: ["error"] } }),
        count: 950,
        cap: 100,
        skipped: 850,
      }),
    );

    expect(signals.paused).toHaveBeenCalledWith(
      expect.objectContaining({ pausedReason: RUNAWAY_PAUSE_REASON }),
    );
    expect(signals.emailed).toHaveBeenCalledWith(expect.objectContaining({ kind: "paused" }));
  });

  /** @scenario "A selective replayed day does not hold back another day's pause" */
  it("still pauses on a day that matches almost all its traces after a selective day's check", async () => {
    const signals = new TestRunawaySignals();
    signals.countByDay.set(TODAY - 3, 5_000);
    signals.countByDay.set(TODAY - 2, 1_000);
    const { service } = runtime(signals);
    const selective = trigger({ filters: { status: ["error"] } });
    await service.handle(breach({ trigger: selective, count: 101, day: TODAY - 3 }));
    await service.handle(breach({ trigger: selective, count: 950, day: TODAY - 2 }));
    expect(signals.countedDays).toEqual([TODAY - 3, TODAY - 2]);
    expect(signals.paused).toHaveBeenCalledWith(
      expect.objectContaining({ pausedReason: RUNAWAY_PAUSE_REASON }),
    );
  });
  /** @scenario "A breach storm measures the project's traffic once per window" */
  it("measures the project's traffic once per containment-check window", async () => {
    const signals = new TestRunawaySignals();
    const { service } = runtime(signals);
    const filtered = () =>
      breach({ trigger: trigger({ filters: { status: ["error"] } }), count: 899, skipped: 799 });

    await service.handle(filtered());
    await service.handle(filtered());
    await service.handle(filtered());

    expect(signals.calls.filter((call) => call === "count-project-traces")).toHaveLength(1);
  });

  /** @scenario "A breach raises a team metric rather than only a customer email" */
  it("counts the breach on a team metric even though the trigger has no condition", async () => {
    const signals = new TestRunawaySignals();
    const onCeilingBreach = vi.spyOn(signals, "onCeilingBreach");
    const { service } = runtime(signals);

    await service.handle(breach());

    expect(onCeilingBreach).toHaveBeenCalledTimes(1);
  });

  /** @scenario "A failed pause is retried rather than claimed away" */
  it("retries a pause that failed to write rather than claiming it away for good", async () => {
    const signals = new TestRunawaySignals();
    let writes = 0;
    const failThenSucceed = vi.fn(async () => {
      writes += 1;
      if (writes === 1) throw new Error("db write failed");
      return pausedRow();
    });
    const service = RunawayContainmentService.create({
      runaway: signals,
      triggers: { update: failThenSucceed } as never,
      clock: { now: () => Temporal.Instant.from("2026-01-01T00:00:00Z") } as never,
      slackConnections: noSlackClaims,
    });

    await service.handle(breach());
    // The attempt gate (60s) has expired, so a later breach retries the pause
    // rather than finding it permanently claimed away.
    await signals.releaseClaim({
      key: "automation-containment-check:trigger-1:20454",
      token: "automation-containment-check:trigger-1:20454",
    });
    await signals.releaseClaim({
      key: "automation-pause:trigger-1",
      token: "automation-pause:trigger-1",
    });
    await service.handle(breach());

    expect(failThenSucceed).toHaveBeenCalledTimes(2);
    // No pause email was sent for the attempt that never landed: the pause
    // claim was retaken by the retry, not double-notified.
    expect(signals.emailed).toHaveBeenCalledTimes(1);
  });

  it("releases a runaway-paused Slack automation's connection claim", async () => {
    const signals = new TestRunawaySignals();
    signals.pausedAction = "SEND_SLACK_MESSAGE";
    const claims = { updateConnectionClaim: vi.fn(async () => {}) };
    const { service } = runtime(signals, claims);

    await service.handle(breach());

    const actionParams = pausedRow().actionParams;
    expect(claims.updateConnectionClaim).toHaveBeenCalledWith({
      projectId: "project-1",
      trigger: { id: "trigger-1", name: "Every trace" },
      before: { actionParams, active: true },
      after: { actionParams, active: false },
    });
  });

  it("leaves claims alone when a non-Slack automation is paused", async () => {
    const claims = { updateConnectionClaim: vi.fn(async () => {}) };
    const { service } = runtime(new TestRunawaySignals(), claims);

    await service.handle(breach());

    expect(claims.updateConnectionClaim).not.toHaveBeenCalled();
  });

  /** @scenario "A paused automation stops recording matches" */
  it("drops the trigger from the active set the same write that pauses it", async () => {
    const signals = new TestRunawaySignals();
    // A minimal repository standing in for the real one: no TTL cache layer
    // exists any more, so the active set this reads IS the write below —
    // there is nothing left to invalidate.
    const active = new Set(["trigger-1"]);
    const service = RunawayContainmentService.create({
      runaway: signals,
      triggers: {
        update: async (input: { id: string; active: boolean }) => {
          if (!input.active) active.delete(input.id);
          return pausedRow();
        },
      } as never,
      clock: { now: () => Temporal.Instant.from("2026-01-01T00:00:00Z") } as never,
      slackConnections: noSlackClaims,
    });

    expect(active).toContain("trigger-1");
    await service.handle(breach());
    expect(active).not.toContain("trigger-1");
  });

  describe("given a breach on a replayed day", () => {
    const REPLAYED_DAY = TODAY - 3;
    const selective = () => trigger({ filters: { status: ["error"] } });

    /** @scenario "Replaying older days does not pause an automation whose share of each day is below the threshold" */
    it("compares the breach with that day's traffic and leaves the automation active", async () => {
      const signals = new TestRunawaySignals();
      // Today is quiet; the replayed day had plenty of traffic the matches are a small share of.
      signals.countByDay.set(TODAY, 120);
      signals.countByDay.set(REPLAYED_DAY, 5_000);
      const { service } = runtime(signals);

      await service.handle(
        breach({ trigger: selective(), count: 200, skipped: 100, day: REPLAYED_DAY }),
      );

      expect(signals.countedDays).toEqual([REPLAYED_DAY]);
      expect(signals.paused).not.toHaveBeenCalled();
    });

    /** @scenario "A replayed day that matches almost every trace of that day still pauses" */
    it("pauses when the matches cover almost all of that day's traffic", async () => {
      const signals = new TestRunawaySignals();
      signals.countByDay.set(TODAY, 100_000);
      signals.countByDay.set(REPLAYED_DAY, 1_000);
      const { service } = runtime(signals);

      await service.handle(
        breach({ trigger: selective(), count: 950, skipped: 850, day: REPLAYED_DAY }),
      );

      expect(signals.countedDays).toEqual([REPLAYED_DAY]);
      expect(signals.paused).toHaveBeenCalledWith(
        expect.objectContaining({ active: false, pausedReason: RUNAWAY_PAUSE_REASON }),
      );
    });
  });
});
