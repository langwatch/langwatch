/**
 * @vitest-environment jsdom
 */
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { EvaluatorTypePicker } from "../evaluator-type-picker.tsx";

afterEach(() => {
  cleanup();
});

describe("EvaluatorTypePicker", () => {
  describe("given the expected_answer category", () => {
    /** @scenario Each category contains specific evaluators */
    /** @scenario EvaluatorTypeSelectorDrawer shows evaluators in category */
    it("shows evaluators for the selected category", async () => {
      renderWithDesignSystem(<EvaluatorTypePicker category="expected_answer" onSelect={vi.fn()} />);

      await waitFor(() => {
        expect(screen.getByText(/Exact Match/)).toBeInTheDocument();
      });
      expect(screen.getByText(/matches the expected_output exactly/i)).toBeInTheDocument();
      // Other categories' evaluators do not leak into this one.
      expect(screen.queryByText(/PII Detection/)).not.toBeInTheDocument();
    });
  });

  describe("when selecting an evaluator", () => {
    /** @scenario Select evaluator type opens editor */
    it("calls onSelect with the chosen evaluator type", async () => {
      const user = userEvent.setup();
      const onSelect = vi.fn();
      renderWithDesignSystem(
        <EvaluatorTypePicker category="expected_answer" onSelect={onSelect} />,
      );

      await waitFor(() => {
        expect(screen.getByText(/Exact Match/)).toBeInTheDocument();
      });

      await user.click(screen.getByText(/Exact Match/));

      expect(onSelect).toHaveBeenCalledWith("langevals/exact_match");
    });
  });

  describe("given an organization with no payer for PII checks", () => {
    /** @scenario "A disabled PII evaluator card links to where it is turned on" */
    it("says why on the card, links to Data privacy, and cannot be picked", async () => {
      const onSelect = vi.fn();
      const unavailable = {
        reason: "PII checks are a paid feature on this plan.",
        howToEnable: "An organization admin can accept the price in Settings, Data privacy.",
        link: { label: "Open Data privacy", href: "/settings/data-privacy" },
      };
      renderWithDesignSystem(
        <EvaluatorTypePicker
          category="safety"
          availability={{ "presidio/pii_detection": { unavailable } }}
          onSelect={onSelect}
        />,
      );

      const card = await screen.findByTestId("evaluator-type-presidio-pii_detection");
      expect(card).toHaveTextContent(unavailable.reason);
      expect(screen.getByRole("link", { name: "Open Data privacy" })).toHaveAttribute(
        "href",
        "/settings/data-privacy",
      );
      await userEvent.setup().click(card);
      expect(onSelect).not.toHaveBeenCalled();
    });
  });

  describe("given an organization without a paid plan", () => {
    const availability = {
      "presidio/pii_detection": {
        unavailable: {
          reason: "PII detection needs a paid plan.",
          howToEnable: "Upgrade your plan to use it.",
          upgrade: true,
        },
      },
    };

    /** @scenario "The evaluator drawer tells a free organization that PII detection needs a paid plan" */
    it("disables PII detection, says it needs a paid plan and links to the plans", async () => {
      const onUpgradePlan = vi.fn();
      const onSelect = vi.fn();
      const user = userEvent.setup();
      renderWithDesignSystem(
        <EvaluatorTypePicker
          category="safety"
          availability={availability}
          onSelect={onSelect}
          onUpgradePlan={onUpgradePlan}
        />,
      );

      const card = await screen.findByTestId("evaluator-type-presidio-pii_detection");
      expect(card).toHaveAttribute("data-disabled", "true");
      expect(
        screen.getByTestId("evaluator-type-presidio-pii_detection-unavailable"),
      ).toHaveTextContent("needs a paid plan");

      await user.click(screen.getByTestId("evaluator-type-presidio-pii_detection-cta"));

      expect(onUpgradePlan).toHaveBeenCalled();
      expect(onSelect).not.toHaveBeenCalled();
    });
  });

  describe("given an evaluator id that was retired", () => {
    it("offers no card for it in any category", () => {
      for (const category of ["expected_answer", "llm_judge", "quality", "safety"] as const) {
        renderWithDesignSystem(<EvaluatorTypePicker category={category} onSelect={vi.fn()} />);
      }

      expect(screen.getByTestId("evaluator-type-langevals-exact_match")).toBeInTheDocument();
      for (const retired of [
        "azure-content_safety",
        "openai-moderation",
        "langevals-off_topic",
        "langevals-llm_answer_match",
      ]) {
        expect(screen.queryByTestId(`evaluator-type-${retired}`)).toBeNull();
      }
    });
  });
});
