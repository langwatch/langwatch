// @vitest-environment jsdom
/**
 * The annotation lists' period picker with no range applied.
 * @see modules/annotation/specs/annotations-list-selection.feature
 */
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import "@testing-library/jest-dom/vitest";
import { cleanup, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PeriodPicker } from "../period-picker.tsx";

afterEach(cleanup);

const DAY_MS = 24 * 60 * 60 * 1000;

describe("the annotation period picker", () => {
  describe("given a queue page with no range picked, starting edits from the last 30 days", () => {
    /** @scenario "A queue page with no range picked reads and marks All time" */
    it("reads All time, marks All time and no preset, and leaves the fields empty", async () => {
      const now = Date.now();
      renderWithDesignSystem(
        <PeriodPicker
          period={{ startDate: new Date(now - 30 * DAY_MS), endDate: new Date(now) }}
          mode="relative"
          isAllTime
          setPeriod={vi.fn()}
          setRelativePeriod={vi.fn()}
          clearPeriod={vi.fn()}
        />,
      );

      await userEvent.click(screen.getByRole("button", { name: /All time/ }));

      expect(screen.getByRole("button", { name: "All time", current: true })).toHaveAttribute(
        "data-selected",
      );
      expect(screen.getByRole("button", { name: "Last 30 days" })).not.toHaveAttribute(
        "aria-current",
      );
      expect(screen.getByLabelText("Start date")).toHaveValue("");
      expect(screen.getByLabelText("End date")).toHaveValue("");
    });
  });
});
