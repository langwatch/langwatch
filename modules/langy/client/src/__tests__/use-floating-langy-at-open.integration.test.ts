/**
 * A drawer waits only for a Langy that was floating when it opened.
 * Spec: specs/langy/langy-panel-layout.feature
 */
import { defineSlice } from "@langwatch/browser-host/global-store";
import {
  LANGY_ABSENT_SURFACE,
  LANGY_STORE_SLICE,
  type LangySliceSurface,
} from "@langwatch/langy-contract";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { useFloatingLangyAtOpen } from "../use-floating-langy-at-open.ts";

// Stands in for Langy, the owner of the slice, which the hook only reads.
function installLangy(initial: Partial<LangySliceSurface>) {
  return defineSlice<LangySliceSurface>({
    name: LANGY_STORE_SLICE,
    create: () => ({ ...LANGY_ABSENT_SURFACE, ...initial }),
  });
}

afterEach(() => {
  cleanup();
  // Back to the closed surface, so each test starts from the same slice.
  installLangy({});
});

describe("useFloatingLangyAtOpen", () => {
  // First: a slice cannot be undefined once defined, so this runs before any test installs one.
  /** @scenario "A drawer waits only for a Langy that was floating when it opened" */
  it("is false when Langy is not installed", () => {
    const { result } = renderHook(() => useFloatingLangyAtOpen());
    expect(result.current).toBe(false);
  });

  /** @scenario "A drawer waits only for a Langy that was floating when it opened" */
  it("is true when Langy is open and floating", () => {
    installLangy({ isOpen: true, panelMode: "floating" });
    const { result } = renderHook(() => useFloatingLangyAtOpen());
    expect(result.current).toBe(true);
  });

  /** @scenario "A drawer waits only for a Langy that was floating when it opened" */
  it("is false when Langy is open and docked", () => {
    installLangy({ isOpen: true, panelMode: "sidebar" });
    const { result } = renderHook(() => useFloatingLangyAtOpen());
    expect(result.current).toBe(false);
  });

  /** @scenario "A drawer waits only for a Langy that was floating when it opened" */
  it("is false when Langy is closed", () => {
    installLangy({ isOpen: false, panelMode: "floating" });
    const { result } = renderHook(() => useFloatingLangyAtOpen());
    expect(result.current).toBe(false);
  });

  /** @scenario "A drawer waits only for a Langy that was floating when it opened" */
  it("stays true when Langy closes after mount", () => {
    const langy = installLangy({ isOpen: true, panelMode: "floating" });
    const { result } = renderHook(() => useFloatingLangyAtOpen());
    act(() => langy.setState({ isOpen: false }));
    expect(result.current).toBe(true);
  });

  /** @scenario "A drawer waits only for a Langy that was floating when it opened" */
  it("stays false when Langy starts floating after mount", () => {
    const langy = installLangy({ isOpen: false, panelMode: "floating" });
    const { result } = renderHook(() => useFloatingLangyAtOpen());
    act(() => langy.setState({ isOpen: true }));
    expect(result.current).toBe(false);
  });
});
