/**
 * @vitest-environment node
 * A scheduled run for an organisation nobody in has confirmed an address skips before Langy
 * (ADR-220), on the memory worker. Who confirmed is the real organization module; how the
 * installation sends mail is the real notification module, with an SMTP server or none.
 * @see modules/insight/specs/insight-daily-run-hardening.feature
 */
import { notificationsOverMemory } from "@langwatch/notification-process/testing";
import { organizationsOverMemory } from "@langwatch/organization-process/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  answerWith,
  finding,
  installDailyRuns,
  type InstalledDailyRuns,
  ORGANIZATION,
  runWorld,
} from "./insight-daily-run.fixture.ts";
import { onFirstDay, scheduleDriver } from "./insight-daily-schedule.fixture.ts";

let installed: InstalledDailyRuns | undefined;

/** The schedule's own setting, last run included, as its board's control reads it. */
async function lastRun(schedule: ReturnType<typeof scheduleDriver>) {
  return (await schedule.settingOf())?.lastRun ?? null;
}

/** A member seated with a confirmed address or not, as user's table holds the flag. */
const member = (id: string, emailVerified: boolean) => ({
  organizationId: ORGANIZATION,
  user: { id, email: `${id}@acme.test`, emailVerified },
});

/** The daily runs installed with the organisation's members and the installation's mail. */
async function installWith({ sendsEmail }: { sendsEmail: boolean }) {
  const { organizations, seatMember } = await organizationsOverMemory();
  seatMember(member("user-unconfirmed", false));
  const { notifications } = await notificationsOverMemory({ sendsEmail });
  installed = await installDailyRuns(runWorld(), {
    organization: organizations,
    notification: notifications,
  });
  installed.world.langy.answer = answerWith([finding()]);
  const schedule = scheduleDriver(installed);
  await schedule.turnOn();

  return { installed, schedule, seatMember };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(onFirstDay("07:00"));
});

afterEach(async () => {
  vi.useRealTimers();
  await installed?.stop();
  installed = undefined;
});

describe("given an installation that sends email", () => {
  describe("when the project's organisation holds no member with a confirmed address", () => {
    /** @scenario "A scheduled run for an organisation with no confirmed member asks Langy nothing" */
    it("skips the day's run with organization_unconfirmed before the traces or Langy", async () => {
      const { installed, schedule } = await installWith({ sendsEmail: true });

      await schedule.runDay({ day: 0 });

      expect({
        lastRun: await lastRun(schedule),
        langyStarts: installed.langy.starts.length,
        traceAsks: installed.lwql.traceAsks.length,
      }).toMatchObject({
        lastRun: { outcome: "skipped", reason: "organization_unconfirmed" },
        langyStarts: 0,
        traceAsks: 0,
      });
    });
  });

  describe("when the organisation gains a member with a confirmed address", () => {
    /** @scenario "The next scheduled run after a member confirms asks Langy" */
    it("runs the next day and files what Langy found", async () => {
      const { installed, schedule, seatMember } = await installWith({ sendsEmail: true });
      await schedule.runDay({ day: 0 });

      seatMember(member("user-confirmed", true));
      await schedule.runDay({ day: 1 });

      expect({
        lastRun: await lastRun(schedule),
        langyStarts: installed.langy.starts.length,
      }).toMatchObject({ lastRun: { outcome: "filed", filedCount: 1 }, langyStarts: 1 });
    });
  });
});

describe("given an installation that sends no email", () => {
  describe("when the project's organisation holds no member with a confirmed address", () => {
    /** @scenario "An installation that sends no email runs every schedule" */
    it("runs the day's run and files what Langy found", async () => {
      const { installed, schedule } = await installWith({ sendsEmail: false });

      await schedule.runDay({ day: 0 });

      expect({
        lastRun: await lastRun(schedule),
        langyStarts: installed.langy.starts.length,
      }).toMatchObject({ lastRun: { outcome: "filed", filedCount: 1 }, langyStarts: 1 });
    });
  });
});
