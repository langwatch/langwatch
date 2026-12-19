/**
 * With no Langy installed, a drawer does not wait.
 * Spec: specs/langy/langy-panel-layout.feature
 */
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { useFloatingLangyAtOpen } from "../use-floating-langy-at-open.ts";

// Own file: no other test has defined the Langy slice here, so it is still absent.
afterEach(cleanup);

describe("useFloatingLangyAtOpen", () => {
  /** @scenario "A drawer does not wait for a Langy that is docked, closed or not installed" */
  it("is false when Langy is not installed", () => {
    const { result } = renderHook(() => useFloatingLangyAtOpen());
    expect(result.current).toBe(false);
  });
});
