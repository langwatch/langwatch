/** Spec: specs/private-dataplane/clickhouse-placement.feature */
import { describe, expect, it } from "vitest";

import { servedAmong } from "../gateway-served-organizations.rules.ts";

describe("servedAmong", () => {
  describe("when an organization changed servers after the routes were read", () => {
    /** @scenario "One answer says which organizations another server serves" */
    it("follows the answer for each organization found, and the routes for the others", async () => {
      const served = await servedAmong({
        served: { kind: "all_except", organizationIds: ["org-back", "org-own", "org-not-found"] },
        elsewhere: async (found) => found.filter((id) => id !== "org-back"),
        organizationIds: () => ["org-back", "org-own", "org-placed", ""],
      });

      expect(served).toEqual({
        kind: "all_except",
        organizationIds: ["org-not-found", "org-own", "org-placed"],
      });
    });
  });
});
