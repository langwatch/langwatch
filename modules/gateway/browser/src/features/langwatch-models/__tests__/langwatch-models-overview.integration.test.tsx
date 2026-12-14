/**
 * @vitest-environment jsdom
 * Spec: modules/gateway/specs/langwatch-models-overview.feature
 */
import { LANGWATCH_MODELS_QUICKSTART_BODY } from "@langwatch/gateway-contract";
import { LANGWATCH_HOSTED_MODELS } from "@langwatch/model-provider-contract";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it } from "vitest";

import { fakeGatewayHost } from "../../../testing.tsx";
import { QUICKSTART_BODY_TEXT, quickstartSnippetsOf } from "../model/quickstart-snippets.ts";
import LangWatchModelsOverviewScreen from "../ui/sections/langwatch-models-overview.screen.tsx";
import { type ProcedureAnswer, renderModelsScreen } from "./support/models-test-providers.tsx";

const READ = {
  outcome: "read",
  coverage: "organization",
  totalUsd: "12.5",
  totalCalls: 10,
  byDay: [],
  byModel: [],
  byProject: [],
};

function answers({
  allowance = { budgetUsd: 1, remainingUsd: 0.62 },
}: { allowance?: { budgetUsd: number; remainingUsd: number } | null } = {}): ProcedureAnswer {
  return ({ path }) => {
    if (path === "instantEval.freeAllowance") return { allowance };
    if (path === "gatewayUsage.langwatchModels") return READ;
    throw new Error(`unexpected ${path}`);
  };
}

function open({
  answer = answers(),
  flags = { release_langwatch_models_api: true },
  deployment = {
    isSaas: true,
    appBaseUrl: "https://app.example",
    gatewayBaseUrl: "https://gateway.example/v1",
  },
}: {
  answer?: ProcedureAnswer;
  flags?: Record<string, boolean>;
  deployment?: { isSaas: boolean; appBaseUrl: string; gatewayBaseUrl?: string };
} = {}) {
  return renderModelsScreen({
    screen: <LangWatchModelsOverviewScreen />,
    answer,
    flags,
    host: fakeGatewayHost({ permissions: ["gatewayUsage:view"], deployment }),
  });
}

afterEach(() => cleanup());

describe("given an administrator opens the Models overview", () => {
  /** @scenario "The cards equal the hosted model list" */
  it("shows one card for each hosted model, in catalogue order, with its name, id and description", () => {
    open();

    const cards = within(screen.getByTestId("hosted-models")).getAllByTestId(/^hosted-model-/);
    expect(cards).toHaveLength(LANGWATCH_HOSTED_MODELS.length);
    LANGWATCH_HOSTED_MODELS.forEach((model, place) => {
      const card = within(cards[place]!);
      expect(card.getByText(model.label)).toBeVisible();
      expect(card.getByText(model.id)).toBeVisible();
      expect(card.getByText(model.description)).toBeVisible();
    });
  });

  /** @scenario "A price that is an average says it is an average" */
  it("words each price as its model's listing is", () => {
    open();

    const text = (job: string) => screen.getByTestId(`hosted-model-${job}`).textContent;
    expect(text("evals")).toContain("About 0.13 / 0.65 USD, average per 1M input / output tokens");
    expect(text("judge")).toContain("average per 1M input / output tokens");
    expect(text("instant")).toContain("0.055 USD per 1M input tokens, output free");
    expect(text("pii")).toContain("0.50 USD per 1M characters");
  });

  /** @scenario "Judge has no API affordance" */
  it("gives the Judge card no Copy id button and says it is not available through the API", () => {
    open();

    const judge = within(screen.getByTestId("hosted-model-judge"));
    expect(judge.queryByRole("button", { name: /Copy .* id/ })).toBeNull();
    expect(judge.getByText("Used inside LangWatch. Not available through the API.")).toBeVisible();
    expect(
      within(screen.getByTestId("hosted-model-instant")).getByRole("button", {
        name: /Copy .* id/,
      }),
    ).toBeVisible();
  });

  /** @scenario "No credit balance is shown anywhere" */
  it("shows no credit balance, top-up or zero balance", async () => {
    open();

    await screen.findByText("Spent this month");
    expect(screen.queryByTestId("models-credit-slot")).toBeNull();
    expect(screen.queryByText(/credit|top.?up|balance/i)).toBeNull();
  });
});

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
      expect(snippet.code).toContain(QUICKSTART_BODY_TEXT);
      expect(snippet.code).toContain("https://gateway.example/v1/decisions");
      expect(snippet.code).toContain("LANGWATCH_API_KEY");
      expect(snippet.code).not.toContain("chat/completions");
    }
    expect(JSON.parse(QUICKSTART_BODY_TEXT)).toEqual(LANGWATCH_MODELS_QUICKSTART_BODY);
    expect(screen.getByRole("link", { name: "API keys" })).toHaveAttribute(
      "href",
      "/settings/api-keys",
    );
    expect(screen.getByText(/made for one project, with permission to call models/)).toBeVisible();
  });

  /** @scenario "The quickstart says so when the models API is not enabled" */
  it("says the API is not enabled and shows neither snippet nor key link", async () => {
    open({ flags: {} });

    expect(
      await screen.findByText("The models API is not enabled for this organization yet."),
    ).toBeVisible();
    expect(screen.queryByTestId("models-quickstart-tabs")).toBeNull();
    expect(screen.queryByRole("link", { name: "API keys" })).toBeNull();
  });

  /** @scenario "The quickstart is not shown off LangWatch cloud" */
  it("shows no snippet on a self-hosted deployment", async () => {
    open({ deployment: { isSaas: false, appBaseUrl: "https://app.example" } });

    expect(
      await screen.findByText("The models API is not enabled for this organization yet."),
    ).toBeVisible();
    expect(screen.queryByTestId("models-quickstart-tabs")).toBeNull();
  });

  it("does not double the version segment of the base address", () => {
    const [curl] = quickstartSnippetsOf({ endpoint: "https://gateway.example/v1/decisions" });
    expect(curl?.code).not.toContain("/v1/v1");
  });
});

describe("given the summary strip", () => {
  /** @scenario "The free allowance is shown when the organization has one" */
  it("says Free for evals with what is left of what", async () => {
    open();

    const tile = await screen.findByText("0.62 of 1.00 USD left");
    expect(tile).toBeVisible();
    expect(screen.getByText("Free for evals")).toBeVisible();
  });

  /** @scenario "No allowance shows nothing" */
  it("leaves the allowance out when the organization has none", async () => {
    open({ answer: answers({ allowance: null }) });

    await screen.findByText("Spent this month");
    await waitFor(() => expect(screen.queryByText("Free for evals")).toBeNull());
    expect(screen.queryByText(/could not be read/)).toBeNull();
  });

  /** @scenario "A failed allowance read is left out, not shown as zero" */
  it("leaves a failed allowance out with one line and still shows the rest", async () => {
    open({
      answer: (call) => {
        if (call.path === "instantEval.freeAllowance") throw new Error("down");
        return answers()(call);
      },
    });

    expect(await screen.findByText("The free allowance could not be read just now.")).toBeVisible();
    await waitFor(() => expect(screen.queryByText("Free for evals")).toBeNull());
    expect(await screen.findByText("Spent this month")).toBeVisible();
    expect(screen.getByTestId("hosted-models")).toBeVisible();
  });

  /** @scenario "Month spend that cannot be read is not zero" */
  it("leaves the month's spend out with one line, not a zero", async () => {
    open({
      answer: (call) => {
        if (call.path === "gatewayUsage.langwatchModels") throw new Error("down");
        return answers()(call);
      },
    });

    expect(await screen.findByText("Spend this month could not be read just now.")).toBeVisible();
    expect(screen.queryByText("Spent this month")).toBeNull();
    await waitFor(() => expect(screen.queryByText(/\$0\.00|USD 0/)).toBeNull());
  });

  it("reads the month's usage once, for whole UTC days, from the first of the month", async () => {
    const rendered = open();

    await screen.findByText("Spent this month");
    const usageCalls = rendered.calls.filter(
      (call) => call.path === "gatewayUsage.langwatchModels",
    );
    expect(usageCalls).toHaveLength(1);
    const input = usageCalls[0]?.input as {
      organizationId: string;
      fromDay: string;
      toDay: string;
    };
    expect(input.organizationId).toBe("org-1");
    expect(input.fromDay).toMatch(/^\d{4}-\d{2}-01$/);
    expect(input.toDay >= input.fromDay).toBe(true);
  });
});
