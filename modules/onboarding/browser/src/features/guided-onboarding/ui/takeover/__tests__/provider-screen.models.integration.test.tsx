/**
 * @vitest-environment jsdom
 * The provider screen with LangWatch offered, over the REAL connect hook and a fake API: choosing
 * LangWatch shows an information panel, and continuing records a skip and nothing else.
 * Spec: specs/features/onboarding/guided-welcome-takeover.feature
 */
import { DesignSystemProvider } from "@langwatch/design-system/provider";
import type * as InstantEvalClient from "@langwatch/instant-eval-client";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";

const emitMock = vi.fn();
const recordProvider = vi.fn().mockResolvedValue(undefined);
const recordProviderSkipped = vi.fn();
const setRoleAssignment = vi.fn().mockResolvedValue(undefined);
const allowance = vi.hoisted((): { value: { budgetUsd: number; remainingUsd: number } | null } => ({
  value: null,
}));

vi.mock("react-contextual-analytics", () => ({
  useAnalytics: () => ({ emit: emitMock }),
}));

vi.mock("../../../../../behavior/onboarding-api.ts", () => ({
  onboardingApi: {
    modelProvider: {
      getAllForProjectForFrontend: {
        useQuery: () => ({ refetch: async () => ({ data: {} }) }),
      },
      setRoleAssignmentForScope: {
        useMutation: () => ({ mutateAsync: setRoleAssignment }),
      },
    },
    onboarding: {
      recordProvider: { useMutation: () => ({ mutateAsync: recordProvider, isPending: false }) },
      recordProviderSkipped: {
        useMutation: () => ({ mutateAsync: recordProviderSkipped, isPending: false }),
      },
    },
  },
}));

vi.mock("@langwatch/instant-eval-client", async (importOriginal) => ({
  ...(await importOriginal<typeof InstantEvalClient>()),
  instantEvalClient: {
    instantEval: {
      freeAllowance: { useQuery: () => ({ data: { allowance: allowance.value } }) },
    },
  },
}));

vi.mock("../../../../../behavior/lent-edit-model-provider-form.tsx", () => ({
  LentEditModelProviderForm: ({ providerKey }: { providerKey: string }) => (
    <div data-testid="stub-form">{providerKey}</div>
  ),
}));

import { ProviderScreen } from "../provider-screen.tsx";

function screenUi({
  modelsOffered,
  onSkip = vi.fn(),
  onContinueFailed = vi.fn(),
}: {
  modelsOffered?: boolean;
  onSkip?: () => void;
  onContinueFailed?: (error: unknown) => void;
} = {}) {
  return (
    <DesignSystemProvider forcedTheme="light">
      <ProviderScreen
        picksCount={1}
        organizationId="org_1"
        projectId="project_1"
        fading={false}
        onConnected={vi.fn()}
        onSkip={onSkip}
        onContinueFailed={onContinueFailed}
        {...(modelsOffered === undefined ? {} : { modelsOffered })}
      />
    </DesignSystemProvider>
  );
}

function renderScreen(props: Parameters<typeof screenUi>[0] = {}) {
  return render(screenUi(props));
}

async function marks() {
  const group = await screen.findByRole("group", { name: "AI provider" }, { timeout: 8000 });
  return within(group);
}

describe("ProviderScreen with LangWatch", () => {
  beforeEach(() => {
    emitMock.mockClear();
    recordProvider.mockClear();
    setRoleAssignment.mockClear();
    recordProviderSkipped.mockReset().mockResolvedValue(undefined);
    allowance.value = null;
  });
  afterEach(cleanup);

  /** @scenario "LangWatch is the first mark while Codex stays selected" */
  it("draws LangWatch first while Codex stays the pressed mark", async () => {
    renderScreen({ modelsOffered: true });
    const buttons = (await marks()).getAllByRole("button");
    expect(buttons[0]).toHaveAccessibleName("LangWatch");
    expect(buttons[0]).toHaveAttribute("aria-pressed", "false");
    expect(buttons[1]).toHaveAccessibleName("Codex");
    expect(buttons[1]).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("stub-form")).toHaveTextContent("openai_codex");
  }, 10000);

  /** @scenario "With either flag off, or while the flags load, the value and provider screens are as before" */
  it("has no LangWatch mark when it is not offered", async () => {
    renderScreen();
    const buttons = (await marks()).getAllByRole("button");
    expect(buttons[0]).toHaveAccessibleName("Codex");
    expect(screen.queryByRole("button", { name: "LangWatch" })).not.toBeInTheDocument();
  }, 10000);

  /** @scenario "The LangWatch panel says Langy still needs a chat model" */
  it("says Langy still needs a chat model and shows no credential form", async () => {
    renderScreen({ modelsOffered: true });
    fireEvent.click((await marks()).getByRole("button", { name: "LangWatch" }));
    const panel = screen.getByTestId("langwatch-models-panel");
    expect(within(panel).getByText("Langy still needs a chat model.")).toBeInTheDocument();
    expect(panel).toHaveTextContent(
      "Pick a provider above, or connect one later in Langy's panel.",
    );
    expect(screen.queryByTestId("stub-form")).not.toBeInTheDocument();
    expect(emitMock).toHaveBeenCalledWith("selected", "provider", { provider: "langwatch" });
  }, 10000);

  /** @scenario "The free amount is shown only when the organization has one" */
  it.each([
    [1, "Free for Instant, Evals and Judge: 1.00 of 1.00 USD left"],
    [0.999993, "Free for Instant, Evals and Judge: 0.999 of 1.00 USD left"],
  ])(
    "words the live allowance as the Models page does, with %s left",
    async (left, line) => {
      allowance.value = { budgetUsd: 1, remainingUsd: left };
      renderScreen({ modelsOffered: true });
      fireEvent.click((await marks()).getByRole("button", { name: "LangWatch" }));
      expect(screen.getByTestId("langwatch-allowance")).toHaveTextContent(line);
    },
    10000,
  );

  /** @scenario "The free amount is shown only when the organization has one" */
  it.each([
    ["nothing is left", { budgetUsd: 1, remainingUsd: 0 }],
    ["no allowance bounds the organization", null],
  ])(
    "shows no allowance line when %s",
    async (_, value) => {
      allowance.value = value;
      renderScreen({ modelsOffered: true });
      fireEvent.click((await marks()).getByRole("button", { name: "LangWatch" }));
      expect(screen.queryByTestId("langwatch-allowance")).not.toBeInTheDocument();
    },
    10000,
  );

  /** @scenario "Continuing with LangWatch records the provider as skipped and nothing else" */
  it("records the skip and nothing else, then lands", async () => {
    const onSkip = vi.fn();
    renderScreen({ modelsOffered: true, onSkip });
    fireEvent.click((await marks()).getByRole("button", { name: "LangWatch" }));
    fireEvent.click(screen.getByRole("button", { name: "Continue without a chat model" }));

    await waitFor(() => expect(onSkip).toHaveBeenCalledTimes(1));
    expect(recordProviderSkipped).toHaveBeenCalledWith({ organizationId: "org_1" });
    expect(recordProvider).not.toHaveBeenCalled();
    expect(setRoleAssignment).not.toHaveBeenCalled();
    expect(emitMock).toHaveBeenCalledWith("selected", "provider", { provider: "langwatch" });
    expect(emitMock).toHaveBeenCalledWith("clicked", "continue_langwatch_models");
    expect(emitMock).not.toHaveBeenCalledWith("connected", "provider", expect.anything());
  }, 10000);

  /** @scenario "the LangWatch choice on the provider step is tracked as a choice, never as a connection" */
  it("emits the choice and the continue click, never a connected provider", async () => {
    renderScreen({ modelsOffered: true });
    fireEvent.click((await marks()).getByRole("button", { name: "LangWatch" }));
    fireEvent.click(screen.getByRole("button", { name: "Continue without a chat model" }));
    await waitFor(() =>
      expect(emitMock).toHaveBeenCalledWith("clicked", "continue_langwatch_models"),
    );
    expect(emitMock).toHaveBeenCalledWith("selected", "provider", { provider: "langwatch" });
    expect(emitMock.mock.calls.some(([verb]) => verb === "connected")).toBe(false);
  }, 10000);

  /** @scenario "A failed save of the LangWatch choice keeps the person on the provider screen" */
  it("reports the failure, stays on the screen and lets the person try again", async () => {
    const failure = new Error("nope");
    recordProviderSkipped.mockRejectedValueOnce(failure);
    const onSkip = vi.fn();
    const onContinueFailed = vi.fn();
    renderScreen({ modelsOffered: true, onSkip, onContinueFailed });
    fireEvent.click((await marks()).getByRole("button", { name: "LangWatch" }));
    fireEvent.click(screen.getByRole("button", { name: "Continue without a chat model" }));

    await waitFor(() => expect(onContinueFailed).toHaveBeenCalledWith(failure));
    expect(onSkip).not.toHaveBeenCalled();
    const again = screen.getByRole("button", { name: "Continue without a chat model" });
    await waitFor(() => expect(again).toBeEnabled());
    expect(screen.getByTestId("langwatch-models-panel")).toBeInTheDocument();
  }, 10000);

  /** @scenario "A flag that answers after the question is typed does not change the cards" */
  it("adds no LangWatch mark when the flags answer after the line has typed", async () => {
    const { rerender } = renderScreen({ modelsOffered: false });
    await marks();
    rerender(screenUi({ modelsOffered: true }));
    expect(screen.queryByRole("button", { name: "LangWatch" })).not.toBeInTheDocument();
  }, 10000);

  /** @scenario "A flag that answers after the question is typed does not change the cards" */
  it("keeps the LangWatch mark and its open panel when the flags go off after typing", async () => {
    const { rerender } = renderScreen({ modelsOffered: true });
    fireEvent.click((await marks()).getByRole("button", { name: "LangWatch" }));
    rerender(screenUi({ modelsOffered: false }));
    expect(screen.getByRole("button", { name: "LangWatch" })).toBeInTheDocument();
    expect(screen.getByTestId("langwatch-models-panel")).toBeInTheDocument();
  }, 10000);
});
