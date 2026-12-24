/**
 * @vitest-environment jsdom
 * When a card on the templates finder offers "Add to this project": once the project's boards are
 * known, and only to a member who may add dashboards there.
 * @see modules/dashboard/specs/dashboards-v2.feature
 */

import { UiProcedureRefusal } from "@langwatch/browser/testing-transport";
import { cleanup, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { ANALYTICS_MEMBER_PERMISSIONS, StubAnalyticsHost } from "../../../testing.tsx";
import { finderPool } from "../model/template-library.ts";
import TemplatesLibraryScreen from "../ui/sections/templates-library.screen.tsx";
import { HOME_BOARD, NO_PROCEDURES, renderDashboards } from "./render-dashboards.test-helpers.tsx";

const POOL = finderPool({});
const TEMPLATE = POOL[0]!.board;
/** The project's one board, made from the first template. */
const ADDED_BOARD = {
  ...HOME_BOARD,
  id: "board-9",
  name: TEMPLATE.name,
  description: null,
  createdById: "user-1",
  isStarred: false,
  updatedAt: "2026-01-01T00:00:00.000Z",
};
const ADD = / to this project$/;
const LIMIT = /^Your role cannot add templates here: ask an admin of Test Project/;

function openLibrary({
  boards,
  permissions,
}: {
  /** How the list of boards answers. */
  boards: () => Promise<unknown>;
  permissions?: readonly string[];
}) {
  const host = new StubAnalyticsHost({ flags: { release_dashboards: true }, permissions });
  renderDashboards({
    element: <TemplatesLibraryScreen />,
    host,
    answer: (call) => (call.path === "boards.getAll" ? boards() : NO_PROCEDURES(call)),
  });
}

const templateCard = () => within(screen.getByRole("article", { name: TEMPLATE.name }));

afterEach(cleanup);

describe("adding from the templates finder", () => {
  describe("given the project's boards have not loaded", () => {
    /** @scenario "Template card: Add waits until the project's boards are known" */
    it("offers no Add yet, then Added for a template the project has", async () => {
      let answer: (boards: unknown) => void = () => void 0;
      const list = new Promise<unknown>((resolve) => {
        answer = resolve;
      });
      openLibrary({ boards: () => list });

      expect(screen.getAllByRole("article")).toHaveLength(POOL.length);
      expect(screen.queryAllByRole("button", { name: ADD })).toEqual([]);

      answer([ADDED_BOARD]);

      expect(await templateCard().findByRole("link", { name: /is added/ })).toBeVisible();
      expect(templateCard().queryByRole("button", { name: ADD })).toBeNull();
      expect(screen.getAllByRole("button", { name: ADD })).toHaveLength(POOL.length - 1);
    });
  });

  describe("given the project's boards fail to load", () => {
    /** @scenario "Template card: Add is offered when the project's boards fail to load" */
    it("offers Add on every card once the list has failed", async () => {
      // A refusal the query layer does not retry, so the list has failed at once.
      const refusal = new UiProcedureRefusal("forbidden", 403);
      openLibrary({ boards: () => Promise.reject(refusal) });

      expect(await screen.findAllByRole("button", { name: ADD })).toHaveLength(POOL.length);
    });
  });

  describe("given a member who may not add dashboards to the project", () => {
    /** @scenario "Templates library: a member who may not add dashboards is told so once" */
    it.each(["analytics:create", "analytics:update"])(
      "offers no Add without %s, says why once, and still links to an added board",
      async (missing) => {
        openLibrary({
          boards: () => Promise.resolve([ADDED_BOARD]),
          permissions: ANALYTICS_MEMBER_PERMISSIONS.filter((held) => held !== missing),
        });

        const added = await templateCard().findByRole("link", { name: /is added/ });
        expect(added).toHaveAttribute("href", "/test-project/dashboards/board-9");
        expect(screen.queryAllByRole("button", { name: ADD })).toEqual([]);
        expect(screen.getAllByText(LIMIT)).toHaveLength(1);
      },
    );
  });

  describe("given a member who may add dashboards to the project", () => {
    /** @scenario "Templates library: a member who may not add dashboards is told so once" */
    it("offers Add and says nothing of a limit", async () => {
      openLibrary({ boards: () => Promise.resolve([]) });

      expect(await templateCard().findByRole("button", { name: ADD })).toBeEnabled();
      expect(screen.queryByText(LIMIT)).toBeNull();
    });
  });
});
