/**
 * @vitest-environment jsdom
 * A fieldset defaults to `min-width: min-content`, so one long value name
 * widened the whole section past the sidebar and hid every row's trailing slots.
 */

import { DesignSystemProvider } from "@langwatch/design-system/provider";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Activity } from "lucide-react";
import { afterEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";

vi.mock("../../../../../features/facet/behavior/use-facet-search.ts", () => ({
  useFacetSearch: () => ({ values: [], totalDistinct: 0, isLoading: false }),
}));

import type { FacetItem } from "../../../../../behavior/explorer/filter-sidebar/types.ts";
import { FacetSection } from "../facet-section.tsx";

const ITEMS: FacetItem[] = [
  {
    value: "eval-a",
    label: "Support agent follows its rules and its tone",
    count: 4400,
    dimmed: false,
  },
  { value: "eval-b", label: "Topics", count: 5000, dimmed: false },
];

const renderInactiveRowExtras = (item: FacetItem) => ({
  trailing: <button type="button" aria-label={`Show breakdown of ${item.value}`} />,
  below: null,
});

afterEach(cleanup);

describe("<FacetSection /> in a narrow sidebar", () => {
  describe("given an evaluator whose name is wider than the sidebar", () => {
    describe("when the evaluator section is open", () => {
      /** @scenario "A long evaluator name never pushes the count and chevron out of the sidebar" */
      it("lets the section and every row shrink to the sidebar, so no name sets its width", async () => {
        const user = userEvent.setup();
        render(
          <DesignSystemProvider forcedTheme="light">
            <FacetSection
              title="EVALUATOR"
              icon={Activity}
              field="evaluator"
              items={ITEMS}
              getValueState={() => "neutral"}
              onToggle={vi.fn()}
              onExclude={vi.fn()}
              renderInactiveRowExtras={renderInactiveRowExtras}
            />
          </DesignSystemProvider>,
        );
        await user.click(screen.getByText("EVALUATOR"));
        expect(screen.getByLabelText("Show breakdown of eval-a")).toBeInTheDocument();

        const fieldsets = Array.from(document.querySelectorAll("fieldset"));
        expect(fieldsets.length).toBeGreaterThan(ITEMS.length);
        for (const fieldset of fieldsets) {
          expect(getComputedStyle(fieldset).minWidth).toMatch(/^0(px)?$/);
        }
      });
    });
  });
});
