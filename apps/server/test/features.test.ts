import { describe, expect, it } from "vitest";

import { featureEnv, LANGY_ENV_KEY, resolveFeatures } from "../src/shared/features.ts";

describe("optional install pieces", () => {
  describe("when nothing is set", () => {
    it("installs the assistant", () => {
      expect(resolveFeatures({}).isLangyEnabled).toBe(true);
    });
  });

  describe("when a toggle is set", () => {
    it("honours an explicit opt-out of the assistant", () => {
      expect(resolveFeatures({ [LANGY_ENV_KEY]: "false" }).isLangyEnabled).toBe(false);
    });

    it("accepts the spellings people actually type", () => {
      for (const yes of ["1", "true", "TRUE", "yes", "on", " true "]) {
        expect(resolveFeatures({ [LANGY_ENV_KEY]: yes }).isLangyEnabled).toBe(true);
      }
      for (const no of ["0", "false", "FALSE", "no", "off"]) {
        expect(resolveFeatures({ [LANGY_ENV_KEY]: no }).isLangyEnabled).toBe(false);
      }
    });
  });

  describe("when a toggle is set to something unrecognised", () => {
    it("keeps the default rather than reading it as off", () => {
      // A typo silently stripping a feature someone asked for is the worse
      // failure: they wait for an install that quietly did not happen.
      expect(resolveFeatures({ [LANGY_ENV_KEY]: "maybe" }).isLangyEnabled).toBe(true);
    });

    it("treats an empty value as unset", () => {
      expect(resolveFeatures({ [LANGY_ENV_KEY]: "" }).isLangyEnabled).toBe(true);
    });
  });

  describe("featureEnv()", () => {
    it("spells every toggle out so a child process never falls back to a default", () => {
      expect(featureEnv(resolveFeatures({}))).toEqual({ [LANGY_ENV_KEY]: "true" });
      expect(featureEnv(resolveFeatures({ [LANGY_ENV_KEY]: "off" }))).toEqual({
        [LANGY_ENV_KEY]: "false",
      });
    });
  });
});
