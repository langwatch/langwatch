import { describe, expect, it } from "vitest";

import { FEATURE_FLAGS } from "../feature-flag.ts";

describe("the LangWatchQL keyed floor flags", () => {
  const flagOf = (key: string) => FEATURE_FLAGS.find((f) => f.key === key);

  /** @scenario "The keyed floor follows release_lwql_keyed_floor for every project a run reads" */
  it("sends traces to its keyed floor unless a targeting rule turns it off", () => {
    expect(flagOf("release_lwql_keyed_floor")).toMatchObject({
      scope: "PRODUCT",
      defaultValue: true,
    });
  });

  /** @scenario "The keyed floor follows release_lwql_keyed_floor for every project a run reads" */
  it("keeps the other keyed views off until their memory is measured", () => {
    expect(flagOf("release_lwql_keyed_floor_more_views")).toMatchObject({
      scope: "PRODUCT",
      defaultValue: false,
    });
  });
});
