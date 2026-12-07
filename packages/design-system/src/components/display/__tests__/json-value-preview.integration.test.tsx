/** @vitest-environment jsdom */
import { cleanup, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";

import { renderWithDesignSystem } from "../../../testing/index.tsx";
import { JsonValuePreview } from "../json-value-preview.tsx";

afterEach(cleanup);
describe("live JSON values", () => {
  it("marks changed and added fields while retaining unchanged context", () => {
    renderWithDesignSystem(
      <JsonValuePreview
        previousData={{ pending: 12, healthy: true }}
        data={{ pending: 8, healthy: true, revision: 42 }}
      />,
    );
    const changes = screen.getAllByTitle("Changed since previous snapshot");
    expect(changes.map((line) => line.textContent?.trim())).toEqual([
      '"pending": 8,',
      '"revision": 42',
    ]);
    expect(
      screen.getByText("true").closest('[title="Changed since previous snapshot"]'),
    ).toBeNull();
  });
  it("does not re-read the value when its parent re-renders with the same value", () => {
    let reads = 0;
    const data = {
      get pending() {
        reads += 1;
        return 8;
      },
    };
    const previousData = { pending: 12 };
    const { rerender } = renderWithDesignSystem(
      <JsonValuePreview data={data} previousData={previousData} foldable />,
    );
    const readsOnFirstRender = reads;

    rerender(<JsonValuePreview data={data} previousData={previousData} foldable />);

    expect(reads).toBe(readsOnFirstRender);
  });
  it("renders a first snapshot and empty containers without inventing changes", () => {
    renderWithDesignSystem(<JsonValuePreview data={{ object: {}, array: [], value: null }} />);
    expect(screen.getByText("{}")).toBeTruthy();
    expect(screen.getByText("[]")).toBeTruthy();
    expect(screen.getByText("null")).toBeTruthy();
    expect(screen.queryByTitle("Changed since previous snapshot")).toBeNull();
  });
  it("cuts strings over 200 characters short unless told not to", () => {
    const long = "a".repeat(250);
    const { unmount } = renderWithDesignSystem(<JsonValuePreview data={long} />);
    expect(screen.getByText(`"${"a".repeat(200)}..."`)).toBeTruthy();
    unmount();

    renderWithDesignSystem(<JsonValuePreview data={long} truncateStrings={false} />);
    expect(screen.getByText(`"${long}"`)).toBeTruthy();
  });
});

describe("foldable JSON values", () => {
  const data = { project: { id: "project_1", name: "Langy test" }, traces: ["trace_1"], empty: {} };

  it("draws no fold toggles unless asked to", () => {
    renderWithDesignSystem(<JsonValuePreview data={data} />);
    expect(screen.queryAllByRole("button")).toHaveLength(0);
  });

  it("gives every object and array with children a fold toggle", () => {
    renderWithDesignSystem(<JsonValuePreview data={data} foldable />);
    expect(
      screen.getAllByRole("button").map((button) => button.getAttribute("aria-label")),
    ).toEqual(["Fold value", "Fold project", "Fold traces"]);
  });

  it("hides an object's children when it is folded and shows them again when unfolded", async () => {
    const user = userEvent.setup();
    renderWithDesignSystem(<JsonValuePreview data={data} foldable />);

    await user.click(screen.getByRole("button", { name: "Fold project" }));

    expect(screen.queryByText('"Langy test"')).toBeNull();
    expect(screen.getByText("{…}")).toBeTruthy();
    expect(screen.getByText('"trace_1"')).toBeTruthy();
    const unfold = screen.getByRole("button", { name: "Unfold project" });
    expect(unfold.getAttribute("aria-expanded")).toBe("false");

    await user.click(unfold);

    expect(screen.getByText('"Langy test"')).toBeTruthy();
  });

  it("hides the whole value when the root is folded", async () => {
    const user = userEvent.setup();
    renderWithDesignSystem(<JsonValuePreview data={data} foldable />);

    await user.click(screen.getByRole("button", { name: "Fold value" }));

    expect(screen.queryByText('"project"')).toBeNull();
    expect(screen.getByText("{…}")).toBeTruthy();
  });

  it("folds a dotted key, its look-alike path and an empty key independently", async () => {
    const user = userEvent.setup();
    renderWithDesignSystem(
      <JsonValuePreview data={{ "a.b": { x: 1 }, a: { b: { y: 2 } }, "": { z: 3 } }} foldable />,
    );

    await user.click(screen.getByRole("button", { name: 'Fold ["a.b"]' }));
    await user.click(screen.getByRole("button", { name: 'Fold [""]' }));

    expect(screen.queryByText('"x"')).toBeNull();
    expect(screen.queryByText('"z"')).toBeNull();
    expect(screen.getByText('"y"')).toBeTruthy();
    expect(screen.getByRole("button", { name: "Fold a.b" }).getAttribute("aria-expanded")).toBe(
      "true",
    );
  });

  it("keeps focus on the root toggle as it folds and unfolds", async () => {
    const user = userEvent.setup();
    renderWithDesignSystem(<JsonValuePreview data={data} foldable />);
    screen.getByRole("button", { name: "Fold value" }).focus();

    await user.keyboard("{Enter}");
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Unfold value" }));

    await user.keyboard("{Enter}");
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Fold value" }));
  });

  it("marks a folded root that holds a changed field", async () => {
    const user = userEvent.setup();
    renderWithDesignSystem(
      <JsonValuePreview previousData={{ pending: 12 }} data={{ pending: 8 }} foldable />,
    );

    await user.click(screen.getByRole("button", { name: "Fold value" }));

    expect(screen.getByTitle("Changed since previous snapshot").textContent).toBe("{…}");
  });
});
