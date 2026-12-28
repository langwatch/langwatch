/**
 * @vitest-environment jsdom
 * The organization's Instant Evals switch in Settings > Model providers, thrown through the same
 * `instantEval.enable` the search bar's popover throws (bug B8).
 * Spec: modules/instant-eval/specs/instant-eval-opt-in.feature
 */
import type * as InstantEvalClientModule from "@langwatch/instant-eval-client";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FakeModelProviderHost, renderWithModelProviderHost } from "../../../testing.tsx";
import { InstantEvalsSection } from "../instant-evals-section.tsx";
import "@testing-library/jest-dom/vitest";

const mockAccess = vi.fn();
const mockEnable = vi.fn();
const mockDisable = vi.fn();
const mockSetData = vi.fn();
const mockInvalidate = vi.fn();

// Instant Eval's own derived client; the cost and consent text stay the package's real ones.
vi.mock("@langwatch/instant-eval-client", async (importOriginal) => ({
  ...(await importOriginal<typeof InstantEvalClientModule>()),
  instantEvalClient: {
    useUtils: () => ({
      instantEval: { access: { setData: mockSetData, invalidate: mockInvalidate } },
    }),
    instantEval: {
      access: { useQuery: () => mockAccess() },
      enable: { useMutation: () => ({ mutateAsync: mockEnable, isPending: false }) },
      disable: { useMutation: () => ({ mutateAsync: mockDisable, isPending: false }) },
    },
  },
}));

const OFF = { released: false, hostedReleased: false, offer: "enable", viaConnect: false };
const ON = { ...OFF, released: true, hostedReleased: true };

function renderSection(host = new FakeModelProviderHost()) {
  renderWithModelProviderHost(<InstantEvalsSection projectId="project-1" />, host);
  return host;
}

function theSwitch(): HTMLElement {
  return within(screen.getByTestId("instant-evals-section")).getByRole("checkbox", {
    name: "Instant Evals for your organization",
  });
}

beforeEach(() => {
  mockAccess.mockReset();
  mockEnable.mockReset();
  mockDisable.mockReset();
  mockSetData.mockReset();
  mockInvalidate.mockReset();
});
afterEach(() => cleanup());

describe("given an organization admin of a self-serve organization with Instant Evals off", () => {
  beforeEach(() => mockAccess.mockReturnValue({ data: OFF, isLoading: false }));

  describe("when they switch Instant Evals on", () => {
    /** @scenario "An organization admin turns Instant Evals on and off in Settings" */
    it("asks first, in the popover's words, and throws the popover's switch for the project", async () => {
      mockEnable.mockResolvedValue(ON);
      const host = renderSection();

      expect(theSwitch()).not.toBeChecked();
      await userEvent.click(theSwitch());

      const dialog = await screen.findByRole("dialog");
      expect(dialog).toHaveTextContent("Turn on Instant Evals for your organization");
      expect(dialog).toHaveTextContent(
        "Instant Evals send the text of your traces and your question to the model that judges them, under a data processing agreement. It is never used to train the model.",
      );
      expect(dialog).toHaveTextContent(
        "Turning them on costs nothing. In the search bar, a run estimated under $0.50 starts right away; a larger one shows its estimated cost and waits for you to confirm.",
      );
      expect(within(dialog).getByRole("link", { name: "Read more" })).toHaveAttribute(
        "href",
        "https://langwatch.ai/docs/features/instant-evals/limits-and-cost#where-the-judged-text-goes",
      );
      expect(mockEnable).not.toHaveBeenCalled();

      fireEvent.click(within(dialog).getByRole("button", { name: "Enable" }));

      await waitFor(() => expect(mockEnable).toHaveBeenCalledWith({ projectId: "project-1" }));
      await waitFor(() =>
        expect(host.successes).toEqual([{ title: "Instant Evals are on for your organization" }]),
      );
      expect(mockSetData).toHaveBeenCalledWith({ projectId: "project-1" }, ON);
      expect(mockInvalidate).toHaveBeenCalled();
    });
  });

  describe("when the server refuses the switch", () => {
    /** @scenario "An organization admin turns Instant Evals on and off in Settings" */
    it("reports the failure and leaves the dialog open", async () => {
      mockEnable.mockRejectedValue(new Error("refused"));
      const host = renderSection();

      await userEvent.click(theSwitch());
      fireEvent.click(
        within(await screen.findByRole("dialog")).getByRole("button", { name: "Enable" }),
      );

      await waitFor(() =>
        expect(host.failures).toMatchObject([{ fallbackTitle: "Couldn't turn on Instant Evals" }]),
      );
      expect(screen.getByRole("dialog")).toBeInTheDocument();
      expect(host.successes).toEqual([]);
      // The change may have landed before the failure, so the switch is read again.
      expect(mockInvalidate).toHaveBeenCalled();
    });
  });
});

describe("given an organization admin of a self-serve organization with Instant Evals on", () => {
  beforeEach(() => mockAccess.mockReturnValue({ data: ON, isLoading: false }));

  describe("when they switch Instant Evals off", () => {
    /** @scenario "An organization admin turns Instant Evals on and off in Settings" */
    it("asks first, then withdraws the organization's consent", async () => {
      mockDisable.mockResolvedValue(OFF);
      const host = renderSection();

      expect(theSwitch()).toBeChecked();
      await userEvent.click(theSwitch());

      const dialog = await screen.findByRole("alertdialog");
      expect(dialog).toHaveTextContent("Turn off Instant Evals for your organization?");
      // It names what the switch stops and what it leaves running.
      expect(dialog).toHaveTextContent(
        "Nobody in your organization can run an Instant Eval on LangWatch's model until an admin turns them on again.",
      );
      expect(dialog).toHaveTextContent(
        "Online evaluations and evaluators that use LangWatch's model keep running",
      );
      expect(dialog).toHaveTextContent(
        "Runs already judged are kept, but can't be opened until Instant Evals are on again.",
      );
      fireEvent.click(within(dialog).getByRole("button", { name: "Turn off" }));

      await waitFor(() => expect(mockDisable).toHaveBeenCalledWith({ projectId: "project-1" }));
      await waitFor(() =>
        expect(host.successes).toEqual([{ title: "Instant Evals are off for your organization" }]),
      );
      expect(mockEnable).not.toHaveBeenCalled();
    });
  });
});

describe("given a member who may not manage the organization", () => {
  beforeEach(() =>
    mockAccess.mockReturnValue({ data: { ...OFF, offer: "ask_admin" }, isLoading: false }),
  );

  /** @scenario "A member who may not manage the organization sees the state and is told to ask an admin" */
  it("shows the switch off and locked, and tells them to ask an admin", () => {
    renderSection();

    expect(theSwitch()).not.toBeChecked();
    expect(theSwitch()).toBeDisabled();
    expect(screen.getByTestId("instant-evals-note")).toHaveTextContent(
      "Ask an organization admin to turn Instant Evals on.",
    );
  });
});

describe("given the plan decides", () => {
  beforeEach(() =>
    mockAccess.mockReturnValue({ data: { ...OFF, offer: "contact_us" }, isLoading: false }),
  );

  /** @scenario "Where the plan or the install decides, Settings shows the state and who decides" */
  it("locks the switch and offers to contact us", () => {
    renderSection();

    expect(theSwitch()).toBeDisabled();
    expect(screen.getByRole("link", { name: "Contact us" })).toHaveAttribute(
      "href",
      expect.stringContaining("mailto:support@langwatch.ai"),
    );
  });
});

describe("given the access read has not answered yet", () => {
  /** @scenario "An organization admin turns Instant Evals on and off in Settings" */
  it("shows nothing, so the switch never flickers", () => {
    mockAccess.mockReturnValue({ data: undefined, isLoading: true });
    renderSection();

    expect(screen.queryByTestId("instant-evals-section")).toBeNull();
  });
});

describe("given the access read failed", () => {
  /** @scenario "An organization admin turns Instant Evals on and off in Settings" */
  it("says so and offers Retry, which reads the switch again", async () => {
    const refetch = vi.fn();
    mockAccess.mockReturnValue({ data: undefined, isLoading: false, isError: true, refetch });
    renderSection();

    expect(screen.getByTestId("instant-evals-section-error")).toHaveTextContent(
      "Couldn't load the Instant Evals switch.",
    );
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(refetch).toHaveBeenCalled();
  });
});
