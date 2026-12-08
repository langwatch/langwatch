/** A board's home product rules. Spec: dashboards-organization-area.feature (Create, Move). */
import { describe, expect, it } from "vitest";

import {
  DASHBOARD_HOME_PRODUCTS,
  DASHBOARD_SCOPES,
  dashboardScopeAfterMove,
  homeAllowsScope,
  homeProductIn,
  MY_DASHBOARD_NAME,
  newDashboardScope,
  type DashboardScope,
} from "../index.ts";

const AUTHOR = { userId: "author" };
const TEAMMATE = { userId: "teammate" };
const OUTSIDE_LLM_OPS = DASHBOARD_HOME_PRODUCTS.filter((home) => home !== "llm-ops");

const board = (scope: DashboardScope) => ({ scope, createdById: AUTHOR.userId });

describe("a board's home product", () => {
  describe("when a scope is asked of a home", () => {
    /** @scenario "A board outside LLM Ops cannot be Project" */
    it("allows every scope in LLM Ops", () => {
      expect(
        DASHBOARD_SCOPES.map((scope) => homeAllowsScope({ homeProduct: "llm-ops", scope })),
      ).toEqual([true, true, true]);
    });

    /** @scenario "A board outside LLM Ops cannot be Project" */
    it("allows Only me and Organization, and never Project, in every other product", () => {
      for (const homeProduct of OUTSIDE_LLM_OPS) {
        expect(
          DASHBOARD_SCOPES.map((scope) => [scope, homeAllowsScope({ homeProduct, scope })]),
        ).toEqual([
          ["PRIVATE", true],
          ["PROJECT", false],
          ["ORGANIZATION", true],
        ]);
      }
    });
  });

  describe("when a board moves", () => {
    /** @scenario "Only the author can move a Project board out of LLM Ops" */
    it("makes its author's Project board Only me outside LLM Ops", () => {
      for (const homeProduct of OUTSIDE_LLM_OPS) {
        expect(
          dashboardScopeAfterMove({ board: board("PROJECT"), viewer: AUTHOR, homeProduct }),
        ).toBe("PRIVATE");
      }
    });

    /** @scenario "Only the author can move a Project board out of LLM Ops" */
    it("leaves anyone else's move of a Project board out of LLM Ops to its author", () => {
      const moved = (createdById: string | null) =>
        dashboardScopeAfterMove({
          board: { scope: "PROJECT", createdById },
          viewer: TEAMMATE,
          homeProduct: "gateway",
        });

      expect([moved(AUTHOR.userId), moved(null)]).toEqual(["author-only", "author-only"]);
    });

    /** @scenario "Moving a board changes its home only" */
    it("keeps every other scope, and a Project board within LLM Ops", () => {
      const after = (scope: DashboardScope, homeProduct: "llm-ops" | "governance") =>
        dashboardScopeAfterMove({ board: board(scope), viewer: TEAMMATE, homeProduct });

      expect([
        after("PRIVATE", "governance"),
        after("ORGANIZATION", "governance"),
        after("ORGANIZATION", "llm-ops"),
        after("PRIVATE", "llm-ops"),
        after("PROJECT", "llm-ops"),
      ]).toEqual(["PRIVATE", "ORGANIZATION", "ORGANIZATION", "PRIVATE", "PROJECT"]);
    });
  });

  describe("when a board is stored in a personal project", () => {
    /** @scenario "A board stored in my personal project is a Coding agents board" */
    it("is homed in Coding agents, whatever home it names, and elsewhere keeps its own", () => {
      expect(
        DASHBOARD_HOME_PRODUCTS.map((homeProduct) =>
          homeProductIn({ homeProduct, isPersonalProject: true }),
        ),
      ).toEqual(["me", "me", "me", "me"]);
      expect(
        DASHBOARD_HOME_PRODUCTS.map((homeProduct) =>
          homeProductIn({ homeProduct, isPersonalProject: false }),
        ),
      ).toEqual([...DASHBOARD_HOME_PRODUCTS]);
    });

    /** @scenario "A new board in my personal project starts at Only me and never offers Project" */
    it("starts at Only me, whatever its name, and never at Project", () => {
      const made = (name: string) =>
        newDashboardScope({ name, createdById: AUTHOR.userId, isPersonalProject: true });

      expect([made("Latency"), made(MY_DASHBOARD_NAME)]).toEqual(["PRIVATE", "PRIVATE"]);
      expect(
        homeAllowsScope({
          homeProduct: homeProductIn({ homeProduct: "llm-ops", isPersonalProject: true }),
          scope: "PROJECT",
        }),
      ).toBe(false);
    });
  });
});
