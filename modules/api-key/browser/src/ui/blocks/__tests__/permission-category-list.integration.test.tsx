/**
 * @vitest-environment jsdom
 * Pins which permission rows open for the ceiling the server answers: a row the ceiling
 * covers can be picked, one it does not stays locked.
 */

import { PERMISSION_CATEGORIES } from "@langwatch/api-key-contract";
import { cleanup, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { renderWithApiKeyHost } from "../../../testing.tsx";
import { PermissionCategoryList } from "../permission-category-list.tsx";

afterEach(() => cleanup());

function rowTrigger(label: string): HTMLElement | null {
  const row = screen.getByText(label).closest("div")?.parentElement ?? null;
  return row?.querySelector<HTMLElement>("[aria-haspopup]") ?? null;
}

describe("given a ceiling of read on traces and annotations, as a group grant yields", () => {
  describe("when the list renders", () => {
    it("opens the Traces and Annotations rows at Read and keeps the rest locked", async () => {
      const onChange = vi.fn();
      renderWithApiKeyHost(
        <PermissionCategoryList
          selections={{}}
          userPermissions={["traces:view", "annotations:view"]}
          onChange={onChange}
        />,
      );

      expect(rowTrigger("Traces")).not.toBeNull();
      expect(rowTrigger("Annotations")).not.toBeNull();
      expect(rowTrigger("Datasets")).toBeNull();

      const user = userEvent.setup();
      await user.click(rowTrigger("Traces")!);
      expect(await screen.findByRole("menuitem", { name: "Read" })).toBeInTheDocument();
      expect(screen.queryByRole("menuitem", { name: "Write" })).toBeNull();
      await user.click(screen.getByRole("menuitem", { name: "Read" }));
      expect(onChange).toHaveBeenCalledWith({ traces: "read" });
    });
  });
});

describe("given a ceiling that holds the LangWatch models call grant", () => {
  describe("when the models row is opened", () => {
    /** @scenario "The LangWatch models permission reads as Can call" */
    it("offers Can call and None, never Write, and sets the write level", async () => {
      const onChange = vi.fn();
      renderWithApiKeyHost(
        <PermissionCategoryList
          selections={{}}
          userPermissions={["models:call"]}
          onChange={onChange}
        />,
      );

      const user = userEvent.setup();
      await user.click(rowTrigger("LangWatch models")!);
      expect(await screen.findByRole("menuitem", { name: "Can call" })).toBeInTheDocument();
      expect(screen.queryByRole("menuitem", { name: "Write" })).toBeNull();
      await user.click(screen.getByRole("menuitem", { name: "Can call" }));
      expect(onChange).toHaveBeenCalledWith({ models: "write" });
    });

    /** @scenario "The LangWatch models permission reads as Can call" */
    it("shows the chosen level as Can call and leaves other rows on Write", () => {
      renderWithApiKeyHost(
        <PermissionCategoryList
          selections={{ models: "write", traces: "write" }}
          userPermissions={["models:call", "traces:view", "traces:share", "traces:delete"]}
          onChange={vi.fn()}
        />,
      );

      expect(screen.getByText("Can call")).toBeInTheDocument();
      expect(screen.getAllByText("Write").length).toBeGreaterThan(0);
    });
  });
});

describe("given the permission list", () => {
  /** @scenario "The LangWatch models row sits beside Gateway" */
  it("lists LangWatch models directly after Gateway in the rendered rows", () => {
    renderWithApiKeyHost(
      <PermissionCategoryList selections={{}} userPermissions={[]} onChange={vi.fn()} />,
    );

    const rendered = PERMISSION_CATEGORIES.map((category) => category.label)
      .map((label) => ({ label, node: screen.getByText(label) }))
      .toSorted((a, b) =>
        a.node.compareDocumentPosition(b.node) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1,
      )
      .map(({ label }) => label);
    expect(rendered.indexOf("LangWatch models")).toBe(rendered.indexOf("Gateway") + 1);
  });
});
