/**
 * @vitest-environment jsdom
 * Spec: modules/gateway/specs/langwatch-models-overview.feature
 */
import { LANGWATCH_MODELS_DOCS_URL } from "@langwatch/gateway-contract";
import { cleanup, screen } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it } from "vitest";

import { open } from "./support/overview-fixtures.tsx";

afterEach(cleanup);

const SELF_HOSTED = { isSaas: false, appBaseUrl: "https://app.example" };

describe("given a self-hosted install with the Models pages switched on", () => {
  /** @scenario "A self-hosted install shows no cloud prices, allowance or spend" */
  it("shows the cloud-only line and none of the cloud prices, the allowance or the spend", async () => {
    const rendered = open({ deployment: SELF_HOSTED });

    expect(
      await screen.findByText(/The models API is available on LangWatch cloud\./),
    ).toBeVisible();
    expect(
      screen.getByText(/through LangWatch Connect, which an Enterprise licence enables/),
    ).toBeVisible();
    expect(screen.getByText(/Settings, Connect reports on its state/)).toBeVisible();
    expect(screen.queryByText(/switch Connect on/)).toBeNull();
    expect(screen.queryByTestId("hosted-models")).toBeNull();
    expect(screen.queryByText("Free for Instant, Evals and Judge")).toBeNull();
    expect(screen.queryByText("Spent this month")).toBeNull();
    expect(screen.queryByText(/could not be read/)).toBeNull();
    expect(rendered.calls).toEqual([]);
  });

  /** @scenario "A self-hosted install shows no cloud prices, allowance or spend" */
  it("points to the docs rather than ending on a dead line", async () => {
    open({ deployment: SELF_HOSTED });

    const link = await screen.findByRole("link", { name: /Read the models docs/ });
    expect(link).toHaveAttribute("href", LANGWATCH_MODELS_DOCS_URL);
  });
});
