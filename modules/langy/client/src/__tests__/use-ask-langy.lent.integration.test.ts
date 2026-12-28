/**
 * What Langy lends decides whether another screen offers to ask it.
 * Spec: modules/langy/specs/langy-ask-launch.feature
 * @vitest-environment jsdom
 */
import { UiHostServicesContextProvider } from "@langwatch/browser-host/capabilities";
import { type UiLend, uiDeclarations } from "@langwatch/browser-host/declarations";
import { createUiHostServicesFromHost } from "@langwatch/browser-host/testing";
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { type LangyAsk, LangyAskGateToken, LangyAskToken } from "../langy-ask-token.ts";
import { useAskLangy } from "../use-ask-langy.ts";

/** Renders the hook under a composition where Langy lent exactly these, as `.lends` writes them. */
function renderUnderLends({ canAsk, lendsAsk }: { canAsk: boolean; lendsAsk: boolean }) {
  const ask = vi.fn<LangyAsk["ask"]>();
  const langy: LangyAsk = { ask, startChat: vi.fn(), onScreen: vi.fn() };
  const lends: UiLend[] = [{ token: LangyAskGateToken, value: { useCanAsk: () => canAsk } }];
  if (lendsAsk) lends.push({ token: LangyAskToken, load: async () => ({ default: langy }) });
  const services = {
    ...createUiHostServicesFromHost({
      route: () => ({ params: {}, query: {} }),
      navigate: () => void 0,
    }),
    declarations: uiDeclarations([{ name: "langy", installation: { capabilities: {}, lends } }]),
  };
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(UiHostServicesContextProvider, { value: services }, children);
  return { ask, ...renderHook(() => useAskLangy(), { wrapper }) };
}

afterEach(cleanup);

describe("useAskLangy", () => {
  /** @scenario "A reader with Langy is offered the action" */
  it("offers the action and hands the request to Langy", async () => {
    const { result, ask } = renderUnderLends({ canAsk: true, lendsAsk: true });
    expect(result.current.canAsk).toBe(true);

    const request = {
      question: "Create a scenario",
      context: [{ kind: "trace" as const, ref: "t1", label: "Trace · t1" }],
    };
    result.current.ask(request);

    await waitFor(() => expect(ask).toHaveBeenCalledWith(request));
  });

  /** @scenario "A reader who cannot start a Langy conversation is not offered the action" */
  it("does not offer the action when Langy says the reader may not ask", () => {
    const { result } = renderUnderLends({ canAsk: false, lendsAsk: true });
    expect(result.current.canAsk).toBe(false);
  });

  /** @scenario "A reader who cannot start a Langy conversation is not offered the action" */
  it("does not offer the action when nothing lends the ask", () => {
    const { result } = renderUnderLends({ canAsk: true, lendsAsk: false });
    expect(result.current.canAsk).toBe(false);
  });
});
