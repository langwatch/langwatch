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
  resetState,
  state,
  Wrapper,
} from "./online-evaluation-drawer.test-helpers.tsx";

/** Saves the evaluation of the PII evaluator, as it was stored before. */
async function saveStoredAs(stored: {
  enabled: boolean;
  checkType: string;
  autoPausedAt?: string;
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
});
