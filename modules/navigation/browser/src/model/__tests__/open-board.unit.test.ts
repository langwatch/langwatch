/**
 * Which board an address opens, and where an area's board address the member may not open goes:
 * the chrome is in the address (ADR-003, Revisions R4).
 * @see modules/dashboard/specs/dashboards-v4.feature
 */

import { AREA_BOARD_BASES, areaBoardPath } from "@langwatch/analytics-client";
import { CODING_AGENTS_PATH } from "@langwatch/user-contract";
import { describe, expect, it } from "vitest";

import { areaBoardFallbackPath, isOrganizationCuratedPath, openBoardIdAt } from "../open-board.ts";
import type { ProductId } from "../products.ts";

describe("openBoardIdAt", () => {
  it.each([
    { pathname: "/dashboards/board_1", id: "board_1" },
    { pathname: "/dashboards/board_1/", id: "board_1" },
    { pathname: "/shop/dashboards/board_1", id: "board_1" },
    { pathname: "/coding-agents/dashboards/board_1", id: "board_1" },
    { pathname: "/gateway/dashboards/board_1", id: "board_1" },
    { pathname: "/governance/dashboards/board%201", id: "board 1" },
  ])("reads the board id of $pathname", ({ pathname, id }) => {
    expect(openBoardIdAt(pathname)).toBe(id);
  });

  it.each([
    "/dashboards",
    "/dashboards/templates",
    "/dashboards/new",
    "/shop/dashboards/new",
    "/dashboards/curated/release",
    "/shop/dashboards",
    "/shop/dashboards/templates",
    "/shop/dashboards/curated/release",
    "/shop/traces/abc",
    "/gateway/virtual-keys",
    "/gateway/dashboards",
    "/gateway/dashboards/board_1/edit",
    "/coding-agents/sessions",
  ])("names no board at %s", (pathname) => {
    expect(openBoardIdAt(pathname)).toBeNull();
  });
});

describe("isOrganizationCuratedPath", () => {
  it("knows a From LangWatch board at the organization level from one in a project", () => {
    expect(isOrganizationCuratedPath("/dashboards/curated/release")).toBe(true);
    expect(isOrganizationCuratedPath("/shop/dashboards/curated/release")).toBe(false);
  });
});

describe("areaBoardFallbackPath", () => {
  const every: ProductId[] = ["dashboards", "me", "llm-ops", "gateway", "governance"];
  const fallback = (pathname: string, reachableProducts: readonly ProductId[]) =>
    areaBoardFallbackPath({ pathname, search: "?range=7d", reachableProducts });

  /** @scenario "An area address for an area I may not open falls back to the board's own address" */
  it.each([
    { pathname: "/gateway/dashboards/board_1", closed: "gateway" },
    { pathname: "/governance/dashboards/board_1", closed: "governance" },
    { pathname: "/coding-agents/dashboards/board_1", closed: "me" },
  ])("sends $pathname to the board's own address when $closed is closed", (area) => {
    const reachable = every.filter((product) => product !== area.closed);

    expect(fallback(area.pathname, reachable)).toBe("/dashboards/board_1?range=7d");
  });

  it.each([
    "/gateway/dashboards/board_1",
    "/dashboards/board_1",
    "/shop/dashboards/board_1",
    "/gateway/virtual-keys",
  ])("leaves %s where it is when the area opens, or it is no area's board", (pathname) => {
    expect(fallback(pathname, every)).toBeNull();
  });

  it("never sends the Dashboards area's own address anywhere", () => {
    expect(fallback("/dashboards/board_1", [])).toBeNull();
  });
});

describe("the area addresses analytics builds", () => {
  it("puts Coding agents boards under the Coding agents address", () => {
    expect(AREA_BOARD_BASES.me.startsWith(`${CODING_AGENTS_PATH}/`)).toBe(true);
  });

  it.each([
    { area: "dashboards", projectSlug: void 0 },
    { area: "me", projectSlug: void 0 },
    { area: "gateway", projectSlug: void 0 },
    { area: "governance", projectSlug: void 0 },
    { area: "llm-ops", projectSlug: "shop" },
  ] as const)("reads back the board of the $area address", ({ area, projectSlug }) => {
    const pathname = areaBoardPath({ area, dashboardId: "board 1", projectSlug });

    expect(openBoardIdAt(pathname)).toBe("board 1");
  });
});
