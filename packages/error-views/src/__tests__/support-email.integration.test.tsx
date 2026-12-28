/**
 * @vitest-environment jsdom
 * @see specs/auth/sign-up-screening.feature
 */
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { cleanup, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { HandledErrorAlert, HandledErrorState } from "../views.tsx";

afterEach(cleanup);

const HELD = { data: { error: { code: "account_under_review", httpStatus: 403 } } };

describe("given a refusal because the account is being reviewed", () => {
  /** @scenario "A held person can email support from the message" */
  it.each([
    ["inline alert", HandledErrorAlert],
    ["whole page", HandledErrorState],
  ])("links the support address in the %s", (_surface, View) => {
    renderWithDesignSystem(<View error={HELD} />);

    expect(screen.getByRole("link", { name: "support@langwatch.ai" }).getAttribute("href")).toBe(
      "mailto:support@langwatch.ai",
    );
  });
});
