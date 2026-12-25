/**
 * @vitest-environment node
 * The editor's parse-only description of a trigger query: the plan a save would store, or the
 * one issue it would be refused for, never a throw.
 * @see specs/follow-up-actions.feature
 */
import { describe, expect, it } from "vitest";

import {
  BROKEN_QUERY,
  followUpRig,
  LIMIT_QUERY,
  PROJECT,
  rowsQuery,
  UNCONDITIONED_TRACES_QUERY,
} from "./fixtures/follow-up-actions.fixture.ts";

describe("Feature: the editor describes a query while the author types", () => {
  describe("given release_online_evaluations_editor is on", () => {
    /** @scenario "A query the planner accepts is described with its plan and selections" */
    it("answers the rows plan and the selections", async () => {
      const { queries } = followUpRig();

      const answer = await queries.describe({
        saver: { userId: "user_1" },
        projectId: PROJECT,
        query: rowsQuery("mon-1"),
        monitorId: "mon-1",
      });

      expect(answer).toMatchObject({
        valid: true,
        plan: { subject: "evaluations", shape: "rows" },
        selections: [{ text: "TraceId", alias: null }],
      });
    });

    /** @scenario "The statement's own issues pass through the description" */
    it("passes the parser's issues through", async () => {
      const { queries } = followUpRig();

      const answer = await queries.describe({
        saver: { userId: "user_1" },
        projectId: PROJECT,
        query: BROKEN_QUERY,
      });

      expect(answer).toEqual({
        valid: false,
        issues: [{ code: "SYNTAX_ERROR", message: "unexpected end", at: { line: 1, column: 38 } }],
      });
    });

    /** @scenario "A statement no trigger can match by is described with the refusal reason" */
    it("answers unsupported_limit with a plain message", async () => {
      const { queries } = followUpRig();

      const answer = await queries.describe({
        saver: { userId: "user_1" },
        projectId: PROJECT,
        query: LIMIT_QUERY,
      });

      expect(answer.valid).toBe(false);
      if (answer.valid) return;
      expect(answer.issues).toHaveLength(1);
      expect(answer.issues[0]?.code).toBe("unsupported_limit");
      expect(answer.issues[0]?.message).not.toBe("");
    });

    /** @scenario "A statement the save would refuse for its shape is described with that refusal" */
    it("answers filters_required for a traces statement with no condition", async () => {
      const { queries } = followUpRig();

      const answer = await queries.describe({
        saver: { userId: "user_1" },
        projectId: PROJECT,
        query: UNCONDITIONED_TRACES_QUERY,
      });

      expect(answer).toMatchObject({ valid: false, issues: [{ code: "filters_required" }] });
    });

    /** @scenario "A query that does not name the given monitor is described as a mismatch" */
    it("answers monitor_mismatch for a query on another evaluation", async () => {
      const { queries } = followUpRig();

      const answer = await queries.describe({
        saver: { userId: "user_1" },
        projectId: PROJECT,
        query: rowsQuery("mon-2"),
        monitorId: "mon-1",
      });

      expect(answer).toMatchObject({ valid: false, issues: [{ code: "monitor_mismatch" }] });
    });
  });

  describe("given release_online_evaluations_editor is off", () => {
    /** @scenario "A query the flag does not allow is described as unavailable" */
    it("answers unavailable without reading the statement", async () => {
      const { queries } = followUpRig({ flagOffProjects: [PROJECT] });

      const answer = await queries.describe({
        saver: { userId: "user_1" },
        projectId: PROJECT,
        query: rowsQuery("mon-1"),
      });

      expect(answer).toMatchObject({ valid: false, issues: [{ code: "unavailable" }] });
    });
  });
});
