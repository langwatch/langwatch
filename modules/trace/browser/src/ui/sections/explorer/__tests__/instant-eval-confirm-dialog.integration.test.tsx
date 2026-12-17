/**
 * @vitest-environment jsdom
 * The confirm dialog a costly Instant Eval run opens: a routed run's price is the most it can cost.
 * @see specs/traces-v2/instant-eval-search.feature
 */
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { cleanup, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { InstantEvalConfirmDialog } from "../instant-eval-confirm-dialog.tsx";

const CONFIRMATION = {
  question: "the user is annoyed",
  rows: 2_000,
  isRowsCapped: false,
  priceUsd: 0.62,
};

function open(confirmation: Parameters<typeof InstantEvalConfirmDialog>[0]["confirmation"]) {
  renderWithDesignSystem(
    <InstantEvalConfirmDialog
      confirmation={confirmation}
      isStarting={false}
      onRun={vi.fn()}
      onSearchWords={vi.fn()}
      onClose={vi.fn()}
    />,
  );
}

describe("given an estimate over the auto-run line", () => {
  afterEach(cleanup);

  describe("when it is a routed run's maximum", () => {
    /** @scenario "A routed run's confirm dialog says the cost is the most it can be" */
    it("reads Cost, at most beside the price", () => {
      open({ ...CONFIRMATION, isPriceMaximum: true });

      expect(screen.getByText("Cost, at most")).toBeInTheDocument();
      expect(screen.getByTestId("instant-eval-price")).toHaveTextContent("0.62 USD");
      expect(screen.queryByText("Estimated cost")).not.toBeInTheDocument();
    });

    /** @scenario "A routed run's confirm dialog says the cost is the most it can be" */
    it("rounds the price up, never down", () => {
      open({ ...CONFIRMATION, priceUsd: 0.6249, isPriceMaximum: true });

      expect(screen.getByTestId("instant-eval-price")).toHaveTextContent("0.63 USD");
    });
  });

  describe("when it is a maximum the CLI also prints", () => {
    /** @scenario "A routed run's confirm dialog says the cost is the most it can be" */
    it.each([
      [0.0013, "0.01 USD"],
      [0.01346683, "0.02 USD"],
      [0.62, "0.62 USD"],
      [0.6249, "0.63 USD"],
    ])("rounds %s up to the cent, as the CLI does", (priceUsd, shown) => {
      open({ ...CONFIRMATION, priceUsd, isPriceMaximum: true });

      expect(screen.getByTestId("instant-eval-price")).toHaveTextContent(shown);
    });
  });

  describe("when it is an ordinary estimate", () => {
    /** @scenario "A routed run's confirm dialog says the cost is the most it can be" */
    it("still reads Estimated cost", () => {
      open(CONFIRMATION);

      expect(screen.getByText("Estimated cost")).toBeInTheDocument();
      expect(screen.queryByText("Cost, at most")).not.toBeInTheDocument();
    });
  });
});

describe("given the dialog has just opened", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  /** @scenario "The confirm dialog opens with Run focused, so Enter runs the judged query" */
  it("puts focus on Run, not on the close button, so Enter does not decline", async () => {
    // jsdom has no layout, so the dialog would find nothing focusable; say every control is shown.
    const shown: DOMRectList = Object.assign([new DOMRect(0, 0, 1, 1)], { item: () => null });
    vi.spyOn(HTMLElement.prototype, "getClientRects").mockReturnValue(shown);
    open(CONFIRMATION);

    await waitFor(() => expect(screen.getByRole("button", { name: "Run" })).toHaveFocus());
  });
});
