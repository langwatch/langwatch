/** @see modules/organization/specs/organization-placement.feature */
import { describe, expect, it } from "vitest";

import { FEATURE_FLAGS } from "../feature-flag.ts";

describe("the switch that starts new organizations on a placement", () => {
  /** @scenario "The switch for new organizations is off unless an operator turns it on" */
  it("is a system flag, off by default everywhere and off while unreadable", () => {
    const flag = FEATURE_FLAGS.find((f) => f.key === "release_new_organizations_on_placement");

    expect(flag).toMatchObject({ scope: "SYSTEM", defaultValue: false, whenUnreadable: "off" });
    expect(flag).not.toHaveProperty("selfHostedDefaultValue");
  });
});
