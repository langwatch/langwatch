/**
 * @vitest-environment jsdom
 * The board header's scope control offers only the scopes the board's home allows: Project in
 * LLM Ops alone, so a board elsewhere, an older Project board in a personal project among them,
 * is never offered Project.
 * @see modules/dashboard/specs/dashboards-organization-area.feature
 */
import type { DashboardHomeProduct, DashboardScope } from "@langwatch/dashboard-contract";
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { cleanup, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";

import { SCOPE_LABEL } from "../../../model/board-scope.ts";
import { BoardScopeControl } from "../board-scope-control.tsx";

afterEach(cleanup);

async function openChoices({
  scope,
  homeProduct,
}: {
  scope: DashboardScope;
  homeProduct: DashboardHomeProduct;
}) {
  renderWithDesignSystem(
    <BoardScopeControl
      scope={scope}
      homeProduct={homeProduct}
      lock="none"
      names={{ project: "Personal workspace", organization: "Acme" }}
      onPick={vi.fn()}
    />,
  );
  const user = userEvent.setup({ pointerEventsCheck: 0 });
  await user.click(screen.getByRole("button", { name: `Scope: ${SCOPE_LABEL[scope]}` }));
  const offered = await screen.findAllByRole("menuitemradio");
  return offered.map((choice) => choice.getAttribute("aria-label"));
}

describe("given the board header's scope control", () => {
  describe("when the board is homed in LLM Ops", () => {
    /** @scenario "A board homed outside LLM Ops offers no Project scope" */
    it("offers Only me, Project and Organization", async () => {
      expect(await openChoices({ scope: "PROJECT", homeProduct: "llm-ops" })).toEqual([
        "Only me",
        "Project",
        "Organization",
      ]);
    });
  });

  describe("when the board is homed outside LLM Ops", () => {
    /** @scenario "A board homed outside LLM Ops offers no Project scope" */
    it("offers Only me and Organization for an Organization board in Gateway", async () => {
      expect(await openChoices({ scope: "ORGANIZATION", homeProduct: "gateway" })).toEqual([
        "Only me",
        "Organization",
      ]);
    });

    /** @scenario "A board homed outside LLM Ops offers no Project scope" */
    it("keeps an older Project board in a personal project at Project, offering none", async () => {
      expect(await openChoices({ scope: "PROJECT", homeProduct: "me" })).toEqual([
        "Only me",
        "Organization",
      ]);
      expect(screen.getByRole("button", { name: "Scope: Project" })).toHaveTextContent("Project");
    });
  });
});
