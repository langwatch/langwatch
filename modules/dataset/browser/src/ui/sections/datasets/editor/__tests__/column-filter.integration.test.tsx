/**
 * @vitest-environment jsdom
 * The header funnel at the filter count limit.
 * Spec: specs/datasets/dataset-review-table.feature
 */
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { cleanup, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ColumnFilterHeaderExtra, ColumnFilterProvider } from "../column-filter.tsx";

afterEach(cleanup);

const fifty = Array.from({ length: 50 }, (_, i) => ({
  column: `c${i}`,
  operator: "contains" as const,
  value: "x",
}));

const renderFunnel = (column: string) =>
  renderWithDesignSystem(
    <ColumnFilterProvider
      value={{
        columnFilters: fifty,
        offeredFor: () => ["a"],
        disabled: false,
        onOpen: vi.fn(),
        onApply: vi.fn(),
        onRemove: vi.fn(),
        sort: undefined,
        onSortChange: vi.fn(),
      }}
    >
      <ColumnFilterHeaderExtra column={column} />
    </ColumnFilterProvider>,
  );

describe("given 50 column filters are set", () => {
  /** @scenario At most 50 column filters are accepted */
  it("explains the limit on a column without a filter and disables adding one", async () => {
    const user = userEvent.setup();
    renderFunnel("extra");

    await user.click(screen.getByRole("button", { name: "Filter extra" }));

    expect(await screen.findByText(/at most 50 filters/i)).toBeVisible();
    expect(screen.getByRole("button", { name: "Apply" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "a" })).toBeDisabled();
  });

  /** @scenario At most 50 column filters are accepted */
  it("lets a column that has a filter change or remove it", async () => {
    const user = userEvent.setup();
    renderFunnel("c3");

    await user.click(screen.getByRole("button", { name: "Filter c3" }));

    expect(await screen.findByRole("button", { name: "Apply" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Remove filter" })).toBeEnabled();
    expect(screen.queryByText(/at most 50 filters/i)).toBeNull();
  });
});
