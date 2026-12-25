/**
 * The one note every trace view shows when its span read was cut (langwatch/tasks#325).
 * @vitest-environment jsdom
 * Spec: modules/trace/specs/trace-view-span-read-cut.feature
 */
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { cleanup, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import "@testing-library/jest-dom/vitest";

import { SpanReadCutNote } from "../span-read-cut-note.tsx";

const CUT = { shownSpanCount: 512, totalSpanCount: 4000 };

describe("<SpanReadCutNote/>", () => {
  afterEach(cleanup);

  describe("given a read that held every span", () => {
    /** @scenario "A trace that fits the span read is not marked as cut" */
    it("renders nothing", () => {
      const { container } = renderWithDesignSystem(
        <SpanReadCutNote truncation={null} kind="list" />,
      );

      expect(container).toBeEmptyDOMElement();
    });
  });

  describe("given a cut read shown as a list of steps", () => {
    /** @scenario "A view listing a cut span list says how many steps it shows" */
    it("says how many steps it shows of how many the trace holds", () => {
      renderWithDesignSystem(<SpanReadCutNote truncation={CUT} kind="list" />);

      expect(screen.getByText("Showing 512 of 4,000 steps.")).toBeInTheDocument();
    });
  });

  describe("given a cut read a view was built from", () => {
    /** @scenario "A view built from a cut span list says what it was built from" */
    it("says the view was built from the first steps", () => {
      renderWithDesignSystem(<SpanReadCutNote truncation={CUT} kind="derived" />);

      expect(screen.getByText("Built from the first 512 of 4,000 steps.")).toBeInTheDocument();
    });
  });

  describe("given a cut read under a correction's diff", () => {
    /** @scenario "The correction diff says later steps are kept but not shown" */
    it("says later corrections are kept but not shown", () => {
      renderWithDesignSystem(<SpanReadCutNote truncation={CUT} kind="diff" />);

      expect(
        screen.getByText(
          "Showing 512 of 4,000 steps. Corrections to later steps are kept but not shown here.",
        ),
      ).toBeInTheDocument();
    });
  });
});
