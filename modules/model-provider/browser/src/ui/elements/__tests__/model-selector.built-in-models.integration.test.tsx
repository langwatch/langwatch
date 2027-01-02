/**
 * @vitest-environment jsdom
 * @see modules/instant-eval/specs/instant-eval-judge-model.feature
 */
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { findDecisionModel } from "@langwatch/model-provider-contract";
import { cleanup, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@langwatch/browser-host/use-organization-team-project", () => ({
  useOrganizationTeamProject: () => ({ project: { id: "proj-1" } }),
}));

// The reason rides on the trigger, so a test reads it without driving a hover jsdom
// never completes. The same stand-in model-costs-screen's suite uses.
vi.mock("@langwatch/design-system/tooltip", () => ({
  Tooltip: ({ children, content }: { children?: ReactNode; content?: string }) => (
    <span data-tooltip={content}>{children}</span>
  ),
}));

// The project's stored providers, per test; empty unless a test enables one.
const storedProviders: { current: unknown[] } = { current: [] };

vi.mock("../../../behavior/model-provider-api.ts", () => ({
  api: {
    modelProvider: {
      listAllForProjectForFrontend: {
        useQuery: () => ({ data: storedProviders.current, isLoading: false }),
      },
    },
  },
}));

import { LLMModelDisplay } from "../llm-model-display.tsx";
import { ModelSelector } from "../model-selector.tsx";

const BUILT_IN = { value: "langwatch/instant-preview", label: "LangWatch Instant (preview)" };
const OWN_DECISION_BUILT_IN = {
  value: "openai/decisions:gpt-6-luna",
  label: "gpt-6-luna",
};
const UNSTORED_PROVIDER_BUILT_IN = { value: "cloudflare/decisions:clef", label: "Clef" };

afterEach(() => {
  cleanup();
  storedProviders.current = [];
});

const STORED_OPENAI = { provider: "openai", enabled: true, customModels: null };

/** The struck-through label is the refusal mark; only the chosen value ever carries it. */
function isStruckThrough(label: string): boolean {
  return screen
    .getAllByText(label)
    .some((node) => getComputedStyle(node).textDecoration.includes("line-through"));
}

/** The reason a member reads by pointing at the refusal mark. */
function reasonShown(): string {
  const mark = screen.getByText(/Update needed/i).closest("[data-tooltip]");

  return mark?.getAttribute("data-tooltip") ?? "";
}

describe("<ModelSelector/>", () => {
  describe("given a project with no model provider", () => {
    describe("when the picker is handed a built-in model", () => {
      it("lists the built-in model instead of the empty state", () => {
        renderWithDesignSystem(
          <ModelSelector
            model=""
            options={["openai/gpt-5-mini"]}
            onChange={() => undefined}
            builtInModels={[BUILT_IN]}
          />,
        );

        const listbox = screen.getByRole("listbox", { hidden: true });
        expect(within(listbox).getByText("LangWatch Instant (preview)")).toBeInTheDocument();
        expect(screen.queryByTestId("no-models-configured-callout")).not.toBeInTheDocument();
      });
    });

    describe("when the picker is handed no built-in model", () => {
      it("keeps the empty state", () => {
        renderWithDesignSystem(
          <ModelSelector model="" options={["openai/gpt-5-mini"]} onChange={() => undefined} />,
        );

        expect(screen.getByTestId("no-models-configured-callout")).toBeInTheDocument();
      });
    });
  });

  describe("given a stored provider and a built-in model carrying its prefix", () => {
    it("heads one built-in group, apart from that provider's own group", () => {
      storedProviders.current = [STORED_OPENAI];

      renderWithDesignSystem(
        <ModelSelector
          model=""
          options={["openai/gpt-5-mini"]}
          onChange={() => undefined}
          builtInModels={[BUILT_IN, OWN_DECISION_BUILT_IN]}
        />,
      );

      const listbox = screen.getByRole("listbox", { hidden: true });
      expect(within(listbox).getAllByText("Decision models")).toHaveLength(1);
      expect(within(listbox).getByText("OpenAI")).toBeInTheDocument();
    });
  });

  describe("given a surface that names the built-in models itself", () => {
    /** @scenario "LangWatch Evals is listed under LangWatch in the LLM judge" */
    it("heads the built-in group with that name", () => {
      storedProviders.current = [STORED_OPENAI];

      renderWithDesignSystem(
        <ModelSelector
          model=""
          options={["openai/gpt-5-mini"]}
          onChange={() => undefined}
          builtInModels={[BUILT_IN]}
          builtInModelsHeading="LangWatch"
        />,
      );

      const listbox = screen.getByRole("listbox", { hidden: true });
      expect(within(listbox).getByText("LangWatch")).toBeInTheDocument();
      expect(within(listbox).queryByText("Decision models")).not.toBeInTheDocument();
      expect(within(listbox).getByText("OpenAI")).toBeInTheDocument();
    });
  });

  describe("given decision models the server titles from the catalogue", () => {
    /** @scenario "The picker names a decision model by its catalogue title, an LLM by its id" */
    it("titles each Decisions row Decisions API with its catalogue line, and leaves the LLM as its id", () => {
      storedProviders.current = [STORED_OPENAI];
      const decisionModels = ["openai/decisions:gpt-6-luna", "azure/decisions:gpt-6-luna"].map(
        (id) => ({ value: id, label: findDecisionModel(id)?.label ?? id }),
      );

      renderWithDesignSystem(
        <ModelSelector
          model=""
          options={["openai/gpt-6-luna"]}
          onChange={() => undefined}
          builtInModels={decisionModels}
        />,
      );

      const listbox = screen.getByRole("listbox", { hidden: true });
      const rows = within(listbox).getAllByRole("option", { hidden: true });
      const rowFor = (value: string) => rows.find((row) => row.dataset.value === value);
      const openai = rowFor("openai/decisions:gpt-6-luna");
      const azure = rowFor("azure/decisions:gpt-6-luna");
      for (const row of [openai, azure]) {
        expect(row).toHaveTextContent("Decisions API");
        expect(row).not.toHaveTextContent("(gpt-6-luna)");
        expect(row?.querySelector("svg, img")).not.toBeNull();
      }
      expect(openai).toHaveTextContent("OpenAI's Decisions API, on your OpenAI key.");
      const llm = rowFor("openai/gpt-6-luna");
      expect(llm?.textContent).toBe("gpt-6-luna");
      expect(within(llm!).queryByTestId("model-option-subtitle")).not.toBeInTheDocument();
    });
  });

  describe("given a chosen built-in model whose prefix heads no group of the project's", () => {
    it("shows its label and asks for no update", () => {
      storedProviders.current = [STORED_OPENAI];

      renderWithDesignSystem(
        <ModelSelector
          model={UNSTORED_PROVIDER_BUILT_IN.value}
          options={["openai/gpt-5-mini"]}
          onChange={() => undefined}
          builtInModels={[BUILT_IN, UNSTORED_PROVIDER_BUILT_IN]}
        />,
      );

      expect(screen.queryByText(/Update needed/i)).not.toBeInTheDocument();
      expect(isStruckThrough(UNSTORED_PROVIDER_BUILT_IN.label)).toBe(false);
    });
  });

  describe("given a chosen decision model the picker no longer offers", () => {
    const renderUnoffered = () => {
      storedProviders.current = [STORED_OPENAI];

      renderWithDesignSystem(
        <ModelSelector
          model={OWN_DECISION_BUILT_IN.value}
          options={["openai/gpt-5-mini"]}
          onChange={() => undefined}
          builtInModels={[BUILT_IN]}
        />,
      );
    };

    /** @scenario "A judge holding a decision model nobody offers any more asks for an update" */
    it("asks for an update even though its provider is stored", () => {
      renderUnoffered();

      expect(screen.getByText(/Update needed/i)).toBeInTheDocument();
    });

    /** @scenario "A decision model nobody offers tells the member to pick another model" */
    it("asks for another model, never for a provider that is already stored", () => {
      renderUnoffered();

      expect(reasonShown()).not.toMatch(/re-add the provider/i);
      expect(reasonShown()).toMatch(/no longer available to this project/i);
    });
  });

  describe("given a chosen model whose provider the project has not stored", () => {
    /** @scenario "A model whose provider is not enabled still asks for the provider" */
    it("keeps asking for the provider", () => {
      storedProviders.current = [STORED_OPENAI];

      renderWithDesignSystem(
        <ModelSelector
          model="anthropic/claude-sonnet-4-6"
          options={["openai/gpt-5-mini", "anthropic/claude-sonnet-4-6"]}
          onChange={() => undefined}
          builtInModels={[BUILT_IN]}
        />,
      );

      expect(reasonShown()).toMatch(/anthropic provider isn't enabled here\. Re-add the provider/i);
    });
  });
});

describe("<LLMModelDisplay/>", () => {
  describe("given a chosen built-in model", () => {
    it("shows its label and asks for no update", async () => {
      renderWithDesignSystem(
        <LLMModelDisplay model="langwatch/instant-preview" builtInModels={[BUILT_IN]} />,
      );

      expect(await screen.findByText("LangWatch Instant (preview)")).toBeInTheDocument();
      expect(screen.queryByText(/Update needed/i)).not.toBeInTheDocument();
    });
  });

  describe("given a judge stored with an earlier LangWatch model id", () => {
    it("shows the renamed model's label and asks for no update", async () => {
      renderWithDesignSystem(
        <LLMModelDisplay model="langwatch/instant-evals" builtInModels={[BUILT_IN]} />,
      );

      expect(await screen.findByText("LangWatch Instant (preview)")).toBeInTheDocument();
      expect(screen.queryByText("langwatch/instant-evals")).not.toBeInTheDocument();
      expect(screen.queryByText(/Update needed/i)).not.toBeInTheDocument();
    });
  });

  describe("given the judge picker's one hosted model on the written id", () => {
    const ROUTER_OFF = [{ value: "langwatch/instant-evals", label: "LangWatch Instant (preview)" }];
    const ROUTER_ON = [
      { value: "langwatch/instant-evals", label: "LangWatch Evals (preview)" },
      { value: "langwatch/instant-preview", label: "LangWatch Instant (preview)" },
    ];

    /** @scenario "A judge stored with the earlier id shows as LangWatch Instant (preview) where routing is off" */
    it("names a judge on langwatch/instant-evals LangWatch Instant (preview) with the router flag off", async () => {
      renderWithDesignSystem(
        <LLMModelDisplay model="langwatch/instant-evals" builtInModels={ROUTER_OFF} />,
      );

      expect(await screen.findByText("LangWatch Instant (preview)")).toBeInTheDocument();
      expect(screen.queryByText(/Update needed/i)).not.toBeInTheDocument();
    });

    /** @scenario "A judge saved on the old id shows LangWatch Evals (preview) where routing is on" */
    it("names a judge on langwatch/instant-evals LangWatch Evals (preview) with the router flag on", async () => {
      renderWithDesignSystem(
        <LLMModelDisplay model="langwatch/instant-evals" builtInModels={ROUTER_ON} />,
      );

      expect(await screen.findByText("LangWatch Evals (preview)")).toBeInTheDocument();
      expect(screen.queryByText(/Update needed/i)).not.toBeInTheDocument();
    });

    /** @scenario "A judge on the LangWatch Instant (preview) id keeps its name where routing is on" */
    it("names a judge on langwatch/instant-preview LangWatch Instant (preview) with the router flag on", async () => {
      renderWithDesignSystem(
        <LLMModelDisplay model="langwatch/instant-preview" builtInModels={ROUTER_ON} />,
      );

      expect(await screen.findByText("LangWatch Instant (preview)")).toBeInTheDocument();
      expect(screen.queryByText("LangWatch Evals (preview)")).not.toBeInTheDocument();
    });
  });

  describe("given a built-in model whose prefix heads no group of the project's", () => {
    it("shows its label and asks for no update", async () => {
      storedProviders.current = [STORED_OPENAI];

      renderWithDesignSystem(
        <LLMModelDisplay
          model={UNSTORED_PROVIDER_BUILT_IN.value}
          builtInModels={[BUILT_IN, UNSTORED_PROVIDER_BUILT_IN]}
        />,
      );

      expect(await screen.findByText(UNSTORED_PROVIDER_BUILT_IN.label)).toBeInTheDocument();
      expect(screen.queryByText(/Update needed/i)).not.toBeInTheDocument();
    });
  });

  describe("given a decision model the picker no longer offers", () => {
    /** @scenario "A judge holding a decision model nobody offers any more asks for an update" */
    it("asks for an update even though its provider is stored", async () => {
      storedProviders.current = [STORED_OPENAI];

      renderWithDesignSystem(
        <LLMModelDisplay model={OWN_DECISION_BUILT_IN.value} builtInModels={[BUILT_IN]} />,
      );

      expect(await screen.findByText(/Update needed/i)).toBeInTheDocument();
    });

    /** @scenario "A decision model nobody offers tells the member to pick another model" */
    it("asks for another model, never for a provider that is already stored", async () => {
      storedProviders.current = [STORED_OPENAI];

      renderWithDesignSystem(
        <LLMModelDisplay model={OWN_DECISION_BUILT_IN.value} builtInModels={[BUILT_IN]} />,
      );

      expect(await screen.findByText(/Update needed/i)).toBeInTheDocument();

      expect(reasonShown()).not.toMatch(/re-add the provider/i);
      expect(reasonShown()).toMatch(/no longer available to this project/i);
    });
  });

  describe("given a model whose provider the project has not stored", () => {
    /** @scenario "A model whose provider is not enabled still asks for the provider" */
    it("keeps asking for the provider", async () => {
      storedProviders.current = [STORED_OPENAI];

      renderWithDesignSystem(
        <LLMModelDisplay model="anthropic/claude-sonnet-4-6" builtInModels={[BUILT_IN]} />,
      );

      expect(await screen.findByText(/Update needed/i)).toBeInTheDocument();

      expect(reasonShown()).toMatch(/anthropic provider isn't enabled here\. Re-add the provider/i);
    });
  });
});
