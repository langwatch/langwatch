/**
 * @see modules/scenario/specs/scenario-grading-reader.feature
 */

import { createTenantId } from "@langwatch/eventing";
import {
  SIMULATION_EVENT_VERSIONS,
  SIMULATION_RUN_EVENT_TYPES,
  type RunReporter,
  type SimulationProcessingEvent,
} from "@langwatch/scenario-contract";
import { describe, expect, it } from "vitest";

import { gradingReaderOf } from "../grading-reader.rules.ts";

const envelope = {
  aggregateId: "run-1",
  aggregateType: "simulation_run",
  tenantId: createTenantId("project-1"),
  createdAt: 1_000,
  occurredAt: 1_000,
};

function snapshot(reportedBy?: RunReporter, traceIds = ["trace-1"]): SimulationProcessingEvent {
  return {
    ...envelope,
    id: `snapshot-${traceIds.join("-")}`,
    type: SIMULATION_RUN_EVENT_TYPES.MESSAGE_SNAPSHOT,
    version: SIMULATION_EVENT_VERSIONS.MESSAGE_SNAPSHOT,
    data: {
      scenarioRunId: "run-1",
      messages: [],
      traceIds,
      ...(reportedBy ? { reportedBy } : {}),
    },
  };
}

function messageEnd(reportedBy?: RunReporter): SimulationProcessingEvent {
  return {
    ...envelope,
    id: "message-end",
    type: SIMULATION_RUN_EVENT_TYPES.TEXT_MESSAGE_END,
    version: SIMULATION_EVENT_VERSIONS.TEXT_MESSAGE_END,
    data: {
      scenarioRunId: "run-1",
      messageId: "m-1",
      role: "assistant",
      content: "hi",
      traceId: "trace-2",
      ...(reportedBy ? { reportedBy } : {}),
    },
  };
}

const key: RunReporter = { type: "apiKey", id: "key-1" };
const otherKey: RunReporter = { type: "apiKey", id: "key-2" };
const member: RunReporter = { type: "user", id: "user-1" };

describe("gradingReaderOf", () => {
  describe("when every message event names the same reporter", () => {
    /** @scenario "A run whose messages all name one reporter is graded as that reporter" */
    it("reads as that reporter", () => {
      expect(gradingReaderOf([snapshot(key), messageEnd(key)])).toEqual({
        kind: "reporter",
        reporter: key,
        traceIds: ["trace-1", "trace-2"],
      });
    });

    /** @scenario "A run whose messages all name one reporter is graded as that reporter" */
    it("reads as a legacy project key when that key reported every message", () => {
      const legacy: RunReporter = { type: "legacyProjectKey" };

      expect(gradingReaderOf([snapshot(legacy), messageEnd(legacy)])).toEqual({
        kind: "reporter",
        reporter: legacy,
        traceIds: ["trace-1", "trace-2"],
      });
    });

    /** @scenario "A run whose messages all name one reporter is graded as that reporter" */
    it("reads as the member who reported the run from the app", () => {
      expect(gradingReaderOf([snapshot(member)])).toEqual({
        kind: "reporter",
        reporter: member,
        traceIds: ["trace-1"],
      });
    });

    /** @scenario "A trace id the reporter's own events did not name is read as the public" */
    it("vouches only for the trace ids its own events named, once each", () => {
      const reader = gradingReaderOf([
        snapshot(key, ["trace-1"]),
        snapshot(key, ["trace-1", "trace-3"]),
        messageEnd(key),
      ]);

      expect(reader).toEqual({
        kind: "reporter",
        reporter: key,
        traceIds: ["trace-1", "trace-3", "trace-2"],
      });
    });
  });

  describe("when the reporter is not known", () => {
    /** @scenario "Grading a run whose reporter is not known reads its traces as the public" */
    it("reads as the public when no message event names a reporter", () => {
      expect(gradingReaderOf([snapshot(), messageEnd()])).toEqual({
        kind: "public",
        reason: "no reporter recorded",
      });
    });

    /** @scenario "Grading a run whose reporter is not known reads its traces as the public" */
    it("reads as the public, partially reported, when one message event of the run names none", () => {
      expect(gradingReaderOf([snapshot(key), messageEnd()])).toEqual({
        kind: "public",
        reason: "partially reported",
      });
      expect(gradingReaderOf([snapshot(), messageEnd(key)])).toEqual({
        kind: "public",
        reason: "partially reported",
      });
    });

    /** @scenario "Grading a run whose reporter is not known reads its traces as the public" */
    it("reads as the public when the run has no message events", () => {
      expect(gradingReaderOf([])).toEqual({ kind: "public", reason: "no reporter recorded" });
    });
  });

  describe("when a second credential reports messages to the same run", () => {
    /** @scenario "Messages from a second credential make the run grade as the public" */
    it("reads as the public, whichever credential reported first", () => {
      expect(gradingReaderOf([snapshot(key), snapshot(otherKey, ["trace-x"])])).toEqual({
        kind: "public",
        reason: "mixed reporters",
      });
      expect(gradingReaderOf([snapshot(otherKey, ["trace-x"]), snapshot(key)])).toEqual({
        kind: "public",
        reason: "mixed reporters",
      });
    });

    /** @scenario "Messages from a second credential make the run grade as the public" */
    it("reads as the public when a key and a member share one id", () => {
      const sameIdMember: RunReporter = { type: "user", id: "key-1" };

      expect(gradingReaderOf([snapshot(key), messageEnd(sameIdMember)])).toEqual({
        kind: "public",
        reason: "mixed reporters",
      });
    });

    /** @scenario "Messages from a second credential make the run grade as the public" */
    it("reads as the public when a legacy key joins a keyed run", () => {
      expect(gradingReaderOf([snapshot(key), messageEnd({ type: "legacyProjectKey" })])).toEqual({
        kind: "public",
        reason: "mixed reporters",
      });
    });
  });
});
