/**
 * Which page owns a dispatched action's manifest, by address alone
 * (specs/langy/langy-ui-actions.feature).
 */
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { isOnPageOwningAction, pageActionFamiliesOf } from "../manifest-routes.ts";

describe("isOnPageOwningAction", () => {
  describe("when the browser is on the Trace Explorer", () => {
    it("owns the explorer kinds, with or without a trailing path", () => {
      for (const pathname of ["/acme/traces", "/acme/traces/", "/acme/traces/abc"]) {
        expect(isOnPageOwningAction({ kind: "explorer.setTimeRange", pathname })).toBe(true);
      }
    });
  });

  describe("when the browser is on the online evaluation editor", () => {
    it("owns the monitor kinds for a new evaluation and a saved one", () => {
      for (const pathname of [
        "/acme/online-evaluations/new",
        "/acme/online-evaluations/monitor_1/edit",
      ]) {
        expect(isOnPageOwningAction({ kind: "monitor.update", pathname })).toBe(true);
      }
    });

    it("does not own them on the list or an evaluation's results", () => {
      for (const pathname of ["/acme/online-evaluations", "/acme/online-evaluations/monitor_1"]) {
        expect(isOnPageOwningAction({ kind: "monitor.update", pathname })).toBe(false);
      }
    });
  });

  describe("when the browser is somewhere else", () => {
    it("does not own the explorer kinds", () => {
      for (const pathname of ["/acme/datasets", "/acme", "/acme/traces-old"]) {
        expect(isOnPageOwningAction({ kind: "explorer.setFilter", pathname })).toBe(false);
      }
    });
  });

  describe("when the kind belongs to a manifest with no listed route", () => {
    it("is never held", () => {
      expect(
        isOnPageOwningAction({
          kind: "workbench.duplicateTarget",
          pathname: "/acme/traces",
        }),
      ).toBe(false);
    });
  });
});

describe("pageActionFamiliesOf", () => {
  const handler = { payloadSchema: z.strictObject({}), run: () => null };

  it("names each family the page registered once", () => {
    const handlers = { "monitor.getState": handler, "monitor.update": handler };

    expect(pageActionFamiliesOf(handlers)).toEqual(["monitor"]);
    expect(pageActionFamiliesOf({})).toEqual([]);
  });
});
