/**
 * @vitest-environment jsdom
 * @see modules/monitor/specs/monitor-pii-switched-on.feature
 */
import type { PiiPriceQuestionProps } from "@langwatch/monitor-client";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";

/** The question as a peer lends it, without monitor's own reads. */
function PiiPriceQuestionDouble({ onConfirm, onClose }: PiiPriceQuestionProps) {
  return (
    <div data-testid="pii-price-question">
      <button onClick={() => onConfirm({ confirmsPiiPrice: true })}>Switch on</button>
      <button onClick={onClose}>Not now</button>
    </div>
  );
}

vi.mock("@langwatch/browser-host/lent", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useLent: () => PiiPriceQuestionDouble,
}));
vi.mock("../../../../behavior/evaluator-api.ts", async () =>
  (await import("./online-evaluation-drawer.test-helpers.tsx")).createApiMock(),
);
vi.mock("@langwatch/evaluator-client", async () =>
  (await import("./online-evaluation-drawer.test-helpers.tsx")).createEvaluatorClientMock(),
);
vi.mock("@langwatch/browser-host/use-organization-team-project", async () =>
  (await import("./online-evaluation-drawer.test-helpers.tsx")).createOrgMock(),
);
vi.mock("@langwatch/browser-host/drawer", () => ({
  useDrawer: () => ({
    closeDrawer: vi.fn(),
    openDrawer: vi.fn(),
    canGoBack: false,
    goBack: vi.fn(),
  }),
  useDrawerParams: () => ({}),
  getComplexProps: () => ({}),
  getDrawerStack: () => [],
  navigateToDrawer: vi.fn(),
  setFlowCallbacks: vi.fn(),
  getFlowCallbacks: () => void 0,
}));

import {
  clearOnlineEvaluationDrawerState,
  OnlineEvaluationDrawer,
} from "../online-evaluation-drawer.tsx";
import {
  mockUpdateMutate,
  readVersionsAgain,
  resetState,
  state,
  Wrapper,
} from "./online-evaluation-drawer.test-helpers.tsx";

/** Saves the evaluation of the PII evaluator, as it was stored before. */
async function saveStoredAs(stored: {
  enabled: boolean;
  checkType: string;
  autoPausedAt?: string;
  evaluatorId?: string;
  evaluatorLabel?: string;
}) {
  const user = userEvent.setup({ pointerEventsCheck: 0 });
  state.mockMonitor = { ...state.mockMonitor, ...stored };
  render(<OnlineEvaluationDrawer open monitorId="monitor-1" />, { wrapper: Wrapper });
  await user.click(await screen.findByTestId("online-evaluation-save"));
  return user;
}

const PII = "presidio/pii_detection";
const SAVED = expect.objectContaining({ id: "monitor-1", checkType: PII });

describe("given the previous drawer saves PII detection", () => {
  beforeEach(() => {
    resetState();
    clearOnlineEvaluationDrawerState();
    mockUpdateMutate.mockClear();
  });
  afterEach(cleanup);

  /** @scenario "The previous drawer shows the price before it switches PII detection on" */
  it.each([
    { stored: { enabled: true, checkType: "langevals/exact_match" } },
    { stored: { enabled: false, checkType: PII, autoPausedAt: "2026-12-26T10:00:00.000Z" } },
  ])("asks the price of one stored as $stored, and saves on the yes", async ({ stored }) => {
    const user = await saveStoredAs(stored);

    expect(await screen.findByTestId("pii-price-question")).toBeInTheDocument();
    expect(mockUpdateMutate).not.toHaveBeenCalled();
    await user.click(screen.getByText("Switch on"));

    expect(mockUpdateMutate).toHaveBeenCalledExactlyOnceWith(SAVED);
    expect(mockUpdateMutate.mock.calls[0]?.[0]).toMatchObject({ confirmsPiiPrice: true });
  });

  /** @scenario "The previous drawer shows the price before it switches PII detection on" */
  it("writes nothing when the member says not now", async () => {
    const user = await saveStoredAs({ enabled: true, checkType: "langevals/exact_match" });

    await user.click(await screen.findByText("Not now"));

    expect(screen.queryByTestId("pii-price-question")).toBeNull();
    expect(mockUpdateMutate).not.toHaveBeenCalled();
  });

  /** @scenario "The previous drawer shows the price before it switches PII detection on" */
  it("asks nothing when PII detection was already on", async () => {
    await saveStoredAs({ enabled: true, checkType: PII });

    expect(screen.queryByTestId("pii-price-question")).toBeNull();
    expect(mockUpdateMutate).toHaveBeenCalledExactlyOnceWith(SAVED);
    expect(mockUpdateMutate.mock.calls[0]?.[0]).not.toHaveProperty("confirmsPiiPrice");
  });

  describe("when the evaluator's production label points at another version than the latest", () => {
    const EXACT_MATCH = "langevals/exact_match";
    const labelledAt = (evaluatorType: string) => {
      state.mockVersions = {
        versions: [{ version: 1, type: "evaluator", config: { evaluatorType, settings: {} } }],
        labels: [{ label: "production", version: 1 }],
        availableLabels: ["production"],
      };
    };
    const pickProduction = async () => {
      const user = userEvent.setup({ pointerEventsCheck: 0 });
      await user.click(await screen.findByRole("combobox", { name: "Deploy label" }));
      await user.click(await screen.findByRole("option", { name: /production/ }));
      await user.click(screen.getByTestId("online-evaluation-save"));
    };

    /** @scenario "The previous drawer asks the price by the version the deploy label points at" */
    it("asks when the label points at PII detection and the latest version is not", async () => {
      labelledAt(PII);
      state.mockMonitor = Object.assign(state.mockMonitor, {
        enabled: true,
        checkType: EXACT_MATCH,
        evaluatorId: "evaluator-2",
        mappings: {
          mapping: {
            output: { source: "trace", key: "output" },
            expected_output: { source: "trace", key: "output" },
          },
        },
      });
      render(<OnlineEvaluationDrawer open monitorId="monitor-1" />, { wrapper: Wrapper });

      await pickProduction();

      expect(await screen.findByTestId("pii-price-question")).toBeInTheDocument();
      expect(mockUpdateMutate).not.toHaveBeenCalled();
    });

    /** @scenario "The previous drawer goes by what runs, not by an old check type" */
    it("asks when the stored check type is PII detection and the latest version is not", async () => {
      labelledAt(PII);
      state.mockMonitor = Object.assign(state.mockMonitor, {
        enabled: true,
        checkType: PII,
        evaluatorId: "evaluator-2",
        mappings: {
          mapping: {
            output: { source: "trace", key: "output" },
            expected_output: { source: "trace", key: "output" },
          },
        },
      });
      render(<OnlineEvaluationDrawer open monitorId="monitor-1" />, { wrapper: Wrapper });

      await pickProduction();

      expect(await screen.findByTestId("pii-price-question")).toBeInTheDocument();
      expect(mockUpdateMutate).not.toHaveBeenCalled();
    });

    /** @scenario "The previous drawer asks the price by the version the deploy label points at" */
    it.each([
      { read: "reading" as const, readsAgain: 0 },
      { read: "failed" as const, readsAgain: 1 },
    ])("writes nothing while the label's version is $read", async ({ read, readsAgain }) => {
      labelledAt(PII);
      state.versionsRead = read;
      state.mockMonitor = Object.assign(state.mockMonitor, {
        enabled: true,
        checkType: EXACT_MATCH,
        evaluatorLabel: "production",
      });
      render(<OnlineEvaluationDrawer open monitorId="monitor-1" />, { wrapper: Wrapper });
      const user = userEvent.setup({ pointerEventsCheck: 0 });
      await user.click(await screen.findByRole("combobox", { name: "Deploy label" }));
      await user.click(await screen.findByRole("option", { name: /latest/i }));
      await user.click(screen.getByTestId("online-evaluation-save"));

      expect(mockUpdateMutate).not.toHaveBeenCalled();
      expect(readVersionsAgain).toHaveBeenCalledTimes(readsAgain);
      const error = screen.queryByText("Couldn't read the evaluator's versions. Try again.");
      expect(error === null).toBe(read === "reading");
    });

    /** @scenario "The previous drawer asks the price by the version the deploy label points at" */
    it("holds the save of one that paused itself until its label's version is read", async () => {
      state.versionsRead = "failed";
      await saveStoredAs({
        enabled: false,
        checkType: EXACT_MATCH,
        autoPausedAt: "2026-12-26T10:00:00.000Z",
        evaluatorLabel: "production",
      });

      expect(readVersionsAgain).toHaveBeenCalledOnce();
      expect(mockUpdateMutate).not.toHaveBeenCalled();
    });

    /** @scenario "The previous drawer reads no label of an evaluator that was taken off" */
    it("asks for an evaluator, not for its versions, once the evaluator is removed", async () => {
      state.versionsRead = "failed";
      state.mockMonitor = Object.assign(state.mockMonitor, { evaluatorLabel: "production" });
      render(<OnlineEvaluationDrawer open monitorId="monitor-1" />, { wrapper: Wrapper });
      const user = userEvent.setup({ pointerEventsCheck: 0 });
      await user.click(await screen.findByText("(Remove Selection)"));
      await user.click(screen.getByTestId("online-evaluation-save"));

      expect(await screen.findByText("Select an evaluator.")).toBeInTheDocument();
      expect(readVersionsAgain).not.toHaveBeenCalled();
      expect(mockUpdateMutate).not.toHaveBeenCalled();
    });

    /** @scenario "The previous drawer saves a rename while the versions cannot be read" */
    it.each(["reading", "failed"] as const)("saves a rename while they are %s", async (read) => {
      state.versionsRead = read;
      await saveStoredAs({ enabled: true, checkType: PII, evaluatorLabel: "production" });

      expect(screen.queryByTestId("pii-price-question")).toBeNull();
      expect(mockUpdateMutate).toHaveBeenCalledExactlyOnceWith(SAVED);
    });

    /** @scenario "The previous drawer asks the price by the version the deploy label points at" */
    it("asks nothing when the label points at another evaluator and the latest is PII", async () => {
      labelledAt(EXACT_MATCH);
      await saveStoredAs({
        enabled: true,
        checkType: EXACT_MATCH,
        evaluatorLabel: "production",
      });

      expect(screen.queryByTestId("pii-price-question")).toBeNull();
      expect(mockUpdateMutate).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ checkType: EXACT_MATCH, evaluatorLabel: "production" }),
      );
    });
  });
});
