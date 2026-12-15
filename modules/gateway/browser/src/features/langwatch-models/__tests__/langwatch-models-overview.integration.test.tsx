/**
 * @vitest-environment jsdom
 * Spec: modules/gateway/specs/langwatch-models-overview.feature
 */
import { LANGWATCH_MODELS_QUICKSTART_BODY } from "@langwatch/gateway-contract";
import { LANGWATCH_HOSTED_MODELS } from "@langwatch/model-provider-contract";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";

import { fakeGatewayHost } from "../../../testing.tsx";
import { hostedModelPriceOf } from "../model/hosted-model-price.ts";
import { QUICKSTART_BODY_TEXT, quickstartSnippetsOf } from "../model/quickstart-snippets.ts";
import LangWatchModelsOverviewScreen from "../ui/sections/langwatch-models-overview.screen.tsx";
import { type ProcedureAnswer, renderModelsScreen } from "./support/models-test-providers.tsx";
import { SwitchingOrganization } from "./support/switching-organization.tsx";

const READ = {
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
  organization,
  deployment = {
    isSaas: true,
    appBaseUrl: "https://app.example",
    gatewayBaseUrl: "https://gateway.example/v1",
  },
}: {
  answer?: ProcedureAnswer;
  flags?: Record<string, boolean | undefined>;
  organization?: null;
  deployment?: { isSaas: boolean; appBaseUrl: string; gatewayBaseUrl?: string };
} = {}) {
  return renderModelsScreen({
    screen: <LangWatchModelsOverviewScreen />,
    answer,
    flags,
    host: fakeGatewayHost({
      permissions: ["gatewayUsage:view"],
      deployment,
      ...(organization === void 0 ? {} : { organization }),
    }),
  });
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("given an administrator opens the Models overview", () => {
  /** @scenario "The cards equal the hosted model list" */
  it("shows one card for each hosted model, in catalogue order, with its name, id and description", () => {
    open();

    const cards = within(screen.getByTestId("hosted-models")).getAllByTestId(/^hosted-model-/);
    expect(cards).toHaveLength(LANGWATCH_HOSTED_MODELS.length);
    LANGWATCH_HOSTED_MODELS.forEach((model, place) => {
      const card = within(cards[place]!);
      expect(card.getByText(model.label)).toBeVisible();
      expect(cards[place]).toHaveTextContent(model.id);
      expect(card.getByText(model.description)).toBeVisible();
    });
  });

  /** @scenario "A price that is an average says it is an average" */
  it("shows each model's price as the list has it, and says which are averages", () => {
    open();

    for (const model of LANGWATCH_HOSTED_MODELS) {
      const card = within(screen.getByTestId(`hosted-model-${model.job}`));
      const { amounts, per } = hostedModelPriceOf({
        price: model.listedPrice,
        today: "2026-12-15",
      });
      for (const { amount } of amounts) expect(card.getByText(amount)).toBeVisible();
      expect(card.getByText(per)).toBeVisible();
    }
    for (const job of ["evals", "judge"]) {
      expect(
        within(screen.getByTestId(`hosted-model-${job}`)).getByText(
          "Average per 1M input tokens, output included",
        ),
      ).toBeVisible();
    }
  });

  /** @scenario "A price not charged yet says when it starts" */
  it("dates Judge's price for long calls while it is not charged, and drops the date after", () => {
    vi.useFakeTimers({ now: new Date("2026-12-31T23:59:59Z"), toFake: ["Date"] });
    open();
    const note = "Starts 1 January 2027. Costs less until then.";
    const judge = () => within(screen.getByTestId("hosted-model-judge"));
    expect(judge().getByText(note)).toBeVisible();

    cleanup();
    vi.setSystemTime(new Date("2027-01-01T00:00:00Z"));
    open();
    expect(judge().queryByText(note)).toBeNull();
    expect(judge().getByText("from 8,000 input tokens")).toBeVisible();
  });

  /** @scenario "A model id wraps only after its slash" */
  it("keeps each part of a model id on one line", () => {
    open();

    for (const { id, job } of LANGWATCH_HOSTED_MODELS) {
      const code = screen.getByTestId(`hosted-model-${job}`).querySelector("code")!;
      const parts = [...code.querySelectorAll("span")];
      expect(code.textContent).toBe(id);
      expect(parts.map((part) => part.textContent).join("")).toBe(id);
      expect(parts.map((part) => part.textContent)).toEqual(id.split(/(?<=\/)/));
      for (const part of parts) expect(part).toHaveStyle({ whiteSpace: "nowrap" });
    }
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
      expect(snippet.code.replace(/\s+/g, "")).toContain(QUICKSTART_BODY_TEXT.replace(/\s+/g, ""));
      expect(snippet.code).toContain("https://gateway.example/v1/decisions");
      expect(snippet.code).toContain("LANGWATCH_API_KEY");
      expect(snippet.code).not.toContain("chat/completions");
    }
    expect(JSON.parse(QUICKSTART_BODY_TEXT)).toEqual(LANGWATCH_MODELS_QUICKSTART_BODY);
    expect(screen.getByRole("link", { name: "Create an API key" })).toHaveAttribute(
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
    expect(screen.queryByRole("link", { name: "Create an API key" })).toBeNull();
  });

  /** @scenario "The quickstart is not shown off LangWatch cloud" */
  it("shows no snippet on a self-hosted deployment", async () => {
    open({ deployment: { isSaas: false, appBaseUrl: "https://app.example" } });

    expect(
      await screen.findByText("The models API is available on LangWatch cloud."),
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

describe("given the summary strip", () => {
  /** @scenario "The free allowance is shown when the organization has one" */
  it("says what it is free for, with what is left of what", async () => {
    open();

    const tile = await screen.findByText("0.62 of 1.00 USD left");
    expect(tile).toBeVisible();
    expect(screen.getByText("Free for Instant, Evals and Judge")).toBeVisible();
  });

  /** @scenario "No allowance shows nothing" */
  it("leaves the allowance out when the organization has none", async () => {
    open({ answer: answers({ allowance: null }) });

    await screen.findByText("Spent this month");
    await waitFor(() => expect(screen.queryByText("Free for Instant, Evals and Judge")).toBeNull());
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
    await waitFor(() => expect(screen.queryByText("Free for Instant, Evals and Judge")).toBeNull());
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

  /** @scenario "A failed refetch hides the month's old figure" */
  it("drops the old month figure when a later read fails", async () => {
    let down = false;
    const rendered = open({
      answer: (call) => {
        if (down && call.path === "gatewayUsage.langwatchModels") throw new Error("down");
        return answers()(call);
      },
    });
    await screen.findByText("12.50 USD");

    down = true;
    await rendered.queryClient.refetchQueries({ queryKey: [["gatewayUsage", "langwatchModels"]] });

    expect(await screen.findByText("Spend this month could not be read just now.")).toBeVisible();
    expect(screen.queryByText("12.50 USD")).toBeNull();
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

describe("given a state that is not known yet", () => {
  /** @scenario "With no organization yet the strip shows skeletons, not failures" */
  it("shows skeletons and no could-not-be-read line before the organization is known", async () => {
    const rendered = open({ organization: null });

    expect(screen.getAllByText(/Spent this month|Free for Instant, Evals and Judge/)).toHaveLength(
      2,
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByText(/could not be read/)).toBeNull();
    expect(rendered.calls).toHaveLength(0);
  });

  /** @scenario "Figures wait until the organization in the address is selected" */
  it("draws no figure of the organization left behind while ?org is still to be applied", async () => {
    const rendered = renderModelsScreen({
      screen: (
        <SwitchingOrganization>
          <LangWatchModelsOverviewScreen />
        </SwitchingOrganization>
      ),
      answer: answers(),
      flags: { release_langwatch_models_api: true },
      host: fakeGatewayHost({
        permissions: ["gatewayUsage:view"],
        query: { org: "new-co" },
        deployment: {
          isSaas: true,
          appBaseUrl: "https://app.example",
          gatewayBaseUrl: "https://gateway.example/v1",
        },
      }),
    });
    const strip = within(screen.getByTestId("models-summary-strip"));

    // The answers come at once; only the switch is slow.
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(strip.queryByText(/USD/)).toBeNull();
    expect(strip.getAllByText(/Spent this month|Free for Instant, Evals and Judge/)).toHaveLength(
      2,
    );
    expect(screen.queryByTestId("models-quickstart-tabs")).toBeNull();
    expect(rendered.calls).toHaveLength(0);

    fireEvent.click(screen.getByText("switch lands"));
    expect(await strip.findByText("12.50 USD")).toBeVisible();
    expect(await strip.findByText("0.62 of 1.00 USD left")).toBeVisible();
    expect(await screen.findByTestId("models-quickstart-tabs")).toBeVisible();
  });

  /** @scenario "A member's month spend says it covers their projects" */
  it("tells a member the month's spend covers their projects only", async () => {
    open({
      answer: (call) =>
        call.path === "gatewayUsage.langwatchModels"
          ? { ...READ, coverage: "visible_projects" }
          : answers()(call),
    });

    expect(await screen.findByTestId("models-spend-partial-note")).toHaveTextContent(
      "covers the projects you have access to",
    );
  });

  it("says nothing of coverage to an administrator", async () => {
    open();

    await screen.findByText("Spent this month");
    expect(screen.queryByTestId("models-spend-partial-note")).toBeNull();
  });
});
