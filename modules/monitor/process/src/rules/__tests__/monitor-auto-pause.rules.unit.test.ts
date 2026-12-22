import { describe, expect, it } from "vitest";

import { resumesOnSave } from "../monitor-auto-pause.rules.ts";

const pausedAt = new Date("2026-12-20T00:00:00Z");

describe("resumesOnSave()", () => {
  describe("when the monitor paused itself and the save leaves enabled out", () => {
    it("resumes it", () => {
      expect(
        resumesOnSave({ existing: { enabled: false, autoPausedAt: pausedAt }, write: {} }),
      ).toBe(true);
    });
  });

  describe("when the save names enabled", () => {
    it("lets the save decide", () => {
      expect(
        resumesOnSave({
          existing: { enabled: false, autoPausedAt: pausedAt },
          write: { enabled: false },
        }),
      ).toBe(false);
    });
  });

  describe("when the monitor was turned off by hand", () => {
    it("keeps it off", () => {
      expect(resumesOnSave({ existing: { enabled: false, autoPausedAt: null }, write: {} })).toBe(
        false,
      );
    });
  });

  describe("when the monitor is not found", () => {
    it("does not resume", () => {
      expect(resumesOnSave({ existing: undefined, write: {} })).toBe(false);
    });
  });
});
