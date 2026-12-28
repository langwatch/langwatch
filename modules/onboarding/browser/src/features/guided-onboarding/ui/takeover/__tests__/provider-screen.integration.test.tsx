/**
 * @vitest-environment jsdom
 * @see specs/features/onboarding/guided-welcome-takeover.feature
 */
import { DesignSystemProvider } from "@langwatch/design-system/provider";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import type { ComponentProps } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";

import type * as TypewriterModule from "../typewriter.tsx";

const emitMock = vi.fn();
const onSavedMock = vi.fn();
const skipMock = vi.fn().mockResolvedValue(undefined);

vi.mock("react-contextual-analytics", () => ({
  useAnalytics: () => ({ emit: emitMock }),
}));

vi.mock("../../../behavior/use-guided-provider-connect.ts", () => ({
  useGuidedProviderConnect: () => ({ onSaved: onSavedMock, skip: skipMock, isSaving: false }),
}));

vi.mock("../../../../../behavior/lent-edit-model-provider-form.tsx", () => ({
  LentEditModelProviderForm: ({
    providerKey,
    onSaved,
  }: {
    providerKey: string;
    onSaved: (saved: { chatModel?: string }) => Promise<void>;
  }) => (
    <div data-testid="stub-form">
      {providerKey}
      <button type="button" onClick={() => void onSaved({ chatModel: "m" })}>
        stub-save
      </button>
    </div>
  ),
}));

// The real typewriter at no delay: the marks still wait for typing to finish, never on the clock.
vi.mock("../typewriter.tsx", async () => {
  const actual = await vi.importActual<typeof TypewriterModule>("../typewriter.tsx");
  return {
    Typewriter: (props: ComponentProps<typeof actual.Typewriter>) => (
      <actual.Typewriter {...props} speed={0} startDelay={0} />
    ),
  };
});

import { ProviderScreen } from "../provider-screen.tsx";

function renderScreen(onSkip = vi.fn(), picksCount = 1) {
  return render(
    <DesignSystemProvider forcedTheme="light">
      <ProviderScreen
        picksCount={picksCount}
        organizationId="org_1"
        projectId="project_1"
        fading={false}
        onConnected={vi.fn()}
        onSkip={onSkip}
      />
    </DesignSystemProvider>,
  );
}

describe("ProviderScreen", () => {
  beforeEach(() => {
    emitMock.mockClear();
    onSavedMock.mockClear();
    skipMock.mockClear();
  });

  afterEach(() => {
    cleanup();
  });

  /** @scenario "The chat-provider step offers only chat providers" */
  it("offers only chat providers: no LangWatch mark or panel, and the skip link is there", async () => {
    renderScreen();
    const group = await screen.findByRole("group", { name: "AI provider" }, { timeout: 8000 });
    expect(within(group).queryByRole("button", { name: /langwatch/i })).not.toBeInTheDocument();
    expect(screen.queryByTestId("langwatch-models-panel")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Skip Guided Tour" })).toBeInTheDocument();
  }, 10000);

  it("types the line and announces the screen was viewed", async () => {
    renderScreen();
    await waitFor(
      () => expect(screen.getByTestId("provider-line")).toHaveTextContent(/connect an AI provider/),
      { timeout: 8000 },
    );
    expect(emitMock).toHaveBeenCalledWith("viewed", "provider");
  }, 10000);

  it("offers the marks as one group with the first provider pressed", async () => {
    renderScreen();
    // The marks stay aria-hidden until the line has finished typing, as on main.
    const group = await screen.findByRole("group", { name: "AI provider" }, { timeout: 8000 });
    const marks = within(group).getAllByRole("button");
    expect(marks[0]).toHaveAttribute("aria-pressed", "true");
    expect(marks[1]).toHaveAttribute("aria-pressed", "false");
  }, 10000);

  it("reports a failed save as a failed provider event", async () => {
    onSavedMock.mockRejectedValueOnce(new Error("nope"));
    renderScreen();
    screen.getByText("stub-save").click();
    await waitFor(() =>
      expect(emitMock).toHaveBeenCalledWith("failed", "provider", {
        provider: "openai_codex",
        code: "save_failed",
      }),
    );
  });

  it("switches the credential panel to the picked provider", async () => {
    renderScreen();
    screen.getByText("Anthropic").click();
    expect(emitMock).toHaveBeenCalledWith("selected", "provider", { provider: "anthropic" });
    await waitFor(() => expect(screen.getByTestId("stub-form")).toHaveTextContent("anthropic"));
  });

  it("asks before skipping, then records the skip and calls onSkip", async () => {
    const onSkip = vi.fn();
    renderScreen(onSkip);
    screen.getByText("Skip Guided Tour").click();
    expect(await screen.findByText("Skip anyway")).toBeInTheDocument();
    screen.getByText("Skip anyway").click();
    await waitFor(() => expect(skipMock).toHaveBeenCalled());
    await waitFor(() => expect(onSkip).toHaveBeenCalled());
  });

  /** @scenario Langy says "that up" for one pick and "those up" for several */
  it("says that up for one pick and those up for several", async () => {
    const { unmount } = renderScreen(vi.fn(), 1);
    await waitFor(
      () =>
        expect(screen.getByTestId("provider-line")).toHaveTextContent(
          "Awesome! I'll help you set that up.",
        ),
      { timeout: 8000 },
    );
    unmount();
    renderScreen(vi.fn(), 2);
    await waitFor(
      () =>
        expect(screen.getByTestId("provider-line")).toHaveTextContent(
          "Awesome! I'll help you set those up.",
        ),
      { timeout: 8000 },
    );
  }, 20000);

  /** @scenario "Skip Guided Tour asks the user to confirm" */
  it("asks once, with the two choices", async () => {
    renderScreen();
    screen.getByText("Skip Guided Tour").click();
    const dialog = await screen.findByRole("dialog");
    expect(emitMock).toHaveBeenCalledWith("clicked", "skip_tour");
    expect(dialog).toHaveTextContent("Are you sure sure?");
    expect(dialog).toHaveTextContent("It's much easier to get Langy to setup everything for you.");
    expect(within(dialog).getByText("Skip anyway")).toBeInTheDocument();
    expect(within(dialog).getByText("Keep the guide")).toBeInTheDocument();
  });

  /** @scenario "Keep the guide closes the dialog" */
  it("keeps the guide and closes the dialog", async () => {
    const onSkip = vi.fn();
    renderScreen(onSkip);
    screen.getByText("Skip Guided Tour").click();
    const dialog = await screen.findByRole("dialog");
    within(dialog).getByText("Keep the guide").click();
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(onSkip).not.toHaveBeenCalled();
    expect(skipMock).not.toHaveBeenCalled();
    expect(emitMock).toHaveBeenCalledWith("confirmed", "kept_guide");
    expect(screen.getByTestId("provider-line")).toBeInTheDocument();
  });
});
