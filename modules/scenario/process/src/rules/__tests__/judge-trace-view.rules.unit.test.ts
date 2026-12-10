/**
 * @see specs/scenarios/judge-reads-own-run-trace.feature
 */
import type { Protections } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { judgeTraceProtections } from "../judge-trace-view.rules.ts";

const SEEN = { canSee: true, restrictVisibleTo: "Admins" };

function adminView(turns: { system: boolean; tools: boolean }): Protections {
  const turn = (canSee: boolean) => (canSee ? SEEN : { canSee: false, restrictVisibleTo: "g-1" });
  return {
    canSeeCapturedInput: true,
    canSeeCapturedOutput: true,
    contentCategories: {
      input: SEEN,
      output: SEEN,
      system: turn(turns.system),
      tools: turn(turns.tools),
    },
  };
}

describe("judgeTraceProtections", () => {
  describe("given system and tool turns the Admins may see", () => {
    /** @scenario "The judge of an http run reads its own trace with restricted content visible" */
    it("passes the Admin view through unchanged", () => {
      const admin = adminView({ system: true, tools: true });

      expect(judgeTraceProtections(admin)).toEqual(admin);
    });
  });

  describe.each([
    { hidden: "system", turns: { system: false, tools: true } },
    { hidden: "tools", turns: { system: true, tools: false } },
  ])("given $hidden turns the Admins may not see", ({ turns }) => {
    /** @scenario "Hidden system or tool turns hide the judge's whole conversation" */
    it("hides input and output whole, naming who may see them", () => {
      const view = judgeTraceProtections(adminView(turns));

      expect(view.canSeeCapturedInput).toBe(false);
      expect(view.canSeeCapturedOutput).toBe(false);
      expect(view.contentCategories?.input).toEqual({ canSee: false, restrictVisibleTo: "g-1" });
      expect(view.contentCategories?.output).toEqual({ canSee: false, restrictVisibleTo: "g-1" });
    });
  });

  describe("given a view without per-category visibility", () => {
    it("hides input and output, failing closed", () => {
      const view = judgeTraceProtections({ canSeeCapturedInput: true, canSeeCapturedOutput: true });

      expect(view.canSeeCapturedInput).toBe(false);
      expect(view.canSeeCapturedOutput).toBe(false);
    });
  });
});
