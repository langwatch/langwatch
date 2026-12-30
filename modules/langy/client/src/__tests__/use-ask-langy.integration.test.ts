/**
 * With no application shell above the screen, nothing is offered.
 * Spec: modules/langy/specs/langy-ask-launch.feature
 * @vitest-environment jsdom
 */
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { useAskLangy } from "../use-ask-langy.ts";

afterEach(cleanup);

describe("useAskLangy", () => {
  /** @scenario "With no shell above the screen the action is not offered" */
  it("reports it cannot ask, and asking does nothing", () => {
    const { result } = renderHook(() => useAskLangy());

    expect(result.current.canAsk).toBe(false);
    expect(() => result.current.ask({ question: "hello" })).not.toThrow();
  });
});
