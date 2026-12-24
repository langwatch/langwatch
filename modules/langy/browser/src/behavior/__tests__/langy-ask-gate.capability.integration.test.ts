/**
 * Who Langy lets another screen offer "ask Langy about this" to.
 * Spec: modules/langy/specs/langy-ask-launch.feature
 * @vitest-environment jsdom
 */
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ show: true, mayCreate: true }));

vi.mock("../../features/langy/behavior/use-show-langy.ts", () => ({
  useShowLangy: () => mocks.show,
}));
vi.mock("../../model/langy-host.ts", () => ({
  useLangyHost: () => ({
    hasPermission: (permission: string) => permission === "langy:create" && mocks.mayCreate,
  }),
}));

const { langyAskGate } = await import("../langy-ask-gate.capability.ts");

beforeEach(() => {
  mocks.show = true;
  mocks.mayCreate = true;
});

afterEach(cleanup);

describe("langyAskGate", () => {
  /** @scenario "Langy offers the ask only to a reader who can start a conversation" */
  it("lets a reader Langy is shown to, who may start a conversation, ask", () => {
    const { result } = renderHook(() => langyAskGate.useCanAsk());
    expect(result.current).toBe(true);
  });

  /** @scenario "Langy offers the ask only to a reader who can start a conversation" */
  it("does not let a reader without langy:create ask", () => {
    mocks.mayCreate = false;
    const { result } = renderHook(() => langyAskGate.useCanAsk());
    expect(result.current).toBe(false);
  });

  /** @scenario "Langy offers the ask only to a reader who can start a conversation" */
  it("does not let a reader Langy is not shown to ask", () => {
    mocks.show = false;
    const { result } = renderHook(() => langyAskGate.useCanAsk());
    expect(result.current).toBe(false);
  });
});
