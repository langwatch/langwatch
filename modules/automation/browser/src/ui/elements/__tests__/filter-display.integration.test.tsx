/**
 * @vitest-environment jsdom
 */
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { cleanup, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { FilterDisplay } from "../filter-display.tsx";

const renderFilters = ({
  filters,
  shouldClampValues,
}: {
  filters: Record<string, unknown>;
  shouldClampValues?: boolean;
}) =>
  renderWithDesignSystem(
    <FilterDisplay
      filters={filters}
      hasBorder={true}
      {...(shouldClampValues === undefined ? {} : { shouldClampValues })}
    />,
  );

// One unbreakable token, the shape of a monitor id. Without min-width: 0 on
// the flex child, its min-content width beats the chip's border and the text
// bleeds into the next table column.
const LONG_VALUE = "monitor_SyntheticUnbreakableIdentifierUsedToTestWrapping";

const LONG_FILTER = { "trace_checks.check_id": [LONG_VALUE] };

describe("FilterDisplay", () => {
  afterEach(() => cleanup());

  describe("given a filter value is one long unbreakable token", () => {
    describe("when the chip clamps its values", () => {
      it("lets the value's flex child shrink below its content width", () => {
        renderFilters({ filters: LONG_FILTER });

        const text = screen.getByText(LONG_VALUE);
        // The clamped text box sits inside FilterValue's Box, the flex child of
        // the chip's HStack. Flex children default to min-width: auto, which is
        // the defect: the chip cannot shrink it, so it must opt out.
        const flexChild = text.closest("div")?.parentElement;
        expect(flexChild).toBeTruthy();
        const style = getComputedStyle(flexChild!);
        expect(style.minWidth).toBe("0px");
        expect(style.overflow).toBe("hidden");
      });

      it("keeps the value clamped to one line inside the chip", () => {
        renderFilters({ filters: LONG_FILTER });

        const text = screen.getByText(LONG_VALUE);
        const clamped = getComputedStyle(text.closest("div")!);
        expect(clamped.webkitLineClamp).toBe("1");
      });
    });

    // The graph filter indicator renders this inside a tooltip, where clamping
    // hides the rest of the value behind a hover the user cannot perform.
    describe("when clamping is turned off", () => {
      it("wraps the value instead of clamping it to one line", () => {
        renderFilters({ filters: LONG_FILTER, shouldClampValues: false });

        const style = getComputedStyle(screen.getByText(LONG_VALUE));
        // Asserted as absent rather than "not 1": a negative assertion would
        // also pass if the styles had never applied at all.
        expect(style.webkitLineClamp).toBe("");
        expect(style.overflow).toBe("");
      });

      it("breaks mid-token so an unbreakable id cannot run past its container", () => {
        renderFilters({ filters: LONG_FILTER, shouldClampValues: false });

        const style = getComputedStyle(screen.getByText(LONG_VALUE));
        expect(style.overflowWrap).toBe("anywhere");
        expect(style.minWidth).toBe("0px");
      });
    });
  });

  describe("given a keyed metadata filter", () => {
    /** @scenario "A keyed filter chip names its key" */
    it("names the key it reads", () => {
      renderFilters({ filters: { "metadata.value": { plan: ["true"] } } });

      expect(screen.getByText("Metadata · plan")).toBeInTheDocument();
      expect(screen.getByText("true")).toBeInTheDocument();
    });
  });

  describe("given a keyed filter whose key is one long unbreakable token", () => {
    const LONG_KEY_FILTER = { "evaluations.passed": { [LONG_VALUE]: ["0", "false"] } };

    /** @scenario "A long key wraps inside its filter chip" */
    it("lets the label shrink and break mid-token inside the chip", () => {
      renderFilters({ filters: LONG_KEY_FILTER, shouldClampValues: false });

      const style = getComputedStyle(screen.getByText(new RegExp(LONG_VALUE)));
      expect(style.minWidth).toBe("0px");
      expect(style.overflowWrap).toBe("anywhere");
    });

    it("wraps the value onto its own line rather than squeezing it", () => {
      renderFilters({ filters: LONG_KEY_FILTER, shouldClampValues: false });

      const row = screen.getByText(new RegExp(LONG_VALUE)).parentElement!;
      expect(row).toContainElement(screen.getByText("0, false"));
      expect(getComputedStyle(row).flexWrap).toBe("wrap");
      expect(getComputedStyle(row).minWidth).toBe("0px");
      expect(getComputedStyle(row).columnGap).toBe("var(--chakra-spacing-2)");
    });
  });

  describe("given a keyed filter stored as a bare list", () => {
    /** @scenario "A keyed filter stored without its key is flagged as never matching" */
    it("renders a warning chip instead of a valid-looking one", () => {
      renderFilters({ filters: { "metadata.value": ["true"] } });

      expect(screen.getByTestId("unkeyed-filter-chip")).toHaveTextContent(
        "never matches: needs a metadata key",
      );
      expect(screen.queryByText("true")).toBeNull();
    });
  });

  describe("given a stored evaluation state no evaluation reports", () => {
    /** @scenario "A stored condition that can never match is flagged in the list and the view" */
    it("renders a warning chip naming the value", () => {
      renderFilters({ filters: { "evaluations.state": { "monitor-1": ["Error_Message"] } } });

      expect(screen.getByTestId("unmatchable-filter-chip")).toHaveTextContent(
        "never matches: Error_Message",
      );
    });

    /** @scenario "A stored condition that can never match is flagged in the list and the view" */
    it("keeps a live alternative visible and marks only the dead value", () => {
      renderFilters({
        filters: { "evaluations.state": { "monitor-1": ["processed", "Error_Message"] } },
      });

      const chip = screen.getByTestId("unmatchable-filter-chip");
      expect(chip).toHaveTextContent("processed, Error_Message");
      expect(chip).toHaveTextContent("never matches, ignored: Error_Message");
    });

    /** @scenario "A stored condition that can never match is flagged in the list and the view" */
    it("flags an empty stored state as (empty)", () => {
      renderFilters({ filters: { "evaluations.state": { "monitor-1": [""] } } });

      expect(screen.getByTestId("unmatchable-filter-chip")).toHaveTextContent(
        "never matches: (empty)",
      );
    });
  });
});
