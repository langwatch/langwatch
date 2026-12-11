/**
 * The tab's marker of the day it settled which conversation Langy opens on.
 * Spec: specs/langy/team-conversation.feature (Rule: Langy opens on a team conversation)
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  isLangyOpeningSettledBeforeToday,
  isLangyOpeningSettledToday,
  markLangyOpeningSettledToday,
} from "../behavior/langy-opening-session.ts";

/** A tab's session store held in memory. */
function rememberingStore() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
  };
}

const refusingStore = {
  getItem: () => {
    throw new Error("session storage is refused");
  },
  setItem: () => {
    throw new Error("session storage is refused");
  },
};

const IN_A = { projectId: "project-a" };

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("the opening marker", () => {
  describe("given a tab that remembers", () => {
    it("holds for the rest of the day it was set", () => {
      vi.stubGlobal("sessionStorage", rememberingStore());

      markLangyOpeningSettledToday(IN_A);

      expect(isLangyOpeningSettledToday(IN_A)).toBe(true);
      expect(isLangyOpeningSettledBeforeToday(IN_A)).toBe(false);
    });

    it("reads as from an earlier day once the day has turned", () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.stubGlobal("sessionStorage", rememberingStore());
      vi.setSystemTime(Date.UTC(2026, 11, 10, 12));
      markLangyOpeningSettledToday(IN_A);

      vi.setSystemTime(Date.UTC(2026, 11, 11, 12));

      expect(isLangyOpeningSettledToday(IN_A)).toBe(false);
      expect(isLangyOpeningSettledBeforeToday(IN_A)).toBe(true);
    });
  });

  describe("given the opening was settled in one project", () => {
    it("leaves another project unsettled, and a tab with no project yet", () => {
      vi.stubGlobal("sessionStorage", rememberingStore());

      markLangyOpeningSettledToday(IN_A);

      expect(isLangyOpeningSettledToday({ projectId: "project-b" })).toBe(false);
      expect(isLangyOpeningSettledToday({ projectId: null })).toBe(false);
    });
  });

  describe("given a tab that refuses session storage", () => {
    it("reads as never settled, so the rule chooses on each load but is not re-armed on open", () => {
      vi.stubGlobal("sessionStorage", refusingStore);

      expect(isLangyOpeningSettledToday(IN_A)).toBe(false);
      expect(isLangyOpeningSettledBeforeToday(IN_A)).toBe(false);
    });

    it("swallows the refused write", () => {
      vi.stubGlobal("sessionStorage", refusingStore);

      expect(() => markLangyOpeningSettledToday(IN_A)).not.toThrow();
    });
  });
});
