/**
 * @vitest-environment jsdom
 * Making a dashboard: the dialog at the top of Dashboards and from a product's "+", the board its
 * Create stores and opens, and who is offered creation at all.
 * @see modules/dashboard/specs/dashboards-where-you-make-them.feature
 * @see modules/dashboard/specs/dashboards-organization-area.feature
 */

import type { UiProcedureCall } from "@langwatch/browser/testing-transport";
import type { DashboardProduct } from "@langwatch/dashboard-contract";
import { toaster } from "@langwatch/design-system/toaster";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";

import { StubAnalyticsHost } from "../../../testing.tsx";
import { NewDashboardDialog } from "../ui/sections/new-dashboard-dialog.tsx";
import { ALPHA, IN_VIEW, inputsTo, renderLibrary } from "./dashboards-library.test-helpers.tsx";
import { renderDashboards } from "./render-dashboards.test-helpers.tsx";

afterEach(() => {
  toaster.remove();
});

/** The project the one board Create stored was stored in. */
async function storedIn(calls: readonly UiProcedureCall[]) {
  await waitFor(() => expect(inputsTo(calls, "boards.createAtScope")).toHaveLength(1));
  const [made] = inputsTo(calls, "boards.createAtScope") as { projectId: string }[];
  return made?.projectId;
}

/** The dialog a product's "+" opens, or null's at the top of Dashboards, and what it makes. */
async function openDialogIn({
  product,
  takenNames = [],
  mayShare = true,
}: {
  product: DashboardProduct;
  takenNames?: readonly string[];
  mayShare?: boolean;
}) {
  const made: unknown[] = [];
  renderDashboards({
    element: (
      <NewDashboardDialog
        product={product}
        takenNames={takenNames}
        projectName={IN_VIEW.name}
        organizationName="Acme"
        mayShare={mayShare}
        isCreating={false}
        onCreate={(input) => {
          made.push(input);
          return Promise.resolve(true);
        }}
        onClose={() => void 0}
      />
    ),
    host: new StubAnalyticsHost(),
  });
  const dialog = within(await screen.findByRole("dialog"));
  return { made, dialog, user: userEvent.setup({ pointerEventsCheck: 0 }) };
}

/** The titles of who can see it, in order, as the radios say them. */
const sharingOffered = (dialog: ReturnType<typeof within>) =>
  dialog
    .getAllByRole("radio")
    .map(
      (radio: HTMLElement) =>
        /Only me|Organization|Project/.exec(radio.closest("label")?.textContent ?? "")?.[0],
    );

describe("the New dashboard dialog", () => {
  /** @scenario "A dashboard made in a project belongs to that project" */
  it("belongs to the project it is made in, at Project, and cannot be moved from there", async () => {
    const { made, dialog, user } = await openDialogIn({ product: "llm-ops" });
    const product = dialog.getByRole("textbox", { name: "Product" });

    expect(product).toHaveValue(IN_VIEW.name);
    expect(product).toHaveAttribute("readonly");
    expect(dialog.queryByRole("combobox")).toBeNull();
    expect(dialog.getByText(`Shows in the ${IN_VIEW.name} menu.`)).toBeVisible();
    expect(sharingOffered(dialog)).toEqual(["Project", "Organization", "Only me"]);
    expect(dialog.getByRole("radio", { name: /Everyone in Test Project/ })).toBeChecked();

    await user.click(dialog.getByRole("button", { name: "Create" }));

    await waitFor(() =>
      expect(made).toEqual([
        { name: "Untitled dashboard 1", scope: "PROJECT", homeProduct: "llm-ops" },
      ]),
    );
  });

  /** @scenario "A dashboard made in a project belongs to that project" */
  it("makes an Organization dashboard that keeps the product it was made in", async () => {
    const { made, dialog, user } = await openDialogIn({ product: "llm-ops" });

    await user.click(dialog.getByRole("radio", { name: /Everyone in Acme/ }));
    await user.click(dialog.getByRole("button", { name: "Create" }));

    await waitFor(() =>
      expect(made).toEqual([
        { name: "Untitled dashboard 1", scope: "ORGANIZATION", homeProduct: "llm-ops" },
      ]),
    );
  });

  it("offers Project alone to a member who may create there but not share", async () => {
    const { dialog } = await openDialogIn({ product: "llm-ops", mayShare: false });

    expect(sharingOffered(dialog)).toEqual(["Project"]);
  });

  /** @scenario "A dashboard made at the top of Dashboards belongs to no product" */
  it("leaves Product blank at the top of Dashboards, at Only me", async () => {
    const { made, dialog, user } = await openDialogIn({ product: null });
    const product = dialog.getByRole("textbox", { name: "Product" });

    expect(product).toHaveValue("");
    expect(product).toHaveAttribute("readonly");
    expect(dialog.getByText("Shows only under Dashboards.")).toBeVisible();
    expect(sharingOffered(dialog)).toEqual(["Only me", "Organization"]);
    expect(dialog.getByRole("radio", { name: /Only me/ })).toBeChecked();

    await user.click(dialog.getByRole("button", { name: "Create" }));

    await waitFor(() =>
      expect(made).toEqual([{ name: "Untitled dashboard 1", scope: "PRIVATE", homeProduct: null }]),
    );
  });

  /** @scenario "A dashboard made in Coding agents, Gateway or Governance belongs to that product" */
  it.each([
    { product: "me", place: "Coding agents", offered: ["Only me", "Organization"] },
    { product: "gateway", place: "Gateway", offered: ["Organization", "Only me"] },
    { product: "governance", place: "Governance", offered: ["Organization", "Only me"] },
  ] as const)("belongs to $place, with no Project choice", async ({ product, place, offered }) => {
    const { made, dialog, user } = await openDialogIn({
      product,
      takenNames: ["Untitled dashboard 1"],
    });

    expect(dialog.getByRole("textbox", { name: "Product" })).toHaveValue(place);
    expect(dialog.getByText(`Shows in the ${place} menu.`)).toBeVisible();
    expect(sharingOffered(dialog)).toEqual(offered);
    await user.click(dialog.getByRole("button", { name: "Create" }));

    const scope = offered[0] === "Only me" ? "PRIVATE" : "ORGANIZATION";
    await waitFor(() =>
      expect(made).toEqual([{ name: "Untitled dashboard 2", scope, homeProduct: product }]),
    );
  });
});

describe("the Dashboards library's creation", () => {
  const openDialog = async (options: Parameters<typeof renderLibrary>[0] = {}) => {
    const rendered = renderLibrary(options);
    await rendered.user.click(await screen.findByRole("button", { name: "New dashboard" }));
    const dialog = within(await screen.findByRole("dialog"));
    return { ...rendered, dialog };
  };

  describe("when the member makes a new dashboard", () => {
    /**
     * @scenario "A board made in the library is made at its scope in one write"
     * @scenario "A dashboard made at the top of Dashboards belongs to no product"
     */
    it("stores it with no product in one write, then opens it under Dashboards", async () => {
      const { host, calls, dialog, user } = await openDialog();

      await user.click(dialog.getByRole("button", { name: "Create" }));

      await waitFor(() => expect(host.navigations).toEqual(["/dashboards/board-new"]));
      expect(inputsTo(calls, "boards.createAtScope")).toEqual([
        {
          projectId: IN_VIEW.id,
          name: "Untitled dashboard 1",
          scope: "PRIVATE",
          homeProduct: null,
        },
      ]);
      expect(inputsTo(calls, "boards.create")).toEqual([]);
      expect(inputsTo(calls, "boards.setScope")).toEqual([]);
    });

    it("stores it in my last-used project, though another comes first by name", async () => {
      const { calls, dialog, user } = await openDialog({ storeProjects: [ALPHA, IN_VIEW] });

      await user.click(dialog.getByRole("button", { name: "Create" }));

      expect(await storedIn(calls)).toBe(IN_VIEW.id);
    });

    it("stores it in the first by name when my last-used project is not among them", async () => {
      const elsewhere = { id: "proj-elsewhere", slug: "elsewhere", name: "Elsewhere" };
      const { calls, dialog, user } = await openDialog({
        storeProjects: [ALPHA, IN_VIEW],
        project: { ...elsewhere, hasFirstMessage: true },
      });

      await user.click(dialog.getByRole("button", { name: "Create" }));

      expect(await storedIn(calls)).toBe(ALPHA.id);
    });

    /** @scenario "The create dialog refuses an empty name, and Cancel makes nothing" */
    it("disables Create while the name is empty or spaces, and Cancel makes nothing", async () => {
      const { calls, dialog, user } = await openDialog();
      const name = dialog.getByRole("textbox", { name: "Name" });

      await user.clear(name);
      expect(dialog.getByRole("button", { name: "Create" })).toBeDisabled();
      await user.type(name, "   ");
      expect(dialog.getByRole("button", { name: "Create" })).toBeDisabled();
      await user.click(dialog.getByRole("button", { name: "Cancel" }));

      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(inputsTo(calls, "boards.create")).toEqual([]);
      expect(inputsTo(calls, "boards.createAtScope")).toEqual([]);
    });
  });

  /** @scenario "A dashboard made at the top of Dashboards belongs to no product" */
  it("offers none to a seat that may create but not edit: it could store no scope", async () => {
    const { calls } = renderLibrary({
      projectPermissions: { [IN_VIEW.id]: ["analytics:create"] },
    });

    await waitFor(() => expect(calls.map((call) => call.path)).toContain("boards.storeProjects"));
    expect(await screen.findByText("Shop board")).toBeVisible();
    expect(screen.queryByRole("button", { name: "New dashboard" })).toBeNull();
  });

  describe("given no project where the member may create", () => {
    /** Absence only counts once the store projects are answered, so wait for that read. */
    const storeProjectsRead = (calls: readonly UiProcedureCall[]) =>
      waitFor(() => expect(calls.map((call) => call.path)).toContain("boards.storeProjects"));

    /** @scenario "Nobody without analytics:create anywhere is offered creation" */
    it("offers no New dashboard, in the header or the empty library", async () => {
      const { calls } = renderLibrary({ listed: [], storeProjects: [] });

      expect(await screen.findByText("No dashboards yet")).toBeVisible();
      await storeProjectsRead(calls);
      expect(screen.queryByRole("button", { name: "New dashboard" })).toBeNull();
    });

    /** @scenario "Nobody without analytics:create anywhere is offered creation" */
    it("offers no Duplicate on a board they may edit, and no New dashboard", async () => {
      const { calls, user } = renderLibrary({ storeProjects: [] });

      await storeProjectsRead(calls);
      await user.click(await screen.findByRole("button", { name: "Actions for Shop board" }));

      const items = await screen.findAllByRole("menuitem");
      expect(items.map((item) => item.textContent)).toEqual([
        "Rename",
        "Move to product…",
        "Delete",
      ]);
      expect(screen.queryByRole("button", { name: "New dashboard" })).toBeNull();
    });

    it("offers no Duplicate to edit on a board they may not edit", async () => {
      const { calls, user } = renderLibrary({ storeProjects: [] });

      await storeProjectsRead(calls);
      await user.click(await screen.findByRole("button", { name: "Actions for Everyone's board" }));

      const items = await screen.findAllByRole("menuitem");
      expect(items.map((item) => item.textContent)).toEqual(["Move to product…"]);
    });
  });
});
