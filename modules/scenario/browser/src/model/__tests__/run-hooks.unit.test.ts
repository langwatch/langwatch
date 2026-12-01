/**
 * @see modules/scenario/specs/scenario-run-hooks.feature
 */
import { ScenarioRunStatus } from "@langwatch/scenario-contract";
import { describe, expect, it } from "vitest";

import { runHooksViewOf } from "../run-hooks.ts";

describe("runHooksViewOf()", () => {
  describe("given a finished run that recorded no hooks and has no known target type", () => {
    /** @scenario 'A run with no known target type offers no "Rerun and keep data" and is not marked "No hooks"' */
    it("is not marked No hooks", () => {
      const view = runHooksViewOf({
        metadata: { langwatch: { targetReferenceId: "agent_1" } },
        status: ScenarioRunStatus.SUCCESS,
      });

      expect(view.noHooks).toBe(false);
    });
  });

  describe("given a setup that returned a state and no changes", () => {
    /** @scenario "A setup that returns no changes shows its state and a hint to return changes" */
    it("asks for changes", () => {
      const view = runHooksViewOf({
        metadata: {
          langwatch: {
            targetReferenceId: "agent_shop",
            targetType: "connected",
            hooks: { setup: { status: "ok", durationMs: 1, state: { accountId: "acct_42" } } },
          },
        },
        status: ScenarioRunStatus.SUCCESS,
      });

      expect(view.asksForChanges).toBe(true);
    });
  });

  describe("given a setup that returned changes, even an empty list", () => {
    /** @scenario "The run shows what setup changed, with the handoff state collapsed" */
    it("does not ask for changes", () => {
      for (const changes of [["Created account acct_42"], []]) {
        const view = runHooksViewOf({
          metadata: {
            langwatch: {
              targetReferenceId: "agent_shop",
              targetType: "connected",
              hooks: {
                setup: { status: "ok", durationMs: 1, state: { accountId: "acct_42" }, changes },
              },
            },
          },
          status: ScenarioRunStatus.SUCCESS,
        });

        expect(view.asksForChanges).toBe(false);
      }
    });
  });

  describe("given a run whose call block reported changes on a turn", () => {
    /** @scenario "A call block's changes show under their turn" */
    it("reads them as the changes of the turn numbered from one", () => {
      const view = runHooksViewOf({
        metadata: {
          langwatch: {
            targetReferenceId: "agent_shop",
            targetType: "connector",
            hooks: { calls: [{ turn: 1, changes: ["Refunded order ord_7"] }] },
          },
        },
        status: ScenarioRunStatus.SUCCESS,
      });

      expect(view.changesOfTurn(2)).toEqual(["Refunded order ord_7"]);
      expect(view.changesOfTurn(1)).toEqual([]);
    });
  });
});
