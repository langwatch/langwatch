/**
 * @vitest-environment jsdom
 * @see packages/design-system/specs/menu-shape.feature
 */
import "@testing-library/jest-dom/vitest";
import { cleanup, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { renderWithDesignSystem } from "../../../testing/index.tsx";
import { Menu } from "../menu.tsx";

afterEach(cleanup);

describe("given a menu with two radio groups", () => {
  /** @scenario "A titled radio group tells its pick" */
  it("names the titled group and tells its pick", async () => {
    const onPick = vi.fn();
    renderWithDesignSystem(
      <Menu.Root open>
        <Menu.Content>
          <Menu.RadioItemGroup value="traces">
            <Menu.RadioItem value="traces">Traces</Menu.RadioItem>
          </Menu.RadioItemGroup>
          <Menu.RadioItemGroup
            title="Datasets"
            value="traces"
            onValueChange={({ value }) => onPick(value)}
          >
            <Menu.RadioItem value="refunds">Refund questions</Menu.RadioItem>
          </Menu.RadioItemGroup>
        </Menu.Content>
      </Menu.Root>,
    );

    const group = screen.getByRole("group", { name: "Datasets" });
    await userEvent.click(within(group).getByRole("menuitemradio", { name: "Refund questions" }));

    expect(onPick).toHaveBeenCalledWith("refunds");
  });
});
