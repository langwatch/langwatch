/**
 * A screen lends Langy its live actions while it is mounted.
 * Spec: specs/langy/langy-ui-actions.feature
 */
import { defineSlice } from "@langwatch/browser-host/global-store";
import {
  LANGY_ABSENT_REGISTRATIONS,
  LANGY_REGISTRATIONS_SLICE,
  type LangyRegistrationsState,
  type LangyUiActionHandlers,
} from "@langwatch/langy-contract";
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { useRegisterLangyActions } from "../use-register-langy-actions.ts";

afterEach(cleanup);

describe("useRegisterLangyActions", () => {
  it("registers once for one object, and takes the actions back when the screen goes", () => {
    const registered: (LangyUiActionHandlers | "cleared")[] = [];
    defineSlice<LangyRegistrationsState>({
      name: LANGY_REGISTRATIONS_SLICE,
      create: () => ({
        ...LANGY_ABSENT_REGISTRATIONS,
        registerActions: (handlers) => registered.push(handlers),
        clearActions: () => registered.push("cleared"),
      }),
    });
    const handlers: LangyUiActionHandlers = {};

    const { rerender, unmount } = renderHook(() => useRegisterLangyActions(handlers));
    rerender();
    expect(registered).toEqual([handlers]);

    unmount();
    expect(registered).toEqual([handlers, "cleared"]);
  });
});
