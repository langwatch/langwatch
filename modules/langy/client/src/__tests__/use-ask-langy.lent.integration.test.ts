/**
 * What Langy lends decides whether another screen offers to ask it.
 * Spec: modules/langy/specs/langy-ask-launch.feature
 * @vitest-environment jsdom
 */
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  canAsk: true,
  lendsAsk: true,
  ask: vi.fn(),
}));

vi.mock("@langwatch/browser-host/lent", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useLentHooks: () => ({ useCanAsk: () => mocks.canAsk }),
  useLentOperations: () =>
    mocks.lendsAsk
      ? async () => ({ ask: mocks.ask, startChat: vi.fn(), onScreen: vi.fn() })
      : void 0,
}));

const { useAskLangy } = await import("../use-ask-langy.ts");

beforeEach(() => {
  vi.clearAllMocks();
  mocks.canAsk = true;
  mocks.lendsAsk = true;
});

afterEach(cleanup);

describe("useAskLangy", () => {
  /** @scenario "A reader with Langy is offered the action" */
  it("offers the action and hands the request to Langy", async () => {
    const { result } = renderHook(() => useAskLangy());
    expect(result.current.canAsk).toBe(true);

    const request = {
      question: "Create a scenario",
      context: [{ kind: "trace" as const, ref: "t1", label: "Trace · t1" }],
    };
    result.current.ask(request);

    await waitFor(() => expect(mocks.ask).toHaveBeenCalledWith(request));
  });

  /** @scenario "A reader who cannot start a Langy conversation is not offered the action" */
  it("does not offer the action when Langy says the reader may not ask", () => {
    mocks.canAsk = false;
    const { result } = renderHook(() => useAskLangy());
    expect(result.current.canAsk).toBe(false);
  });

  /** @scenario "A reader who cannot start a Langy conversation is not offered the action" */
  it("does not offer the action when nothing lends the ask", () => {
    mocks.lendsAsk = false;
    const { result } = renderHook(() => useAskLangy());
    expect(result.current.canAsk).toBe(false);
  });
});
