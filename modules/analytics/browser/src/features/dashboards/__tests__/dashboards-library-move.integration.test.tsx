/**
 * @vitest-environment jsdom
 * Moving a board to another product from the organization's Dashboards library.
 * @see modules/dashboard/specs/dashboards-organization-area.feature
 */

import { resolveUiFailureCopy } from "@langwatch/browser-host/feedback";
import { UiProcedureRefusal } from "@langwatch/browser/testing-transport";
import { toaster } from "@langwatch/design-system/toaster";
import { screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { ProductDashboardsSection } from "../ui/sections/product-dashboards-section.tsx";
import { SavedDashboardsSection } from "../ui/sections/saved-dashboards-section.tsx";
import { inputsTo, renderLibrary, row, SHOP } from "./dashboards-library.test-helpers.tsx";

afterEach(() => {
  toaster.remove();
});

/** The Project-to-Only-me warning, for any product. */
const LOSES_PROJECT = /has no projects, so only you will see it until you share it\./;

/** Opens a library row's move; `inside` narrows to the library where a sidebar lists it too. */
const openMoveDialog = async ({
  user,
  name,
  inside = screen,
}: {
  user: ReturnType<typeof renderLibrary>["user"];
  name: string;
  inside?: Pick<typeof screen, "findByRole">;
}) => {
  await user.click(await inside.findByRole("button", { name: `Actions for ${name}` }));
  await user.click(await screen.findByRole("menuitem", { name: "Move to product…" }));
  return within(await screen.findByRole("dialog"));
};

describe("the Dashboards library's move", () => {
  describe("when the member moves an Organization board to another product", () => {
    const SHARED = row({
      id: "board-shared",
      name: "Shared board",
      scope: "ORGANIZATION",
      createdById: "user-1",
    });

    /** @scenario "Move an Organization board to Gateway" */
    it("moves it to the product picked, says so, and offers Open", async () => {
      const { host, calls, user } = renderLibrary({ listed: [SHARED] });

      const dialog = await openMoveDialog({ user, name: "Shared board" });
      const hint = 'Pick the product whose sidebar lists "Shared board".';
      expect(dialog.getByText(`${hint} Old links keep opening it.`)).toBeVisible();
      expect(dialog.getByRole("button", { name: "Move" })).toBeDisabled();

      await user.click(dialog.getByRole("radio", { name: /Gateway/ }));
      expect(dialog.queryByText(LOSES_PROJECT)).toBeNull();
      await user.click(dialog.getByRole("button", { name: "Move" }));

      await waitFor(() =>
        expect(inputsTo(calls, "boards.move")).toEqual([
          { projectId: SHOP.id, dashboardId: "board-shared", homeProduct: "gateway" },
        ]),
      );
      expect(await screen.findByText('Moved "Shared board" to Gateway')).toBeVisible();
      const boardRow = (await screen.findByRole("link", { name: "Shared board" })).closest("tr");
      await waitFor(() =>
        expect(within(boardRow as HTMLElement).getByText("Gateway")).toBeVisible(),
      );
      await user.click(screen.getByRole("button", { name: "Open" }));
      expect(host.navigations).toEqual(["/dashboards/board-shared"]);
    });

    /** @scenario "Move an Organization board to Gateway" */
    it("lists it in the Gateway sidebar at once and takes it out of LLM Ops", async () => {
      const { user, calls } = renderLibrary({
        listed: [SHARED],
        besides: (
          <>
            <div data-testid="Gateway sidebar">
              <ProductDashboardsSection product="gateway" />
            </div>
            <div data-testid="LLM Ops sidebar">
              <ProductDashboardsSection product="llm-ops" />
            </div>
            <SavedDashboardsSection openPath={void 0} />
          </>
        ),
      });
      const gateway = within(screen.getByTestId("Gateway sidebar"));
      const llmOps = within(screen.getByTestId("LLM Ops sidebar"));
      expect(await llmOps.findByRole("link", { name: /^Shared board/ })).toBeVisible();
      expect(gateway.queryByRole("link", { name: /^Shared board/ })).toBeNull();
      const readsBefore = calls.length;

      const library = within(await screen.findByRole("table"));
      const dialog = await openMoveDialog({ user, name: "Shared board", inside: library });
      await user.click(dialog.getByRole("radio", { name: /Gateway/ }));
      await user.click(dialog.getByRole("button", { name: "Move" }));

      expect(await gateway.findByRole("link", { name: /^Shared board/ })).toBeVisible();
      await waitFor(() => expect(llmOps.queryByRole("link", { name: /^Shared board/ })).toBeNull());
      // The Dashboards sidebar's lists carry the home, so each is asked again, not kept stale.
      const rereads = () => calls.slice(readsBefore).map((call) => call.path);
      await waitFor(() =>
        expect(rereads()).toEqual(expect.arrayContaining(["boards.getAll", "boards.listStarred"])),
      );
    });

    /** @scenario "Move an Organization board to Gateway" */
    it("keeps the dialog open and says the board was not moved when the server refuses", async () => {
      const { host, calls, user } = renderLibrary({
        listed: [SHARED],
        answers: { "boards.move": new Error("refused") },
      });

      const dialog = await openMoveDialog({ user, name: "Shared board" });
      await user.click(dialog.getByRole("radio", { name: /Gateway/ }));
      await user.click(dialog.getByRole("button", { name: "Move" }));

      await waitFor(() =>
        expect(host.failures.map((failure) => failure.fallbackTitle)).toEqual([
          "Couldn't move the dashboard",
        ]),
      );
      expect(inputsTo(calls, "boards.move")).toHaveLength(1);
      expect(screen.getByRole("dialog")).toBeVisible();
      expect(dialog.getByRole("radio", { name: /Gateway/ })).toBeChecked();
      expect(screen.queryByText('Moved "Shared board" to Gateway')).toBeNull();
      expect(host.successes).toEqual([]);
    });

    /** @scenario "Move an Organization board to Gateway" */
    it("says why the server refused the move, by the refusal's own code", async () => {
      const { host, user } = renderLibrary({
        listed: [SHARED],
        answers: { "boards.move": new UiProcedureRefusal("dashboard_scope_author_only", 403) },
      });

      const dialog = await openMoveDialog({ user, name: "Shared board" });
      await user.click(dialog.getByRole("radio", { name: /Gateway/ }));
      await user.click(dialog.getByRole("button", { name: "Move" }));

      // The host shows the registry's title for a code it knows, over the screen's fallback.
      await waitFor(() =>
        expect(host.failures.map((failure) => resolveUiFailureCopy(failure).title)).toEqual([
          "Only the person who made this dashboard can change its scope",
        ]),
      );
      expect(screen.getByRole("dialog")).toBeVisible();
      expect(dialog.getByRole("radio", { name: /Gateway/ })).toBeChecked();
      expect(screen.queryByText('Moved "Shared board" to Gateway')).toBeNull();
      expect(host.successes).toEqual([]);
    });
  });

  describe("when the member moves a Project board out of LLM Ops", () => {
    /** @scenario "Only the author can move a Project board out of LLM Ops" */
    it("warns its author that it will be Only me", async () => {
      const { user } = renderLibrary();

      const dialog = await openMoveDialog({ user, name: "Shop board" });
      await user.click(dialog.getByRole("radio", { name: /Coding agents/ }));

      expect(
        dialog.getByText(
          "Coding agents has no projects, so only you will see it until you share it.",
        ),
      ).toBeVisible();
    });

    /** @scenario "Only the author can move a Project board out of LLM Ops" */
    it("keeps another member's Project board in LLM Ops, saying only its author can move it", async () => {
      const { user } = renderLibrary({
        listed: [row({ id: "board-team", name: "Team board", createdById: "someone" })],
      });

      const dialog = await openMoveDialog({ user, name: "Team board" });

      expect(dialog.getByRole("radio", { name: /LLM Ops/ })).toBeEnabled();
      const authorOnly = "Only its author can move a Project board out of LLM Ops.";
      for (const product of [/Coding agents/, /Gateway/, /Governance/]) {
        expect(dialog.getByRole("radio", { name: product })).toBeDisabled();
      }
      expect(dialog.getByText(authorOnly)).toBeVisible();
      // The hover shows the title of the product's row, which holds the disabled radio.
      const gatewayRow = dialog.getByRole("radio", { name: /Gateway/ }).closest("[title]");
      expect(gatewayRow).toHaveAttribute("title", authorOnly);
      expect(dialog.queryByText(/shared with the organization/)).toBeNull();
      expect(dialog.getByRole("button", { name: "Move" })).toBeDisabled();
    });
  });

  describe("when the member cancels a move", () => {
    /** @scenario "Move an Organization board to Gateway" */
    it("changes nothing on Cancel", async () => {
      const { calls, user } = renderLibrary();

      const dialog = await openMoveDialog({ user, name: "Shop board" });
      await user.click(dialog.getByRole("radio", { name: /Governance/ }));
      await user.click(dialog.getByRole("button", { name: "Cancel" }));

      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(inputsTo(calls, "boards.move")).toEqual([]);
    });
  });

  describe("when the picked product is the board's current one", () => {
    /** @scenario "Move marks the current product, and is disabled on a board I cannot change" */
    it("marks it Current and keeps Move disabled while it is picked", async () => {
      const { user } = renderLibrary();

      const dialog = await openMoveDialog({ user, name: "Shop board" });
      const current = dialog.getByRole("radio", { name: /LLM Ops/ });
      expect(current).toBeChecked();
      expect(current).toHaveAccessibleName(/Current/);
      expect(dialog.getByRole("radio", { name: /Gateway/ })).not.toHaveAccessibleName(/Current/);
      expect(dialog.getByRole("button", { name: "Move" })).toBeDisabled();

      await user.click(dialog.getByRole("radio", { name: /Gateway/ }));
      expect(dialog.getByRole("button", { name: "Move" })).toBeEnabled();

      await user.click(current);
      expect(dialog.getByRole("button", { name: "Move" })).toBeDisabled();
    });
  });

  describe("when the member may not edit the board", () => {
    /** @scenario "Move needs edit rights in the owning project" */
    it("greys out Move on a Shop board when they may only view in Shop, saying why", async () => {
      const { user } = renderLibrary({ projectPermissions: { [SHOP.id]: ["analytics:view"] } });

      await user.click(await screen.findByRole("button", { name: "Actions for Shop board" }));
      const move = await screen.findByRole("menuitem", { name: "Move to product…" });

      expect(move).toHaveAttribute("aria-disabled", "true");
      expect(move).toHaveAttribute("title", "You can view this dashboard but not change it.");
    });

    /** @scenario "Move marks the current product, and is disabled on a board I cannot change" */
    it("greys out Move on a board owned by a project they cannot read, saying why", async () => {
      const { user } = renderLibrary();

      await user.click(await screen.findByRole("button", { name: "Actions for Everyone's board" }));
      const move = await screen.findByRole("menuitem", { name: "Move to product…" });

      expect(move).toHaveAttribute("aria-disabled", "true");
      expect(move).toHaveAttribute("title", "You can view this dashboard but not change it.");
    });
  });
});
