/**
 * The model shutdown email's schedule: hourly wakes, one run a day, the first at once.
 * Spec: modules/ops/specs/model-shutdown-mail.feature
 */
import { intentAccessorOf } from "@langwatch/eventing/testing";
import { describe, expect, it, vi } from "vitest";

import {
  MODEL_SHUTDOWN_MAIL_PROCESS_NAME,
  runModelShutdownMail,
} from "../ops-model-shutdown-mail.intent.ts";
import { buildOpsModelShutdownMailPipeline } from "../ops-model-shutdown-mail.pipeline.ts";
import {
  type ModelShutdownMailScheduleState,
  modelShutdownMailWake,
} from "../ops-model-shutdown-mail.process.ts";

const at = (iso: string) => Date.parse(iso);

function wake(state: ModelShutdownMailScheduleState, iso: string) {
  const moment = at(iso);
  return modelShutdownMailWake(state, {
    at: moment,
    now: moment,
    key: MODEL_SHUTDOWN_MAIL_PROCESS_NAME,
    projectId: "__global__",
    intent: intentAccessorOf({
      run: (messageKey, payload) => ({ messageKey, intentType: "run", payload }),
    }),
  });
}

describe("the model shutdown email's schedule", () => {
  describe("when the process wakes every hour", () => {
    /** @scenario "The run passes once a day" */
    it("asks for a run at once, then once a day has passed, keyed by the day", () => {
      const first = wake({ lastRunAt: null }, "2026-12-31T09:00:00Z");
      expect(first.intents).toHaveLength(1);

      expect(wake(first.state, "2026-12-31T23:00:00Z").intents).toBeUndefined();

      const next = wake(first.state, "2027-01-01T09:00:00Z");
      expect(next.intents).toHaveLength(1);
      expect(next.intents?.[0]?.messageKey).not.toBe(first.intents?.[0]?.messageKey);
    });

    it("builds a pipeline that wakes hourly", () => {
      const pipeline = buildOpsModelShutdownMailPipeline({
        sendMails: async () => {},
        deleteDispatchedBefore: async () => 0,
        now: () => 0,
      });

      expect(
        pipeline.processManagers.get(MODEL_SHUTDOWN_MAIL_PROCESS_NAME)?.config.schedule,
      ).toEqual({ everyMs: 60 * 60 * 1000 });
    });
  });

  describe("when a run fails", () => {
    /** @scenario "The run passes once a day" */
    it("waits for the next day and still prunes its week-old rows", async () => {
      const now = at("2026-12-31T09:00:00Z");
      const deleteDispatchedBefore = vi.fn(async () => 0);

      await expect(
        runModelShutdownMail({
          sendMails: () => Promise.reject(new Error("database down")),
          deleteDispatchedBefore,
          now: () => now,
        })(),
      ).resolves.toBeUndefined();

      expect(deleteDispatchedBefore).toHaveBeenCalledWith({
        processName: MODEL_SHUTDOWN_MAIL_PROCESS_NAME,
        before: now - 7 * 24 * 60 * 60 * 1000,
      });
    });
  });
});
