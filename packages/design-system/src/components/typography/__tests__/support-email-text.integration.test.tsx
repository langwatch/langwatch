/**
 * @vitest-environment jsdom
 * @see packages/design-system/specs/support-email-text.feature
 */
import "@testing-library/jest-dom/vitest";
import { cleanup, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { renderWithDesignSystem } from "../../../testing/index.tsx";
import { SupportEmailText } from "../support-email-text.tsx";

afterEach(cleanup);

describe("given a sentence shown through SupportEmailText", () => {
  /** @scenario "The support address in a sentence opens a new email" */
  it("links the support address and keeps the words around it", () => {
    renderWithDesignSystem(
      <p data-testid="sentence">
        <SupportEmailText>Questions? Email support@langwatch.ai.</SupportEmailText>
      </p>,
    );

    expect(screen.getByRole("link", { name: "support@langwatch.ai" })).toHaveAttribute(
      "href",
      "mailto:support@langwatch.ai",
    );
    expect(screen.getByTestId("sentence").textContent).toBe(
      "Questions? Email support@langwatch.ai.",
    );
  });

  /** @scenario "Other addresses stay plain text" */
  it.each(["sam.jones@acme.io", "ops-support@langwatch.ai", "support@langwatch.ai.example"])(
    "does not link %s",
    (address) => {
      renderWithDesignSystem(<SupportEmailText>{`Invited ${address}.`}</SupportEmailText>);

      expect(screen.queryByRole("link")).toBeNull();
      expect(screen.getByText(`Invited ${address}.`)).toBeInTheDocument();
    },
  );
});
