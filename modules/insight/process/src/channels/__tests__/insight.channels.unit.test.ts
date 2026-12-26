/**
 * @vitest-environment node
 * How the live tier answers Langy's refusal of a post: a turn in progress is insight's busy
 * refusal, no team turn is the team turn unavailable; any other error is answered unchanged.
 * @see modules/insight/specs/insight-feed-card-actions.feature
 */

import {
  InsightLangyBusyError,
  InsightNotFoundError,
  InsightTeamTurnUnavailableError,
} from "@langwatch/insight-contract";
import { LangyTurnInProgressError } from "@langwatch/langy-contract";
import { describe, expect, it } from "vitest";

import { insightLangyPostRefusalOf } from "../insight.channels.ts";

describe("insightLangyPostRefusalOf", () => {
  describe("given Langy refuses because a turn is in progress", () => {
    /** @scenario "Langy's turn-in-progress refusal reads as insight's busy refusal" */
    it("answers insight_langy_busy with status 409", () => {
      const refusal = insightLangyPostRefusalOf({ error: new LangyTurnInProgressError() });

      expect(refusal).toBeInstanceOf(InsightLangyBusyError);
      expect(refusal).toMatchObject({ code: "insight_langy_busy", httpStatus: 409 });
    });

    it("answers busy for that code after it crossed a transport as a plain object", () => {
      expect(
        insightLangyPostRefusalOf({ error: { code: "langy_turn_in_progress" } }),
      ).toBeInstanceOf(InsightLangyBusyError);
    });
  });

  describe("given Langy refuses because the team's turn is unavailable", () => {
    it("answers insight_team_turn_unavailable with status 403", () => {
      const refusal = insightLangyPostRefusalOf({
        error: { code: "langy_unattended_team_unavailable" },
      });

      expect(refusal).toBeInstanceOf(InsightTeamTurnUnavailableError);
      expect(refusal).toMatchObject({ code: "insight_team_turn_unavailable", httpStatus: 403 });
    });
  });

  describe("given any other error", () => {
    it.each([
      ["a refusal with another code", new InsightNotFoundError("insight_1")],
      ["a plain error", new Error("socket hang up")],
      ["a thrown string", "boom"],
    ])("answers %s unchanged", (_what, error) => {
      expect(insightLangyPostRefusalOf({ error })).toBe(error);
    });
  });
});
