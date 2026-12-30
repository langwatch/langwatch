/**
 * @vitest-environment jsdom
 */
import { formatCost } from "@langwatch/design-system/metric-value-formatters";
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { type BatchTargetOutput } from "../../batch-evaluation-results.types.ts";
import { BatchTargetCell } from "../batch-target-cell.tsx";

const targetOutput = (output: Record<string, unknown>): BatchTargetOutput => ({
  targetId: "target-1",
  output,
  cost: null,
  duration: null,
  error: null,
  traceId: null,
  evaluatorResults: [],
});

afterEach(() => {
  cleanup();
});

describe("given a cell whose output changed after it first rendered", () => {
  describe("when the output is copied", () => {
    it("copies the output on screen, not the first one", () => {
      const writeText = vi.fn().mockResolvedValue(void 0);
      Object.defineProperty(navigator, "clipboard", {
        value: { writeText },
        configurable: true,
      });

      const { rerender } = renderWithDesignSystem(
        <BatchTargetCell targetOutput={targetOutput({ output: "first answer" })} />,
      );
      rerender(<BatchTargetCell targetOutput={targetOutput({ output: "second answer" })} />);

      fireEvent.pointerEnter(screen.getByTestId("target-cell-target-1"));
      fireEvent.click(screen.getByTestId("copy-output-target-1"));

      expect(writeText).toHaveBeenCalledWith("second answer");
    });
  });
});

describe("given a row whose target and evaluator each reported a cost", () => {
  /** @scenario "The row's cost badge shows the total and names the split" */
  it("shows the total cost and names the split in its tooltip", async () => {
    renderWithDesignSystem(
      <BatchTargetCell
        targetOutput={{
          ...targetOutput({ output: "answer" }),
          cost: 0.002,
          evaluatorResults: [
            { evaluatorId: "judge", evaluatorName: "Judge", status: "processed", cost: 0.003 },
          ],
        }}
      />,
    );

    fireEvent.pointerEnter(screen.getByTestId("target-cell-target-1"));
    const badge = screen.getByTestId("cost-target-1");
    expect(badge.textContent).toBe(formatCost(0.005));

    fireEvent.pointerEnter(badge);
    fireEvent.focus(badge);
    expect(
      await screen.findByText(
        `Cost: ${formatCost(0.005)} (target ${formatCost(0.002)}, evaluations ${formatCost(0.003)})`,
      ),
    ).toBeTruthy();
  });
});
