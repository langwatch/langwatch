/**
 * @vitest-environment jsdom
 * Stars on All dashboards and the Dashboards sidebar they fill (ADR-003, decision 2): the star
 * column, the row menu's Add to sidebar and Remove from sidebar, the sidebar's own rows, and a
 * refused star going back. The library and the sidebar share one cache, as in the shell.
 * @see modules/dashboard/specs/dashboards-v4.feature
 */

import { cleanup, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { SidebarStarsSection } from "../ui/sections/sidebar-stars-section.tsx";
import { ALPHA, inputsTo, renderLibrary, row, SHOP } from "./dashboards-library.test-helpers.tsx";

const ANSWER_QUALITY = row({ id: "board-answer", name: "Answer quality", isStarred: true });
const AGENT_HEALTH = row({ id: "board-health", name: "Agent health" });

const STARRED_LIST = "Starred dashboards";

afterEach(() => cleanup());

function renderLibraryAndSidebar(options: Parameters<typeof renderLibrary>[0] = {}) {
  return renderLibrary({
    listed: [ANSWER_QUALITY, AGENT_HEALTH],
    besides: <SidebarStarsSection />,
    ...options,
  });
}

const sidebar = () => screen.getByRole("list", { name: STARRED_LIST });

/** The library's row for a board, found by its name. */
async function libraryRow(name: string): Promise<HTMLElement> {
  const table = await screen.findByRole("table", { name: "Dashboards" });
  const found = within(table).getByText(name).closest("tr");
  if (!found) throw new Error(`no library row for ${name}`);
  return found;
}

/** Whether a star button draws its star filled. */
const isFilled = (button: HTMLElement) =>
  button.querySelector("svg")?.getAttribute("fill") === "currentColor";

const successTitles = (host: { successes: readonly { title: string }[] }) =>
  host.successes.map((notice) => notice.title);

describe("the star column of All dashboards", () => {
  describe('given I starred "Answer quality" and not "Agent health"', () => {
    /** @scenario "All dashboards has a star column that says what is in the Dashboards sidebar" */
    it("leads with a star column, filled on the starred row and outlined on the other", async () => {
      renderLibraryAndSidebar();

      const table = await screen.findByRole("table", { name: "Dashboards" });
      const [header] = within(table).getAllByRole("columnheader");
      expect(header).toHaveAccessibleName("In the sidebar");
      expect(header?.querySelector("svg")).not.toBeNull();

      const [starredCell] = within(await libraryRow("Answer quality")).getAllByRole("cell");
      const filled = within(starredCell as HTMLElement).getByRole("button", {
        name: "Remove Answer quality from the sidebar",
      });
      expect(isFilled(filled)).toBe(true);
      const [otherCell] = within(await libraryRow("Agent health")).getAllByRole("cell");
      const outline = within(otherCell as HTMLElement).getByRole("button", {
        name: "Add Agent health to the sidebar",
      });
      expect(isFilled(outline)).toBe(false);
    });

    /** @scenario "All dashboards has a star column that says what is in the Dashboards sidebar" */
    it("lists the starred board in the Dashboards sidebar with a star icon, and not the other", async () => {
      renderLibraryAndSidebar();

      const list = await screen.findByRole("list", { name: STARRED_LIST });
      const link = within(list).getByRole("link", { name: "Answer quality" });
      expect(link).toHaveAttribute("href", "/dashboards/board-answer");
      // Filled, as the library's star is (the mock's P4), never a grey outline.
      expect(link.querySelector("[data-row-icon] .lucide-star")?.getAttribute("fill")).toBe(
        "currentColor",
      );
      expect(within(list).queryByRole("link", { name: "Agent health" })).toBeNull();
    });
  });

  describe("when I click a star", () => {
    /** @scenario "Clicking a star adds the board to the Dashboards sidebar or takes it out" */
    it("adds the board to the sidebar at once and takes it out again, saying so each time", async () => {
      const { user, host, calls } = renderLibraryAndSidebar();

      await user.click(
        await screen.findByRole("button", { name: "Add Agent health to the sidebar" }),
      );

      const filled = await screen.findByRole("button", {
        name: "Remove Agent health from the sidebar",
      });
      expect(isFilled(filled)).toBe(true);
      expect(within(sidebar()).getByRole("link", { name: "Agent health" })).toBeInTheDocument();
      await waitFor(() => expect(successTitles(host)).toEqual(["Added to the sidebar"]));
      expect(inputsTo(calls, "boards.star")).toEqual([
        { projectId: SHOP.id, star: { kind: "board", dashboardId: "board-health" } },
      ]);

      await user.click(filled);

      const outline = await screen.findByRole("button", {
        name: "Add Agent health to the sidebar",
      });
      expect(isFilled(outline)).toBe(false);
      expect(within(sidebar()).queryByRole("link", { name: "Agent health" })).toBeNull();
      await waitFor(() =>
        expect(successTitles(host)).toEqual(["Added to the sidebar", "Removed from the sidebar"]),
      );
      expect(within(await libraryRow("Agent health")).getByText("Agent health")).toBeVisible();
      // Neither click re-read the library: the sidebar followed from the one list held.
      expect(inputsTo(calls, "boards.listInOrganization")).toHaveLength(1);
    });

    /** @scenario "Clicking a star adds the board to the Dashboards sidebar or takes it out" */
    it("is a button reached and pressed from the keyboard", async () => {
      const { user } = renderLibraryAndSidebar();
      const star = await screen.findByRole("button", { name: "Add Agent health to the sidebar" });
      expect(star.tagName).toBe("BUTTON");
      expect(star).not.toHaveAttribute("tabindex", "-1");

      star.focus();
      await user.keyboard("{Enter}");

      expect(
        await screen.findByRole("button", { name: "Remove Agent health from the sidebar" }),
      ).toHaveFocus();
    });
  });

  describe("when the server refuses a star", () => {
    /** @scenario "A star the server refuses goes back" */
    it("shows the star as before, leaves the sidebar alone and says it was not changed", async () => {
      const { user, host } = renderLibraryAndSidebar({
        answers: { "boards.star": new Error("refused") },
      });

      await user.click(
        await screen.findByRole("button", { name: "Add Agent health to the sidebar" }),
      );

      await waitFor(() =>
        expect(host.failures.map((failure) => failure.fallbackTitle)).toEqual([
          "Couldn't change your sidebar",
        ]),
      );
      expect(
        isFilled(screen.getByRole("button", { name: "Add Agent health to the sidebar" })),
      ).toBe(false);
      expect(within(sidebar()).queryByRole("link", { name: "Agent health" })).toBeNull();
      expect(within(sidebar()).getByRole("link", { name: "Answer quality" })).toBeInTheDocument();
      expect(successTitles(host)).toEqual([]);
    });
  });
});

describe("a library row's menu", () => {
  /** @scenario "A library row's menu adds the board to the sidebar or removes it" */
  it("offers Add to sidebar on an outline star, which stars the board", async () => {
    const { user, calls } = renderLibraryAndSidebar();

    await user.click(
      within(await libraryRow("Agent health")).getByRole("button", {
        name: "Actions for Agent health",
      }),
    );
    await user.click(await screen.findByRole("menuitem", { name: "Add to sidebar" }));

    expect(
      await screen.findByRole("button", { name: "Remove Agent health from the sidebar" }),
    ).toBeInTheDocument();
    expect(inputsTo(calls, "boards.star")).toHaveLength(1);
  });

  /** @scenario "A library row's menu adds the board to the sidebar or removes it" */
  it("offers Remove from sidebar on a filled star, before a Delete that still asks first", async () => {
    const { user, host, calls } = renderLibraryAndSidebar();
    const openMenu = async () =>
      user.click(
        within(await libraryRow("Answer quality")).getByRole("button", {
          name: "Actions for Answer quality",
        }),
      );

    await openMenu();
    const menu = await screen.findByRole("menu");
    expect(
      within(menu)
        .getAllByRole("menuitem")
        .map((item) => item.textContent),
    ).toEqual([
      "Rename",
      "Move to product…",
      "Star on…",
      "Duplicate",
      "Remove from sidebar",
      "Delete",
    ]);
    await user.click(within(menu).getByRole("menuitem", { name: "Remove from sidebar" }));

    await waitFor(() => expect(successTitles(host)).toEqual(["Removed from the sidebar"]));
    expect(
      screen.getByRole("button", { name: "Add Answer quality to the sidebar" }),
    ).toBeInTheDocument();

    await openMenu();
    await user.click(await screen.findByRole("menuitem", { name: "Delete" }));
    expect(await screen.findByRole("alertdialog")).toBeInTheDocument();
    expect(inputsTo(calls, "boards.delete")).toEqual([]);
  });
});

describe("the Dashboards sidebar's starred rows", () => {
  describe('given "Answer quality" is starred and listed', () => {
    /** @scenario "Remove from sidebar in the Dashboards sidebar takes the star off and keeps the board" */
    it("takes it out of the sidebar from its menu, outlines its star and deletes nothing", async () => {
      const { user, calls } = renderLibraryAndSidebar();

      const list = await screen.findByRole("list", { name: STARRED_LIST });
      await user.click(within(list).getByRole("button", { name: "Actions for Answer quality" }));
      await user.click(await screen.findByRole("menuitem", { name: "Remove from sidebar" }));

      await waitFor(() => expect(screen.queryByRole("list", { name: STARRED_LIST })).toBeNull());
      expect(
        isFilled(screen.getByRole("button", { name: "Add Answer quality to the sidebar" })),
      ).toBe(false);
      expect(inputsTo(calls, "boards.unstar")).toEqual([
        { projectId: SHOP.id, star: { kind: "board", dashboardId: "board-answer" } },
      ]);
      expect(inputsTo(calls, "boards.delete")).toEqual([]);
    });

    /** @scenario "A board in the Dashboards sidebar opens in Dashboards" */
    it("links each row to the board's own address and marks the one open", async () => {
      const { host, user } = renderLibraryAndSidebar({
        route: { params: { dashboardId: "board-answer" }, query: {} },
      });

      const list = await screen.findByRole("list", { name: STARRED_LIST });
      const link = within(list).getByRole("link", { name: "Answer quality" });
      expect(link).toHaveAttribute("aria-current", "page");
      await user.click(link);
      expect(host.navigations).toEqual(["/dashboards/board-answer"]);
    });
  });

  describe("given boards pinned in two projects before v4", () => {
    /** @scenario "Boards starred before v4 show in the Dashboards sidebar" */
    it("lists every starred board the library holds, from either project", async () => {
      renderLibraryAndSidebar({
        listed: [
          row({ id: "board-shop-pin", name: "Shop pin", isStarred: true }),
          row({ id: "board-alpha-pin", name: "Alpha pin", project: ALPHA, isStarred: true }),
          row({ id: "board-plain", name: "Not pinned" }),
        ],
      });

      const list = await screen.findByRole("list", { name: STARRED_LIST });
      const names = within(list)
        .getAllByRole("link")
        .map((link) => link.textContent);
      expect(names).toEqual(["Alpha pin", "Shop pin"]);
    });
  });

  describe("given nothing is starred", () => {
    it("draws no list at all", async () => {
      renderLibraryAndSidebar({ listed: [AGENT_HEALTH] });

      await screen.findByRole("button", { name: "Add Agent health to the sidebar" });
      expect(screen.queryByRole("list", { name: STARRED_LIST })).toBeNull();
    });
  });
});
