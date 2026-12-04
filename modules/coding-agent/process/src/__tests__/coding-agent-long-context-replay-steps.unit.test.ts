/**
 * The coding-agent module's long-context repricing steps: background refolds of the session fold
 * and the session events map from the start of the retained log, held until older writers go.
 * @see modules/coding-agent/specs/coding-agent-long-context-cost-replay.feature
 */
import {
  type LaneReplayer,
  type MigrationStepReport,
  PROJECTION_REPLAY_FROM_START,
} from "@langwatch/upgrade/step";
import { describe, expect, it } from "vitest";

import { longContextCostReplaySteps } from "../coding-agent.module.ts";
import { CODING_AGENT_SESSION_EVENTS_PROJECTION_NAME } from "../eventing/coding-agent-session-events.projection.ts";
import { CODING_AGENT_SESSION_PROJECTION_NAME } from "../eventing/coding-agent-session.projection.ts";

/** A replayer that records each lane it was asked to replay and from when; each pass ends later. */
function recordingReplayer(): LaneReplayer & { calls: { lane: string; since: string }[] } {
  const calls: { lane: string; since: string }[] = [];
  return {
    calls,
    async replayLane({ lane, since }) {
      calls.push({ lane, since });
      const replayedThrough = `2026-12-04T10:0${calls.length}:00Z`;
      return { lane, kind: "fold", aggregatesReplayed: 1, totalEvents: 1, replayedThrough };
    },
  };
}

/** Runs a step once, keeping every checkpoint it saved. */
async function runStep({
  step,
  resumeFrom = null,
  dryRun = false,
}: {
  step: ReturnType<typeof longContextCostReplaySteps>[number];
  resumeFrom?: MigrationStepReport | null;
  dryRun?: boolean;
}): Promise<{ report: MigrationStepReport; saved: MigrationStepReport[] }> {
  const saved: MigrationStepReport[] = [];
  const report = await step.run({
    checkpoint: { resumeFrom, save: async ({ report: next }) => void saved.push(next) },
    dryRun,
    signal: new AbortController().signal,
    log: { info: () => undefined, warn: () => undefined },
  });
  return { report, saved };
}

describe("the long-context repricing steps", () => {
  describe("given the steps the coding-agent module declares", () => {
    /** @scenario "The upgrade declares a background refold of the session and session events lanes" */
    it("are background data steps under their ids that wait for the old writers to go", () => {
      const steps = longContextCostReplaySteps({ replayer: recordingReplayer() });

      expect(steps).toMatchObject([
        {
          id: "coding-agent:reprice-long-context-session-costs",
          kind: "data",
          mode: "background",
          needsOldWritersGone: true,
        },
        {
          id: "coding-agent:reprice-long-context-call-costs",
          kind: "data",
          mode: "background",
          needsOldWritersGone: true,
        },
      ]);
      expect(steps.every(({ description }) => description.length > 0)).toBe(true);
    });

    /** @scenario "The upgrade declares a background refold of the session and session events lanes" */
    it("replay the session and session events lanes from the start, then once more from the cursor", async () => {
      const replayer = recordingReplayer();
      const [sessions, calls] = longContextCostReplaySteps({ replayer });

      await runStep({ step: sessions! });
      await runStep({ step: calls! });

      expect(CODING_AGENT_SESSION_PROJECTION_NAME).toBe("codingAgentSession");
      expect(CODING_AGENT_SESSION_EVENTS_PROJECTION_NAME).toBe("codingAgentSessionEvents");
      expect(replayer.calls).toEqual([
        { lane: CODING_AGENT_SESSION_PROJECTION_NAME, since: PROJECTION_REPLAY_FROM_START },
        { lane: CODING_AGENT_SESSION_PROJECTION_NAME, since: "2026-12-04T10:01:00Z" },
        { lane: CODING_AGENT_SESSION_EVENTS_PROJECTION_NAME, since: PROJECTION_REPLAY_FROM_START },
        { lane: CODING_AGENT_SESSION_EVENTS_PROJECTION_NAME, since: "2026-12-04T10:03:00Z" },
      ]);
    });
  });

  describe("when a step runs a second time", () => {
    /** @scenario "Running the refold twice leaves the same cost" */
    it("resumes from the cursor the first run completed through", async () => {
      const replayer = recordingReplayer();
      const [sessions] = longContextCostReplaySteps({ replayer });

      const first = await runStep({ step: sessions! });
      await runStep({ step: sessions!, resumeFrom: first.report });

      expect(first.report).toMatchObject({ replayedThrough: "2026-12-04T10:02:00Z" });
      expect(replayer.calls.slice(2).map(({ since }) => since)).toEqual([
        "2026-12-04T10:02:00Z",
        "2026-12-04T10:03:00Z",
      ]);
    });
  });

  describe("when a step runs as a dry run", () => {
    /** @scenario "A dry run of the refold saves nothing" */
    it("saves no checkpoint and runs no trailing pass", async () => {
      const replayer = recordingReplayer();
      const [sessions] = longContextCostReplaySteps({ replayer });

      const { saved } = await runStep({ step: sessions!, dryRun: true });

      expect(saved).toEqual([]);
      expect(replayer.calls).toHaveLength(1);
    });
  });
});
