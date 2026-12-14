/**
 * @see modules/scenario/specs/scenario-grading-reader.feature
 * @see specs/scenarios/judge-reads-own-run-trace.feature (the judge reads through the same rule)
 */

import type { Protections } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { turnSafeTraceProtections } from "../turn-safe-trace-view.rules.ts";

const visible = { canSee: true, restrictVisibleTo: null };

function viewWith(categories: Partial<NonNullable<Protections["contentCategories"]>>): Protections {
  return {
    canSeeCosts: true,
    canSeeCapturedInput: true,
    canSeeCapturedOutput: true,
    contentCategories: {
      input: visible,
      output: visible,
      system: visible,
      tools: visible,
      ...categories,
    },
  };
}

describe("turnSafeTraceProtections", () => {
  describe("when the view shows system and tool turns", () => {
    /** @scenario "Grading never sees system or tool turns the reporter's view hides" */
    it("passes the view through unchanged", () => {
      const view = viewWith({});

      expect(turnSafeTraceProtections(view)).toBe(view);
    });
  });

  describe("when the view hides system turns", () => {
    /** @scenario "Grading never sees system or tool turns the reporter's view hides" */
    it("hides input and output under the system rule's audience", () => {
      const view = viewWith({ system: { canSee: false, restrictVisibleTo: "Admins" } });

      expect(turnSafeTraceProtections(view)).toEqual({
        ...view,
        canSeeCapturedInput: false,
        canSeeCapturedOutput: false,
        capturedInputVisibleTo: "Admins",
        capturedOutputVisibleTo: "Admins",
        contentCategories: {
          ...view.contentCategories,
          input: { canSee: false, restrictVisibleTo: "Admins" },
          output: { canSee: false, restrictVisibleTo: "Admins" },
        },
      });
    });
  });

  describe("when the view hides tool turns and output already has its own rule", () => {
    it("hides input and keeps output's own audience", () => {
      const output = { canSee: false, restrictVisibleTo: "Owners" };
      const view = viewWith({ tools: { canSee: false, restrictVisibleTo: "Admins" }, output });

      expect(turnSafeTraceProtections(view).contentCategories).toMatchObject({
        input: { canSee: false, restrictVisibleTo: "Admins" },
        output,
      });
    });
  });

  describe("when the project drops tool content", () => {
    /** @scenario "A dropped system or tool category hides the conversation from every grading reader" */
    it("hides input and output even for a reader who sees everything else", () => {
      const view = viewWith({ tools: { canSee: false, restrictVisibleTo: null } });

      expect(turnSafeTraceProtections(view)).toEqual({
        ...view,
        canSeeCapturedInput: false,
        canSeeCapturedOutput: false,
        capturedInputVisibleTo: null,
        capturedOutputVisibleTo: null,
        contentCategories: {
          ...view.contentCategories,
          input: { canSee: false, restrictVisibleTo: null },
          output: { canSee: false, restrictVisibleTo: null },
        },
      });
    });
  });

  describe("when the view names no categories", () => {
    it("hides input and output, failing closed", () => {
      const view: Protections = {
        canSeeCosts: false,
        canSeeCapturedInput: true,
        canSeeCapturedOutput: true,
      };

      expect(turnSafeTraceProtections(view)).toEqual({
        ...view,
        canSeeCapturedInput: false,
        canSeeCapturedOutput: false,
      });
    });
  });

  describe("given the Admin view the scenario judge reads with", () => {
    const seen = { canSee: true, restrictVisibleTo: "Admins" };
    const adminView = (turns: { system: boolean; tools: boolean }): Protections => {
      const turn = (canSee: boolean) =>
        canSee ? seen : { canSee: false, restrictVisibleTo: "g-1" };
      return {
        canSeeCapturedInput: true,
        canSeeCapturedOutput: true,
        contentCategories: {
          input: seen,
          output: seen,
          system: turn(turns.system),
          tools: turn(turns.tools),
        },
      };
    };

    /** @scenario "The judge of an http run reads its own trace with restricted content visible" */
    it("passes it through unchanged while Admins may see system and tool turns", () => {
      const admin = adminView({ system: true, tools: true });

      expect(turnSafeTraceProtections(admin)).toBe(admin);
    });

    describe.each([
      { hidden: "system", turns: { system: false, tools: true } },
      { hidden: "tools", turns: { system: true, tools: false } },
    ])("when Admins may not see $hidden turns", ({ turns }) => {
      /** @scenario "Hidden system or tool turns hide the judge's whole conversation" */
      it("hides input and output whole, naming who may see them", () => {
        const view = turnSafeTraceProtections(adminView(turns));

        expect(view).toMatchObject({
          canSeeCapturedInput: false,
          canSeeCapturedOutput: false,
          capturedInputVisibleTo: "g-1",
          capturedOutputVisibleTo: "g-1",
          contentCategories: {
            input: { canSee: false, restrictVisibleTo: "g-1" },
            output: { canSee: false, restrictVisibleTo: "g-1" },
          },
        });
      });
    });
  });
});
