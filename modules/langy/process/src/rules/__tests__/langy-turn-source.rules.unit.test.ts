import { derive, generate } from "@langwatch/ksuid";
import { LANGY_HEALTH_CHECK_KEY_RESOURCE } from "@langwatch/langy-contract";
import { describe, expect, it } from "vitest";

import { langyTurnSourceOf } from "../langy-turn-source.rules.ts";

describe("langyTurnSourceOf", () => {
  it("reads a key the health canary minted as a health turn", () => {
    const key = generate(LANGY_HEALTH_CHECK_KEY_RESOURCE).toString();

    expect(langyTurnSourceOf([key])).toBe("health");
  });

  it("reads a canary key minted outside prod, under its environment prefix, as a health turn", () => {
    const key = derive({
      environment: "dev",
      resource: LANGY_HEALTH_CHECK_KEY_RESOURCE,
      timestamp: 1_700_000_000,
      seed: new Uint8Array(12),
    }).toString();

    expect(key.startsWith(`dev_${LANGY_HEALTH_CHECK_KEY_RESOURCE}_`)).toBe(true);
    expect(langyTurnSourceOf([key])).toBe("health");
  });

  it("reads any other key, or no key, as a person's turn", () => {
    expect(langyTurnSourceOf([generate("langy").toString()])).toBe("person");
    expect(langyTurnSourceOf(["request_person"])).toBe("person");
    expect(langyTurnSourceOf(["ci-follow-up:org/repo#1@abc"])).toBe("person");
    expect(langyTurnSourceOf([])).toBe("person");
  });
});
