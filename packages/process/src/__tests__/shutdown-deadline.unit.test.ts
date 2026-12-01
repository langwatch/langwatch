import { parseProcessConfig } from "@langwatch/config";
import { describe, expect, it } from "vitest";

import { processConfig } from "../config.ts";
import {
  applicationDrainGraceMs,
  HTTP_DRAIN_GRACE_MS,
  processShutdownDeadlineMs,
} from "../lifecycle/shutdown-deadline.ts";

/** Resolves the deadline the way ProcessServer.create does, from the parsed env. */
const deadlineFor = (environment: Record<string, string | undefined>) => {
  const config = parseProcessConfig({ owners: processConfig([], "worker"), environment });
  return processShutdownDeadlineMs({
    deadlineMs: config.process.shutdownDeadlineMs,
    queueDrainMs: config.stores.shutdownDrainTimeoutMs,
  });
};

describe("process shutdown deadline", () => {
  describe("given a drain budget and no PROCESS_SHUTDOWN_DEADLINE_MS", () => {
    describe("when the deadline is resolved", () => {
      /** @scenario "The process deadline defaults above the queue drain" */
      it("is the drain plus twenty seconds of close slack", () => {
        expect(deadlineFor({ SHUTDOWN_DRAIN_TIMEOUT_MS: "120000" })).toBe(140_000);
      });
    });
  });

  describe("given an explicit PROCESS_SHUTDOWN_DEADLINE_MS", () => {
    describe("when the deadline is resolved", () => {
      it("uses it over the derived one", () => {
        expect(
          deadlineFor({
            SHUTDOWN_DRAIN_TIMEOUT_MS: "120000",
            PROCESS_SHUTDOWN_DEADLINE_MS: "150000",
          }),
        ).toBe(150_000);
      });
    });
  });

  describe("given neither value", () => {
    describe("when the deadline is resolved", () => {
      it("keeps the default above the queue's own drain", () => {
        expect(deadlineFor({})).toBe(60_000);
      });
    });
  });
});

/** Resolves the application drain the way ProcessServer.create does, from the parsed env. */
const drainFor = (environment: Record<string, string | undefined>, ownsProcess?: boolean) => {
  const config = parseProcessConfig({ owners: processConfig([], "api"), environment });
  return applicationDrainGraceMs({
    deadlineMs: config.process.shutdownDeadlineMs,
    queueDrainMs: config.stores.shutdownDrainTimeoutMs,
    ownsProcess,
  });
};

const CHART_ENV = { SHUTDOWN_DRAIN_TIMEOUT_MS: "25000", PROCESS_SHUTDOWN_DEADLINE_MS: "45000" };

describe("application drain", () => {
  describe("given the chart's shutdown env and a process that owns itself", () => {
    describe("when the drain is resolved", () => {
      /** @scenario "The application drain follows the shutdown budget the deployment declared" */
      it("gives in-flight requests the deadline less the teardown slack", () => {
        expect(drainFor(CHART_ENV)).toBe(25_000);
      });
    });
  });

  describe("given only a queue drain budget", () => {
    describe("when the drain is resolved", () => {
      /** @scenario "The application drain follows the shutdown budget the deployment declared" */
      it("gives in-flight requests the same budget as the queue", () => {
        expect(drainFor({ SHUTDOWN_DRAIN_TIMEOUT_MS: "40000" })).toBe(40_000);
      });
    });
  });

  describe("given a server hosted inside another process", () => {
    describe("when the drain is resolved", () => {
      /** @scenario "The application drain follows the shutdown budget the deployment declared" */
      it("keeps the short grace, whatever the env says", () => {
        expect(drainFor(CHART_ENV, false)).toBe(HTTP_DRAIN_GRACE_MS);
      });
    });
  });

  describe("given no declared budget, or one too small to leave the teardown its slack", () => {
    describe("when the drain is resolved", () => {
      /** @scenario "The application drain follows the shutdown budget the deployment declared" */
      it("keeps the short grace", () => {
        expect(drainFor({})).toBe(HTTP_DRAIN_GRACE_MS);
        expect(drainFor({ PROCESS_SHUTDOWN_DEADLINE_MS: "20000" })).toBe(HTTP_DRAIN_GRACE_MS);
      });
    });
  });
});
