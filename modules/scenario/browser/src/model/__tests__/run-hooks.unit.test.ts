/**
 * @see modules/scenario/specs/scenario-run-hooks.feature
 */
import { ScenarioRunStatus } from "@langwatch/scenario-contract";
import { describe, expect, it } from "vitest";

import { createdEntitiesOf, runHooksViewOf, teardownSummaryOf } from "../run-hooks.ts";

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
