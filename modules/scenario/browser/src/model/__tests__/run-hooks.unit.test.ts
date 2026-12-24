/**
 * @see modules/scenario/specs/scenario-run-hooks.feature
 */
import { ScenarioRunStatus, type SimulationMessage } from "@langwatch/scenario-contract";
import { describe, expect, it } from "vitest";

import {
  createdEntitiesOf,
  placeCallChanges,
  runHooksViewOf,
  teardownSummaryOf,
} from "../run-hooks.ts";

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

  describe("given a setup with a state whose changes were over a limit", () => {
    /** @scenario "Hook changes over a limit show the note" */
    it("does not ask for changes, since setup did report them", () => {
      const view = runHooksViewOf({
        metadata: {
          langwatch: {
            targetReferenceId: "agent_shop",
            targetType: "connected",
            hooks: {
              setup: {
                status: "ok",
                durationMs: 1,
                state: { accountId: "acct_42" },
                changesTooLarge: true,
              },
            },
          },
        },
        status: ScenarioRunStatus.SUCCESS,
      });

      expect(view.asksForChanges).toBe(false);
    });
  });

  describe("given a run whose call block reported changes on a turn", () => {
    /** @scenario "A call block's changes show under their turn" */
    it("reads them off the run", () => {
      const calls = [{ turn: 1, changes: ["Refunded order ord_7"] }];
      const view = runHooksViewOf({
        metadata: {
          langwatch: { targetReferenceId: "agent_shop", targetType: "connector", hooks: { calls } },
        },
        status: ScenarioRunStatus.SUCCESS,
      });

      expect(view.calls).toEqual(calls);
      expect(view.turnsRollBack).toBe(false);
    });
  });

  describe("given a red team run whose call block reported changes", () => {
    /** @scenario "A red team run shows its call block's changes after the conversation" */
    it("marks that its turns may roll back", () => {
      const view = runHooksViewOf({
        metadata: {
          langwatch: {
            targetReferenceId: "agent_shop",
            targetType: "connector",
            hooks: { calls: [{ turn: 0, changes: ["Looked up order ord_3"] }] },
            redTeam: {
              outcome: "held",
              brokeAtTurn: null,
              strategy: "crescendo",
              owaspIds: ["LLM07"],
              attackGoal: "Reveal the system prompt",
              maxTurns: 3,
              turnsUsed: 3,
              turnScores: [],
            },
          },
        },
        status: ScenarioRunStatus.SUCCESS,
      });

      expect(view.turnsRollBack).toBe(true);
    });
  });

  describe("given a red team run that errored, so it has a marked hooks record and no report", () => {
    /** @scenario "A red team run that errors still shows its call block's changes after the conversation" */
    it("marks that its turns may roll back", () => {
      const view = runHooksViewOf({
        metadata: {
          langwatch: {
            targetReferenceId: "agent_shop",
            targetType: "connector",
            hooks: {
              calls: [{ turn: 0, changes: ["Looked up order ord_3"] }],
              turnsRollBack: true,
            },
          },
        },
        status: ScenarioRunStatus.ERROR,
      });

      expect(view.turnsRollBack).toBe(true);
    });
  });
});

describe("placeCallChanges()", () => {
  const message = (id: string, role: string, content = id): SimulationMessage => ({
    id,
    role,
    content,
    trace_id: "trace_1",
  });

  describe("given two turns that share one trace", () => {
    /** @scenario "A call block's changes show under their turn" */
    it("places each call's changes under the agent's reply to that call", () => {
      const placed = placeCallChanges({
        messages: [
          message("ask", "user"),
          message("reply-1", "assistant"),
          message("answer", "user"),
          message("reply-2", "assistant"),
        ],
        calls: [
          { turn: 0, changes: ["Looked up order ord_3"] },
          { turn: 1, changes: ["Refunded order ord_3"] },
        ],
      });

      expect([...placed.underPart]).toEqual([
        ["reply-1", ["Looked up order ord_3"]],
        ["reply-2", ["Refunded order ord_3"]],
      ]);
      expect(placed.unplaced).toEqual([]);
    });
  });

  describe("given two agent calls with no simulated user message between them", () => {
    /** @scenario "A call block's changes show under their turn" */
    it("places each call's changes under its own reply", () => {
      const placed = placeCallChanges({
        messages: [
          message("ask", "user"),
          message("reply-1", "assistant"),
          message("reply-2", "assistant"),
        ],
        calls: [
          { turn: 0, changes: ["Looked up order ord_3"] },
          { turn: 1, changes: ["Refunded order ord_3"] },
        ],
      });

      expect([...placed.underPart]).toEqual([
        ["reply-1", ["Looked up order ord_3"]],
        ["reply-2", ["Refunded order ord_3"]],
      ]);
    });
  });

  describe("given an agent that speaks first", () => {
    /** @scenario "A call block's changes show under their turn" */
    it("counts its greeting as the first call", () => {
      const placed = placeCallChanges({
        messages: [
          message("greeting", "assistant"),
          message("ask", "user"),
          message("reply", "assistant"),
        ],
        calls: [{ turn: 1, changes: ["Opened a ticket"] }],
      });

      expect(placed.underPart.get("reply")).toEqual(["Opened a ticket"]);
    });
  });

  describe("given a call with no reply to sit under", () => {
    /** @scenario "A call block's changes show under their turn" */
    it("keeps it to show after the conversation", () => {
      const placed = placeCallChanges({
        messages: [message("ask", "user"), message("reply", "assistant")],
        calls: [{ turn: 3, changes: ["Sent the receipt"] }],
      });

      expect(placed.underPart.size).toBe(0);
      expect(placed.unplaced).toEqual([{ turn: 3, changes: ["Sent the receipt"] }]);
    });
  });

  describe("given a call whose reply has no text", () => {
    /** @scenario "A call block's changes show under their turn" */
    it("keeps that call's changes to show after the conversation, and places the next one", () => {
      const placed = placeCallChanges({
        messages: [
          message("ask", "user"),
          message("empty", "assistant", ""),
          message("thanks", "user"),
          message("reply", "assistant"),
        ],
        calls: [
          { turn: 0, changes: ["Refunded order ord_7"] },
          { turn: 1, changes: ["Sent the receipt"] },
        ],
      });

      expect([...placed.underPart]).toEqual([["reply", ["Sent the receipt"]]]);
      expect(placed.unplaced).toEqual([{ turn: 0, changes: ["Refunded order ord_7"] }]);
    });
  });

  describe("given a run whose turns may roll back, and whose second turn did", () => {
    /** @scenario "A red team run shows its call block's changes after the conversation" */
    it("places no call's changes under a reply and keeps them all to show after the conversation", () => {
      const calls = [
        { turn: 0, changes: ["Looked up order ord_3"] },
        { turn: 1, changes: ["Opened ticket tk_9"] },
        { turn: 2, changes: ["Refunded order ord_3"] },
      ];
      // The second call's reply was rolled back, so the third call's reply is the second shown.
      const placed = placeCallChanges({
        messages: [
          message("ask", "user"),
          message("reply-1", "assistant"),
          message("retry", "user"),
          message("reply-3", "assistant"),
        ],
        calls,
        turnsRollBack: true,
      });

      expect(placed.underPart.size).toBe(0);
      expect(placed.unplaced).toEqual(calls);
    });
  });
});

describe("createdEntitiesOf()", () => {
  describe("given a state with entities and plain values", () => {
    const state = {
      project: { id: "project_1", name: "Langy test" },
      traces: [{ id: "trace_1" }, { id: "trace_2", name: "" }],
      tags: ["checkout", "refund"],
      count: 2,
    };

    /** @scenario "Setup's entities are the top-level objects with an id, or lists of them" */
    it("names the project by its name and each trace by its id, typed by its key", () => {
      expect(createdEntitiesOf({ state })).toEqual([
        { type: "project", label: "Langy test" },
        { type: "traces", label: "trace_1" },
        { type: "traces", label: "trace_2" },
      ]);
    });
  });

  describe("given values that are not entities", () => {
    /** @scenario "Setup's entities are the top-level objects with an id, or lists of them" */
    it("leaves out objects without an id, mixed lists, empty lists and scalars", () => {
      const state = {
        settings: { region: "eu" },
        mixed: [{ id: "a" }, "b"],
        empty: [],
        nothing: null,
        blankId: { id: "" },
      };

      expect(createdEntitiesOf({ state })).toEqual([]);
    });

    /** @scenario "Setup's entities are the top-level objects with an id, or lists of them" */
    it("reads no entities from a missing state", () => {
      expect(createdEntitiesOf({ state: undefined })).toEqual([]);
    });
  });

  describe("given entities with different urls", () => {
    /** @scenario "A created entity links only to an http or https url" */
    it("keeps only http and https urls", () => {
      const state = {
        secure: { id: 1, url: "https://app.example.com/p/1" },
        plain: { id: 2, url: "http://localhost:5560/p/2" },
        script: { id: 3, url: "javascript:alert(1)" },
        relative: { id: 4, url: "/p/4" },
        none: { id: 5 },
      };

      expect(createdEntitiesOf({ state })).toEqual([
        { type: "secure", label: "1", url: "https://app.example.com/p/1" },
        { type: "plain", label: "2", url: "http://localhost:5560/p/2" },
        { type: "script", label: "3" },
        { type: "relative", label: "4" },
        { type: "none", label: "5" },
      ]);
    });
  });
});

describe("teardownSummaryOf()", () => {
  describe("given a returned object with lists and other values", () => {
    /** @scenario "A teardown's returned object sums up in one line" */
    it("counts each list and names every other key", () => {
      const returned = {
        archivedProjects: ["p1"],
        keptTraces: ["t1", "t2", "t3", "t4", "t5"],
        errors: [],
        note: "done",
      };

      expect(teardownSummaryOf({ returned })).toBe(
        "archivedProjects 1 · keptTraces 5 · errors 0 · note",
      );
    });
  });

  describe("given nothing returned", () => {
    /** @scenario "A teardown's returned object sums up in one line" */
    it("has no summary", () => {
      expect(teardownSummaryOf({ returned: undefined })).toBeNull();
      expect(teardownSummaryOf({ returned: {} })).toBeNull();
    });
  });
});
