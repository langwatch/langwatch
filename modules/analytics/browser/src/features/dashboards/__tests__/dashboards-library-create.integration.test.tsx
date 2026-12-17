/**
 * @vitest-environment jsdom
 * Making a dashboard from the organization's Dashboards library: the dialog, the board its Create
 * stores at its scope and product and opens, and who is offered creation at all.
 * @see modules/dashboard/specs/dashboards-organization-area.feature
 * @see modules/dashboard/specs/dashboards-v4.feature
 */

import type { UiProcedureCall } from "@langwatch/browser/testing-transport";
import type { DashboardHomeProduct } from "@langwatch/dashboard-contract";
import { toaster } from "@langwatch/design-system/toaster";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";

import { StubAnalyticsHost } from "../../../testing.tsx";
import { useBoardDataFrom } from "../behavior/use-board-data-from.ts";
import type { SavedBoard } from "../behavior/use-saved-dashboards.ts";
import { useStoreProject } from "../behavior/use-store-project.ts";
import { BoardDataSourceLabel } from "../ui/blocks/board-data-source-label.tsx";
import { NewDashboardDialog } from "../ui/sections/new-dashboard-dialog.tsx";
import {
  ALPHA,
  IN_VIEW,
  inputsTo,
  PERSONAL,
  renderLibrary,
  SCOPE_GRAPH,
  SHOP,
} from "./dashboards-library.test-helpers.tsx";
import { NO_PROCEDURES, renderDashboards } from "./render-dashboards.test-helpers.tsx";

afterEach(() => {
  toaster.remove();
});

/** The project the one board Create stored was stored in. */
async function storedIn(calls: readonly UiProcedureCall[]) {
  await waitFor(() =>
    expect(calls.filter(({ path }) => path.startsWith("boards.create"))).toHaveLength(1),
  );
  const [made] = calls.filter(({ path }) => path.startsWith("boards.create"));
  if (!made) throw new Error("no board was stored");
  return (made.input as { projectId: string }).projectId;
}

/**
 * The dialog a product's "+" opens, stored in the project in view, which is my personal one
 * unless `isStoreMyPersonalProject` says otherwise; returns what it makes.
 */
async function openProductDialog({
  product,
  takenNames = [],
  isStoreMyPersonalProject = true,
}: {
  product: DashboardHomeProduct;
  takenNames?: readonly string[];
  isStoreMyPersonalProject?: boolean;
}) {
  const made: unknown[] = [];
  renderDashboards({
    element: (
      <NewDashboardDialog
        product={product}
        takenNamesIn={() => takenNames}
        projectName={IN_VIEW.name}
        isStoreMyPersonalProject={isStoreMyPersonalProject}
        organizationName="Acme"
        mayShare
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

const savedLine = ({ product, source }: { product: string; source: string }) =>
  `Saved in ${product}, reading ${source}. You stay here.`;
const ALL_DATA = "all data you can read";

/** The opened board's header, "Data from <source>", as the board screen reads it. */
function OpenedDataFrom({ board }: { board: SavedBoard }) {
  return (
    <BoardDataSourceLabel name={useBoardDataFrom({ board, readsOrganization: false }).label} />
  );
}

/** Says once the store projects have answered, read over the library's own cache. */
function StoreProjectsAnswered() {
  const { storeProjects } = useStoreProject();
  return storeProjects.length > 0 ? <span>Store projects answered</span> : null;
}

/**
 * Opens the board Create stored, with its project in view as the board page has it; says once
 * the scope graph, which names my personal project, has been answered.
 */
function openStoredBoard({
  calls,
  inView,
}: {
  calls: readonly UiProcedureCall[];
  inView: typeof IN_VIEW;
}) {
  const [made] = inputsTo(calls, "boards.createAtScope") as {
    projectId: string;
    name: string;
    scope: SavedBoard["scope"];
    homeProduct: SavedBoard["homeProduct"];
  }[];
  if (!made) throw new Error("no board was stored");
  const board: SavedBoard = {
    id: "board-new",
    projectId: made.projectId,
    name: made.name,
    description: null,
    createdById: "user-1",
    scope: made.scope,
    homeProduct: made.homeProduct,
    organizationId: null,
    ownerProject: null,
    isStarred: true,
    updatedAt: "2026-12-09T10:00:00.000Z",
  };
  let hasReadGraph = false;
  const answer = (call: UiProcedureCall): Promise<unknown> => {
    if (call.path !== "organization.getScopeGraph") return NO_PROCEDURES(call);
    hasReadGraph = true;
    return Promise.resolve(SCOPE_GRAPH);
  };
  renderDashboards({
    element: <OpenedDataFrom board={board} />,
    host: new StubAnalyticsHost({ project: { ...inView, hasFirstMessage: true } }),
    answer,
  });
  return { hasReadGraph: () => hasReadGraph };
}

describe("the Dashboards library's creation", () => {
  describe("when the member makes a new dashboard", () => {
    /** @scenario "A board made in the library is made at its scope in one write" */
    it("stores it at its scope in one write, then opens it at the organization's address", async () => {
      const { host, calls, user } = renderLibrary();

      await user.click(await screen.findByRole("button", { name: "New dashboard" }));
      await user.click(await screen.findByRole("radio", { name: /Only me/ }));
      await user.click(screen.getByRole("button", { name: "Create" }));

      await waitFor(() => expect(host.navigations).toEqual(["/dashboards/board-new"]));
      expect(inputsTo(calls, "boards.createAtScope")).toEqual([
        {
          projectId: IN_VIEW.id,
          name: "Untitled dashboard 1",
          scope: "PRIVATE",
          homeProduct: "llm-ops",
          starred: true,
        },
      ]);
      expect(inputsTo(calls, "boards.create")).toEqual([]);
      expect(inputsTo(calls, "boards.setScope")).toEqual([]);
    });

    /** @scenario "A board made in the library is made at its scope in one write" */
    it("opens a Project board at the organization's address too", async () => {
      const { host, calls, user } = renderLibrary();

      await user.click(await screen.findByRole("button", { name: "New dashboard" }));
      await user.click(await screen.findByRole("button", { name: "Create" }));

      await waitFor(() => expect(host.navigations).toEqual(["/dashboards/board-new"]));
      expect(inputsTo(calls, "boards.create")).toEqual([
        {
          projectId: IN_VIEW.id,
          name: "Untitled dashboard 1",
          homeProduct: "llm-ops",
          starred: true,
        },
      ]);
    });

    /** @scenario "Create from the library with a name, product and who can see it" */
    it("stores it in my last-used project, though another comes first by name", async () => {
      const { calls, user } = renderLibrary({ storeProjects: [ALPHA, IN_VIEW] });

      await user.click(await screen.findByRole("button", { name: "New dashboard" }));
      await user.click(await screen.findByRole("button", { name: "Create" }));

      expect(await storedIn(calls)).toBe(IN_VIEW.id);
    });

    /** @scenario "Create from the library with a name, product and who can see it" */
    it("stores it in the first by name when my last-used project is not among them", async () => {
      const { calls, user } = renderLibrary({
        storeProjects: [ALPHA, IN_VIEW],
        project: {
          id: "proj-elsewhere",
          slug: "elsewhere",
          name: "Elsewhere",
          hasFirstMessage: true,
        },
      });

      await user.click(await screen.findByRole("button", { name: "New dashboard" }));
      await user.click(await screen.findByRole("button", { name: "Create" }));

      expect(await storedIn(calls)).toBe(ALPHA.id);
    });
  });

  describe("when the member picks the product of a new dashboard", () => {
    const openDialog = async () => {
      const rendered = renderLibrary();
      await rendered.user.click(await screen.findByRole("button", { name: "New dashboard" }));
      const dialog = within(await screen.findByRole("dialog"));
      return { ...rendered, dialog };
    };

    /** @scenario "Create from the library with a name, product and who can see it" */
    it("starts in LLM Ops at Project, and resets who can see it per product", async () => {
      const { dialog, user } = await openDialog();
      const product = dialog.getByRole("combobox", { name: "Product" });

      expect(product).toHaveValue("llm-ops");
      expect(dialog.getByRole("radio", { name: /Project/ })).toBeChecked();
      expect(
        dialog.getByText(savedLine({ product: "LLM Ops", source: IN_VIEW.name })),
      ).toBeVisible();

      await user.selectOptions(product, "me");
      expect(dialog.getByRole("radio", { name: /Only me/ })).toBeChecked();
      expect(dialog.queryByRole("radio", { name: /Project/ })).toBeNull();

      await user.selectOptions(product, "governance");
      expect(dialog.getByRole("radio", { name: /Organization/ })).toBeChecked();

      await user.selectOptions(product, "gateway");
      expect(dialog.getByRole("radio", { name: /Organization/ })).toBeChecked();
      expect(dialog.queryByRole("radio", { name: /Project/ })).toBeNull();
      expect(dialog.getByText(savedLine({ product: "Gateway", source: ALL_DATA }))).toBeVisible();
      expect(dialog.getByText(`Stored in ${IN_VIEW.name}.`)).toBeVisible();
    });

    /** @scenario "Create from the library with a name, product and who can see it" */
    it("stores the new board in the product picked, then opens it", async () => {
      const { host, calls, dialog, user } = await openDialog();

      await user.selectOptions(dialog.getByRole("combobox", { name: "Product" }), "gateway");
      await user.click(dialog.getByRole("button", { name: "Create" }));

      await waitFor(() => expect(host.navigations).toEqual(["/dashboards/board-new"]));
      expect(inputsTo(calls, "boards.createAtScope")).toEqual([
        {
          projectId: IN_VIEW.id,
          name: "Untitled dashboard 1",
          scope: "ORGANIZATION",
          homeProduct: "gateway",
          starred: true,
        },
      ]);
    });

    /** @scenario "The create dialog refuses an empty name, and Cancel makes nothing" */
    it("disables Create while the name is empty or spaces, and Cancel makes nothing", async () => {
      const { calls, dialog, user } = await openDialog();
      const name = dialog.getByRole("textbox");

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

  describe("when the member picks the project of a new Project dashboard", () => {
    const openDialog = async () => {
      const rendered = renderLibrary({ storeProjects: [ALPHA, IN_VIEW] });
      await rendered.user.click(await screen.findByRole("button", { name: "New dashboard" }));
      const dialog = within(await screen.findByRole("dialog"));
      return { ...rendered, dialog };
    };

    /** @scenario "In the library, a Project board's project is picked under Project" */
    it("shows my last-used project under Project, and keeps the board in the one picked", async () => {
      const { calls, dialog, user } = await openDialog();
      const picker = dialog.getByTestId("new-dashboard-project");

      const trigger = within(picker).getByRole("combobox");
      expect(trigger.textContent).toContain(IN_VIEW.name);
      expect(dialog.getByText(`Everyone in ${IN_VIEW.name}`)).toBeVisible();

      await user.click(trigger);
      await user.click(await screen.findByRole("option", { name: new RegExp(ALPHA.name) }));
      expect(dialog.getByText(`Everyone in ${ALPHA.name}`)).toBeVisible();
      await user.click(dialog.getByRole("button", { name: "Create" }));

      expect(await storedIn(calls)).toBe(ALPHA.id);
    });

    /**
     * @scenario "A board in my personal project opens at my personal project's address"
     * @scenario "A new board in my personal project starts at Only me and never offers Project"
     */
    it("stores a Coding agents board at Only me in my personal project, at its own address", async () => {
      const { host, user } = renderLibrary({
        storeProjects: [PERSONAL],
        projectPermissions: { [PERSONAL.id]: ["analytics:create", "analytics:update"] },
      });
      await user.click(await screen.findByRole("button", { name: "New dashboard" }));
      const dialog = within(await screen.findByRole("dialog"));

      expect(dialog.queryByText("Product")).toBeNull();
      expect(dialog.queryByRole("radio", { name: /^Project/ })).toBeNull();
      expect(dialog.getByRole("radio", { name: /Organization/ })).toBeVisible();
      expect(dialog.getByRole("radio", { name: /Only me/ })).toBeChecked();
      expect(
        dialog.getByText(savedLine({ product: "Coding agents", source: "your coding agents" })),
      ).toBeVisible();
      expect(dialog.queryByText(/Stored in/)).toBeNull();
      await user.click(dialog.getByRole("button", { name: "Create" }));

      await waitFor(() =>
        expect(host.navigations).toEqual([`/${PERSONAL.slug}/dashboards/board-new`]),
      );
    });

    /** @scenario "The Dashboards library never stores a Project board in a personal project" */
    it("never offers my personal project under Project", async () => {
      const { user } = renderLibrary({
        storeProjects: [ALPHA, IN_VIEW, PERSONAL],
        projectPermissions: {
          [IN_VIEW.id]: ["analytics:create", "analytics:update"],
          [PERSONAL.id]: ["analytics:create", "analytics:update"],
        },
      });
      await user.click(await screen.findByRole("button", { name: "New dashboard" }));
      const dialog = within(await screen.findByRole("dialog"));

      await user.click(within(dialog.getByTestId("new-dashboard-project")).getByRole("combobox"));

      expect(await screen.findByRole("option", { name: new RegExp(ALPHA.name) })).toBeVisible();
      expect(screen.queryByRole("option", { name: new RegExp(PERSONAL.name) })).toBeNull();
    });

    /** @scenario "The Dashboards library never stores a Project board in a personal project" */
    it("picks a team project before my personal one when my last-used is not among them", async () => {
      const { user } = renderLibrary({
        storeProjects: [PERSONAL, SHOP],
        project: {
          id: "proj-elsewhere",
          slug: "elsewhere",
          name: "Elsewhere",
          hasFirstMessage: true,
        },
      });
      await user.click(await screen.findByRole("button", { name: "New dashboard" }));
      const dialog = within(await screen.findByRole("dialog"));

      const trigger = within(dialog.getByTestId("new-dashboard-project")).getByRole("combobox");
      expect(trigger.textContent).toContain(SHOP.name);
      expect(dialog.getByRole("radio", { name: /^Project/ })).toBeChecked();
    });

    /** @scenario "In the library, a Project board's project is picked under Project" */
    it("shows no project picker for Organization or Only me", async () => {
      const { dialog, user } = await openDialog();

      await user.click(dialog.getByRole("radio", { name: /Organization/ }));
      expect(dialog.queryByTestId("new-dashboard-project")).toBeNull();
      await user.click(dialog.getByRole("radio", { name: /Only me/ }));
      expect(dialog.queryByTestId("new-dashboard-project")).toBeNull();
    });
  });

  describe('when a product\'s "+" opens the new dashboard dialog', () => {
    /** @scenario A product's "+" fixes the product and says where the board lives */
    it("asks no product, says where it is saved, and makes it there", async () => {
      const { made, dialog, user } = await openProductDialog({
        product: "gateway",
        takenNames: ["Untitled dashboard 1"],
      });

      expect(dialog.queryByRole("combobox")).toBeNull();
      expect(dialog.getByText(savedLine({ product: "Gateway", source: ALL_DATA }))).toBeVisible();
      expect(dialog.getByRole("radio", { name: /Organization/ })).toBeChecked();
      expect(dialog.queryByRole("radio", { name: /Project/ })).toBeNull();

      await user.click(dialog.getByRole("button", { name: "Create" }));

      await waitFor(() =>
        expect(made).toEqual([
          { name: "Untitled dashboard 2", scope: "ORGANIZATION", homeProduct: "gateway" },
        ]),
      );
    });

    /** @scenario A product's "+" inside a project offers no project picker */
    it("keeps an LLM Ops board in the project in view, with no project picker", async () => {
      const { made, dialog, user } = await openProductDialog({ product: "llm-ops" });

      expect(dialog.getByRole("radio", { name: /Project/ })).toBeChecked();
      expect(dialog.getByText(`Everyone in ${IN_VIEW.name}`)).toBeVisible();
      expect(dialog.queryByTestId("new-dashboard-project")).toBeNull();
      await user.click(dialog.getByRole("button", { name: "Create" }));

      await waitFor(() =>
        expect(made).toEqual([
          { name: "Untitled dashboard 1", scope: "PROJECT", homeProduct: "llm-ops" },
        ]),
      );
    });
  });

  describe("when the dialog says where the board is saved and what it reads", () => {
    const PRODUCTS: readonly DashboardHomeProduct[] = ["llm-ops", "me", "gateway", "governance"];

    const expectNoLivesIn = (dialog: ReturnType<typeof within>) => {
      expect(dialog.queryByText(/Lives in/)).toBeNull();
      expect(dialog.queryByText(/Move it from Dashboards/)).toBeNull();
    };

    /** @scenario "The New dashboard dialog no longer says where a board lives or to move it" */
    it("never says where it lives or to move it, whatever product the library picks", async () => {
      const { user } = renderLibrary();
      await user.click(await screen.findByRole("button", { name: "New dashboard" }));
      const dialog = within(await screen.findByRole("dialog"));

      for (const product of PRODUCTS) {
        await user.selectOptions(dialog.getByRole("combobox", { name: "Product" }), product);
        expectNoLivesIn(dialog);
      }
    });

    /** @scenario "The New dashboard dialog no longer says where a board lives or to move it" */
    it.each(PRODUCTS)('never says where it lives or to move it from %s\'s "+"', async (product) => {
      const { dialog } = await openProductDialog({ product });

      expectNoLivesIn(dialog);
    });

    /** @scenario "A board made from Coding agents says where it is saved and what it reads" */
    it("asks a name and who can see it at Only me, saved in Coding agents reading mine", async () => {
      const { dialog } = await openProductDialog({ product: "me" });

      expect(dialog.getByRole("textbox", { name: "Name" })).toBeVisible();
      expect(dialog.queryByRole("combobox", { name: "Product" })).toBeNull();
      expect(dialog.getByRole("radio", { name: /Only me/ })).toBeChecked();
      expect(
        dialog.getByText("Saved in Coding agents, reading your coding agents. You stay here."),
      ).toBeVisible();
    });

    /** @scenario "The saved line names the board's product and the source it will read" */
    it("follows the library's Product choice, and names the project a Project board reads", async () => {
      const { user } = renderLibrary({ storeProjects: [ALPHA, IN_VIEW] });
      await user.click(await screen.findByRole("button", { name: "New dashboard" }));
      const dialog = within(await screen.findByRole("dialog"));
      const product = dialog.getByRole("combobox", { name: "Product" });
      const line = (expected: { product: string; source: string }) =>
        dialog.getByText(savedLine(expected));

      expect(line({ product: "LLM Ops", source: IN_VIEW.name })).toBeVisible();
      await user.selectOptions(product, "me");
      // Stored in Test Project, not my personal project, a Coding agents board reads that project.
      expect(
        await dialog.findByText(savedLine({ product: "Coding agents", source: IN_VIEW.name })),
      ).toBeVisible();
      await user.selectOptions(product, "gateway");
      expect(line({ product: "Gateway", source: ALL_DATA })).toBeVisible();
      await user.selectOptions(product, "governance");
      expect(line({ product: "Governance", source: ALL_DATA })).toBeVisible();

      await user.selectOptions(product, "llm-ops");
      await user.click(within(dialog.getByTestId("new-dashboard-project")).getByRole("combobox"));
      await user.click(await screen.findByRole("option", { name: new RegExp(ALPHA.name) }));
      expect(line({ product: "LLM Ops", source: ALPHA.name })).toBeVisible();

      // Only a Project board is kept in the picked project; the others read the store project.
      await user.click(dialog.getByRole("radio", { name: /Organization/ }));
      expect(line({ product: "LLM Ops", source: IN_VIEW.name })).toBeVisible();
    });

    /** @scenario "The saved line names the board's product and the source it will read" */
    it.each([
      { store: IN_VIEW, said: IN_VIEW.name, shown: IN_VIEW.name, isPersonal: false },
      {
        store: PERSONAL,
        said: "your coding agents",
        shown: "Your coding agents",
        isPersonal: true,
      },
    ])(
      "says a Coding agents board stored in $store.name reads what its Data from then shows",
      async ({ store, said, shown, isPersonal }) => {
        const { calls, user } = renderLibrary({
          storeProjects: [store],
          project: { ...store, hasFirstMessage: true },
          projectPermissions: { [store.id]: ["analytics:create", "analytics:update"] },
        });
        await user.click(await screen.findByRole("button", { name: "New dashboard" }));
        const dialog = within(await screen.findByRole("dialog"));
        // A personal store project fixes the product to Coding agents, so there is no picker.
        const product = dialog.queryByRole("combobox", { name: "Product" });
        expect(product === null).toBe(isPersonal);
        if (product) await user.selectOptions(product, "me");
        await user.click(dialog.getByRole("radio", { name: /Organization/ }));
        expect(
          await dialog.findByText(savedLine({ product: "Coding agents", source: said })),
        ).toBeVisible();

        await user.click(dialog.getByRole("button", { name: "Create" }));
        await waitFor(() => expect(inputsTo(calls, "boards.createAtScope")).toHaveLength(1));
        const opened = openStoredBoard({ calls, inView: store });
        await waitFor(() => expect(opened.hasReadGraph()).toBe(true));

        expect(await screen.findByLabelText(`Data from ${shown}`)).toBeVisible();
        expect(shown.toLowerCase()).toBe(said.toLowerCase());
      },
    );
  });

  describe("given the scope graph has not answered yet", () => {
    /** @scenario "The Dashboards library never stores a Project board in a personal project" */
    it("offers New dashboard only once the scope graph answers, as that may change the pick", async () => {
      let answerGraph: (graph: typeof SCOPE_GRAPH) => void = () => {};
      const graph = new Promise<typeof SCOPE_GRAPH>((resolve) => {
        answerGraph = resolve;
      });
      const { calls } = renderLibrary({
        answers: { "organization.getScopeGraph": graph },
        besides: <StoreProjectsAnswered />,
      });

      expect(await screen.findByText("Shop board")).toBeVisible();
      await waitFor(() =>
        expect(calls.map((call) => call.path)).toContain("organization.getScopeGraph"),
      );
      // Answered, not just asked: only the pending scope graph still holds the button back.
      expect(await screen.findByText("Store projects answered")).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "New dashboard" })).toBeNull();

      answerGraph(SCOPE_GRAPH);

      expect(await screen.findByRole("button", { name: "New dashboard" })).toBeVisible();
    });
  });

  describe("given no project where the member may create", () => {
    /** Absence only counts once the store projects are answered, so wait for that read. */
    const storeProjectsRead = (calls: readonly UiProcedureCall[]) =>
      waitFor(() => expect(calls.map((call) => call.path)).toContain("boards.storeProjects"));

    /**
     * @scenario "Create from the library with a name, product and who can see it"
     * @scenario "Nobody without analytics:create anywhere is offered creation"
     */
    it("offers no New dashboard, in the header or the empty library", async () => {
      const { calls } = renderLibrary({ listed: [], storeProjects: [] });

      expect(await screen.findByText("No dashboards yet")).toBeVisible();
      await storeProjectsRead(calls);
      expect(screen.queryByRole("button", { name: "New dashboard" })).toBeNull();
    });

    /**
     * @scenario "Create from the library with a name, product and who can see it"
     * @scenario "Nobody without analytics:create anywhere is offered creation"
     */
    it("offers no Duplicate on a board they may edit, and no New dashboard", async () => {
      const { calls, user } = renderLibrary({ storeProjects: [] });

      await storeProjectsRead(calls);
      await user.click(await screen.findByRole("button", { name: "Actions for Shop board" }));

      const items = await screen.findAllByRole("menuitem");
      expect(items.map((item) => item.textContent)).toEqual([
        "Rename",
        "Move to product…",
        "Star on…",
        "Add to sidebar",
        "Delete",
      ]);
      expect(screen.queryByRole("button", { name: "New dashboard" })).toBeNull();
    });

    /** @scenario "Create from the library with a name, product and who can see it" */
    it("offers no Duplicate to edit on a board they may not edit", async () => {
      const { calls, user } = renderLibrary({ storeProjects: [] });

      await storeProjectsRead(calls);
      await user.click(await screen.findByRole("button", { name: "Actions for Everyone's board" }));

      const items = await screen.findAllByRole("menuitem");
      expect(items.map((item) => item.textContent)).toEqual(["Move to product…", "Star on…"]);
    });
  });
});
