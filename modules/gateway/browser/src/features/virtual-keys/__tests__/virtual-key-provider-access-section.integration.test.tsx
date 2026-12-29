/**
 * @vitest-environment jsdom
 * Provider access: all/none master checkbox stores wildcard or clears selection.
 * Spec: specs/ai-gateway/governance/vk-provider-access.feature
 */
import { DesignSystemTestProvider } from "@langwatch/design-system/testing";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { type ReactNode, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { OrgModelProvider } from "../model/eligible-model-providers.ts";
import {
  ALL_PROVIDERS,
  type ProviderAccessValue,
  VirtualKeyProviderAccessSection,
} from "../ui/blocks/virtual-key-provider-access-section.tsx";

const Wrapper = ({ children }: { children: ReactNode }) => (
  <DesignSystemTestProvider>{children}</DesignSystemTestProvider>
);

const ORG_ID = "org-acme";
const TEAM_ID = "team-platform";
const PROJECT_ID = "project-doc-chat";

const availableTeams = [{ id: TEAM_ID, name: "platform" }];
const availableProjects = [{ id: PROJECT_ID, name: "Doc Chat · platform", teamId: TEAM_ID }];
const projectScope = [{ scopeType: "PROJECT" as const, scopeId: PROJECT_ID }];

const ORG_PROVIDER_ID = "mp-org-alpha";
const PROJECT_PROVIDER_ID = "mp-proj-beta";

const orgProvider: OrgModelProvider = {
  id: ORG_PROVIDER_ID,
  name: "Alpha Org",
  provider: "openai",
  enabled: true,
  scopes: [{ scopeType: "ORGANIZATION", scopeId: ORG_ID }],
  models: ["gpt-6-luna"],
};

const projectProvider: OrgModelProvider = {
  id: PROJECT_PROVIDER_ID,
  name: "Beta Project",
  provider: "openai",
  enabled: true,
  scopes: [{ scopeType: "PROJECT", scopeId: PROJECT_ID }],
  models: ["gpt-6-luna"],
};

/**
 * Controlled harness: holds the value the way a drawer does, and forwards each
 * change to a spy so a test can assert both the payload and the re-rendered
 * state after an interaction.
 */
function Harness({
  initial,
  onChange,
  providers = [orgProvider, projectProvider],
}: {
  initial: ProviderAccessValue;
  onChange?: (next: ProviderAccessValue) => void;
  providers?: OrgModelProvider[];
}) {
  const [value, setValue] = useState<ProviderAccessValue>(initial);
  return (
    <Wrapper>
      <VirtualKeyProviderAccessSection
        value={value}
        onChange={(next) => {
          onChange?.(next);
          setValue(next);
        }}
        scopes={projectScope}
        organizationId={ORG_ID}
        organizationName="Acme"
        availableTeams={availableTeams}
        availableProjects={availableProjects}
        providers={providers}
      />
    </Wrapper>
  );
}

describe("VirtualKeyProviderAccessSection", () => {
  afterEach(() => cleanup());

  describe("given a provider that lists a model it has shut down", () => {
    const providers = [{ ...orgProvider, models: ["gpt-5", "gpt-6-luna"] }];
    const openModels = () =>
      userEvent.click(screen.getByTestId(`vk-provider-${ORG_PROVIDER_ID}-models-toggle`));

    describe("when the key has no model limit", () => {
      /** @scenario A new virtual key cannot be limited to a model that was shut down */
      it("lists the models that still answer and not that one", async () => {
        render(<Harness initial={ALL_PROVIDERS} providers={providers} />);
        await openModels();

        expect(screen.getByTestId("vk-model-openai/gpt-6-luna")).toBeInTheDocument();
        expect(screen.queryByTestId("vk-model-openai/gpt-5")).not.toBeInTheDocument();
      });
    });

    describe("when the key is already limited to it", () => {
      /** @scenario A virtual key already limited to a model that was shut down can drop it */
      it("lists it ticked and takes it off the key when unticked", async () => {
        const onChange = vi.fn();
        render(
          <Harness
            initial={{ ...ALL_PROVIDERS, modelsAllowed: ["openai/gpt-5", "openai/gpt-6-luna"] }}
            onChange={onChange}
            providers={providers}
          />,
        );
        await openModels();
        expect(screen.getByRole("checkbox", { name: "gpt-5" })).toBeChecked();

        await userEvent.click(screen.getByTestId("vk-model-openai/gpt-5"));

        expect(onChange).toHaveBeenLastCalledWith(
          expect.objectContaining({ modelsAllowed: ["openai/gpt-6-luna"] }),
        );
      });
    });
  });

  describe("given a Mistral provider listing names Mistral's API does not serve", () => {
    const mistral = {
      ...orgProvider,
      provider: "mistral",
      models: ["mistral-5-nano", "mistral-nemo", "devstral-2512"],
    };
    const openModels = () =>
      userEvent.click(screen.getByTestId(`vk-provider-${ORG_PROVIDER_ID}-models-toggle`));

    /** @scenario A key's model limits offer only names the provider serves, keeping ticked ones */
    it("leaves out a renamed and a retired name, unless the key is already limited to it", async () => {
      render(<Harness initial={ALL_PROVIDERS} providers={[mistral]} />);
      await openModels();

      expect(screen.getByTestId("vk-model-mistral/mistral-5-nano")).toBeInTheDocument();
      expect(screen.queryByTestId("vk-model-mistral/mistral-nemo")).not.toBeInTheDocument();
      expect(screen.queryByTestId("vk-model-mistral/devstral-2512")).not.toBeInTheDocument();
      cleanup();

      render(
        <Harness
          initial={{ ...ALL_PROVIDERS, modelsAllowed: ["mistral/mistral-nemo"] }}
          providers={[mistral]}
        />,
      );
      await openModels();
      expect(screen.getByRole("checkbox", { name: "mistral-nemo" })).toBeChecked();
    });
  });

  describe("given the master 'All providers' checkbox", () => {
    describe("when the box is unchecked", () => {
      /** @scenario Unchecking All providers clears the selection */
      it("clears the selection and asks for a provider", async () => {
        const onChange = vi.fn();
        render(<Harness initial={ALL_PROVIDERS} onChange={onChange} />);

        await userEvent.click(screen.getByTestId("vk-providers-all"));

        expect(onChange).toHaveBeenLastCalledWith(
          expect.objectContaining({ allProviders: false, providerIds: [] }),
        );
        // The checkbox writes its input's checked state in an effect after the re-render.
        await waitFor(() => {
          expect(screen.getByRole("checkbox", { name: "Alpha Org" })).not.toBeChecked();
          expect(screen.getByRole("checkbox", { name: "Beta Project" })).not.toBeChecked();
        });
        expect(screen.getByTestId("vk-providers-invalid")).toHaveTextContent(
          "Select at least one provider, or allow all providers.",
        );
      });
    });

    describe("when the box is checked", () => {
      it("stores the wildcard", async () => {
        const onChange = vi.fn();
        render(
          <Harness
            initial={{
              allProviders: false,
              providerIds: [],
              modelsAllowed: [],
            }}
            onChange={onChange}
          />,
        );

        await userEvent.click(screen.getByTestId("vk-providers-all"));

        expect(onChange).toHaveBeenLastCalledWith(
          expect.objectContaining({ allProviders: true, providerIds: [] }),
        );
      });
    });
  });
});
