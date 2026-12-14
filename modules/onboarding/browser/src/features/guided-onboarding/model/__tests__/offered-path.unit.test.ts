/**
 * @see specs/home/guided-onboarding-offer.feature
 */
import { describe, expect, it } from "vitest";

import { offeredPath } from "../offered-path.ts";

const state = (over: Partial<Parameters<typeof offeredPath>[0]["state"]> = {}) => ({
  variant: "guided" as const,
  currentPath: undefined,
  donePaths: [],
  ...over,
});

describe("offeredPath", () => {
  describe("given an organization in the guided variant", () => {
    it("offers each space its own path", () => {
      expect(offeredPath({ space: "project", state: state() })).toBe("llmops");
      expect(offeredPath({ space: "gateway", state: state() })).toBe("gateway");
      expect(offeredPath({ space: "governance", state: state() })).toBe("governance");
      expect(offeredPath({ space: "me", state: state() })).toBe("coding");
    });

    it("offers nothing while Langy is guiding that space", () => {
      expect(
        offeredPath({ space: "gateway", state: state({ currentPath: "gateway" }) }),
      ).toBeNull();
    });

    it("offers nothing once that path is done", () => {
      expect(
        offeredPath({ space: "gateway", state: state({ donePaths: ["gateway"] }) }),
      ).toBeNull();
    });
  });

  describe("given LangWatch Models", () => {
    /** @scenario "no space offers LangWatch Models" */
    it("is offered by no space, and the other paths are still offered while it is current", () => {
      for (const space of ["project", "gateway", "governance", "me"] as const) {
        expect(offeredPath({ space, state: state() })).not.toBe("models");
        expect(offeredPath({ space, state: state({ currentPath: "models" }) })).not.toBeNull();
      }
      expect(offeredPath({ space: "gateway", state: state({ currentPath: "models" }) })).toBe(
        "gateway",
      );
    });
  });

  describe("given an organization outside the guided variant", () => {
    it("offers nothing", () => {
      expect(offeredPath({ space: "project", state: state({ variant: "classic" }) })).toBeNull();
      expect(offeredPath({ space: "project", state: state({ variant: undefined }) })).toBeNull();
    });
  });
});
