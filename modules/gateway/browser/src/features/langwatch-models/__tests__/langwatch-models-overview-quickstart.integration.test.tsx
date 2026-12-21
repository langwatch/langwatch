/**
 * @vitest-environment jsdom
 * Spec: modules/gateway/specs/langwatch-models-overview.feature
 */
import { LANGWATCH_MODELS_QUICKSTART_BODY } from "@langwatch/gateway-contract";
import { cleanup, screen, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it } from "vitest";

import { QUICKSTART_BODY_TEXT, quickstartSnippetsOf } from "../model/quickstart-snippets.ts";
import { open } from "./support/overview-fixtures.tsx";

afterEach(cleanup);

describe("given the quickstart", () => {
  /** @scenario "The quickstart is shown where the models API is enabled" */
  it("shows curl, Python and TypeScript with the same body, posting to /v1/decisions", async () => {
    open();

    const tabs = await screen.findByTestId("models-quickstart-tabs");
    expect(
      within(tabs)
        .getAllByRole("tab")
        .map((tab) => tab.textContent),
    ).toEqual(["curl", "Python", "TypeScript"]);
    const snippets = quickstartSnippetsOf({ endpoint: "https://gateway.example/v1/decisions" });
    expect(snippets).toHaveLength(3);
    for (const snippet of snippets) {
      expect(snippet.code.replace(/\s+/g, "")).toContain(QUICKSTART_BODY_TEXT.replace(/\s+/g, ""));
      expect(snippet.code).toContain("https://gateway.example/v1/decisions");
      expect(snippet.code).toContain("LANGWATCH_API_KEY");
      expect(snippet.code).not.toContain("chat/completions");
    }
    expect(JSON.parse(QUICKSTART_BODY_TEXT)).toEqual(LANGWATCH_MODELS_QUICKSTART_BODY);
    expect(screen.getByRole("link", { name: "Create an API key in Settings" })).toHaveAttribute(
      "href",
      "/settings/api-keys",
    );
    expect(
      screen.getByText(/made for one project, with the LangWatch models permission/),
    ).toBeVisible();
  });

  /** @scenario "The quickstart says so when the models API is not enabled" */
  it("says the API is not enabled and shows neither snippet nor key link", async () => {
    open({ flags: { release_langwatch_models_api: false } });

    expect(
      await screen.findByText("The models API is not enabled for this organization yet."),
    ).toBeVisible();
    expect(screen.queryByTestId("models-quickstart-tabs")).toBeNull();
    expect(screen.queryByRole("link", { name: /Create an API key/ })).toBeNull();
  });

  /** @scenario "The quickstart is not shown off LangWatch cloud" */
  it("shows no snippet on a self-hosted deployment", async () => {
    open({ deployment: { isSaas: false, appBaseUrl: "https://app.example" } });

    expect(
      await screen.findByText(/The models API is available on LangWatch cloud\./),
    ).toBeVisible();
    expect(screen.queryByTestId("models-quickstart-tabs")).toBeNull();
  });

  /** @scenario "The quickstart shows a skeleton while the models API flag is unknown" */
  it("shows a skeleton, not either state, while the flag has not answered", async () => {
    open({ flags: {} });

    const card = screen.getByTestId("models-quickstart");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(within(card).queryByText(/not enabled/)).toBeNull();
    expect(screen.queryByTestId("models-quickstart-tabs")).toBeNull();
  });

  it("indents the body to sit under the line that opens it", () => {
    const [, python, typescript] = quickstartSnippetsOf({
      endpoint: "https://g.example/v1/decisions",
    });
    expect(python?.code).toContain("\n    },\n)");
    expect(typescript?.code).toContain("\n  }),\n});");
  });

  it("does not double the version segment of the base address", () => {
    const [curl] = quickstartSnippetsOf({ endpoint: "https://gateway.example/v1/decisions" });
    expect(curl?.code).not.toContain("/v1/v1");
  });
});
