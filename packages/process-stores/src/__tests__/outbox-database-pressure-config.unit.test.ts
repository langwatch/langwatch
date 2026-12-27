/**
 * OUTBOX_DATABASE_PRESSURE_GATE and OUTBOX_DATABASE_PRESSURE_FLOOR_MS reach the role that runs
 * process managers, and only that role (ADR-279).
 * Spec: packages/eventing/specs/outbox-database-pressure.feature
 */
import { parseProcessConfig } from "@langwatch/config";
import { describe, expect, it } from "vitest";

import { storesOwner } from "../config-owner.ts";
import { PipelineParticipation } from "../pipeline-selection.ts";

const settingsFor = (environment: Record<string, string | undefined>) => {
  const config = parseProcessConfig({ owners: [storesOwner], environment }).stores;
  return {
    defaultRetentionDays: config.defaultRetentionDays,
    outboxDatabasePressure: config.outboxDatabasePressure,
  };
};

describe("outbox database pressure settings", () => {
  describe("given neither is set, or both are blank", () => {
    /** @scenario "A deployment that states no mode observes only" */
    it.each([
      ["unset", {}],
      ["blank", { OUTBOX_DATABASE_PRESSURE_GATE: "", OUTBOX_DATABASE_PRESSURE_FLOOR_MS: " " }],
    ])("hands the consuming role observe mode and a 2 ms floor when %s", (_name, env) => {
      const eventing = PipelineParticipation.consumer().configure(settingsFor(env));

      expect(eventing.outboxDatabasePressure).toEqual({ mode: "observe", floorMs: 2 });
    });
  });

  describe("given both are set", () => {
    const environment = {
      OUTBOX_DATABASE_PRESSURE_GATE: "enforce",
      OUTBOX_DATABASE_PRESSURE_FLOOR_MS: "25",
    };

    it("hands the consuming role the stated values", () => {
      const eventing = PipelineParticipation.consumer().configure(settingsFor(environment));

      expect(eventing.outboxDatabasePressure).toEqual({ mode: "enforce", floorMs: 25 });
    });

    it("hands the producing role no gate: it runs no process manager", () => {
      const eventing = PipelineParticipation.producer().configure(settingsFor(environment));

      expect(eventing.outboxDatabasePressure).toBeUndefined();
    });
  });

  describe("given a mode nobody defined", () => {
    it("refuses the config", () => {
      expect(() => settingsFor({ OUTBOX_DATABASE_PRESSURE_GATE: "sometimes" })).toThrow(
        "OUTBOX_DATABASE_PRESSURE_GATE",
      );
    });
  });
});
