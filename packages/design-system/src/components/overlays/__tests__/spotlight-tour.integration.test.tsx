/**
 * @vitest-environment jsdom
 *
 * The tour as a person walks it. Spec: packages/design-system/specs/spotlight-tour.feature
 */
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { renderWithDesignSystem } from "../../../testing/index.tsx";
import { SpotlightTour } from "../spotlight-tour.tsx";

const STEPS = [
  { target: "what", text: "Pick the traces." },
  { target: "missing", text: "Not on this page." },
  { target: "test", text: "Try it here." },
];

function renderTour() {
  const onClose = vi.fn();
  renderWithDesignSystem(
    <>
      <div data-tour="what">What</div>
      <div data-tour="test">Test</div>
      <SpotlightTour label="Page tour" steps={STEPS} onClose={onClose} />
    </>,
  );
  return onClose;
}

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(cleanup);

describe("SpotlightTour", () => {
  /** @scenario "A tour lights one part of the page at a time" */
  it("walks the parts on the page, back and forth, and ends on Done", () => {
    const onClose = renderTour();
    const tour = screen.getByRole("dialog", { name: "Page tour" });
    expect(screen.getByTestId("spotlight-tour-spot")).toBeInTheDocument();
    expect(tour).toHaveTextContent("Pick the traces.");
    expect(tour).toHaveTextContent("1 of 2");
    expect(screen.getByRole("button", { name: "Next" })).toHaveFocus();

    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(tour).toHaveTextContent("Try it here.");
    fireEvent.click(screen.getByRole("button", { name: "Back one step" }));
    expect(tour).toHaveTextContent("Pick the traces.");
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  /** @scenario "A tour can be left at any step" */
  it.each([
    ["Skip", () => fireEvent.click(screen.getByRole("button", { name: "Skip" }))],
    ["Escape", () => fireEvent.keyDown(window, { key: "Escape" })],
    ["a click beside the words", () => fireEvent.click(screen.getByTestId("spotlight-tour-away"))],
  ])("ends on %s", (_how, leave) => {
    const onClose = renderTour();
    leave();
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
