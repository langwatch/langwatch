/**
 * @vitest-environment node
 * @see specs/auth/sign-up-screening.feature
 */
import { describe, expect, it } from "vitest";

import { looksRandom } from "../sign-up-screening.rules.ts";

describe("looksRandom", () => {
  /** @scenario "Names with common consonant clusters, and digits between letters, are not read as random" */
  it.each(["markschmidt", "kirchschlager", "mattschwartz", "arthur.mkrtchyan", "bcd123fgh"])(
    "does not read %s as random",
    (local) => {
      expect(looksRandom({ local })).toBe(false);
    },
  );

  /** @scenario "Names with common consonant clusters, and digits between letters, are not read as random" */
  it.each(["xkqzvbtw", "xkqzvbt4471", "a1b2c3d4"])("still reads %s as random", (local) => {
    expect(looksRandom({ local })).toBe(true);
  });
});
