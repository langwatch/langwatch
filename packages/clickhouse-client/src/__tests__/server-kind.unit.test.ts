/**
 * Which organizations' own servers are declared managed.
 * Spec: specs/private-dataplane/clickhouse-managed-server.feature
 */
import { describe, expect, it } from "vitest";

import { parseServerKinds, ServerKindUnreadableError, serverKindOf } from "../serverKind.ts";

describe("given one organization's server declared managed", () => {
  const parsed = parseServerKinds({
    CLICKHOUSE_URL: "http://shared:8123/langwatch",
    CLICKHOUSE_SERVER_KIND__acme__org_1: "managed",
    CLICKHOUSE_SERVER_KIND__beta__org_2: "self-run",
  });

  describe("when the kind of a server is asked for", () => {
    /** @scenario "An organization's server is self-run unless declared managed" */
    it("answers managed for that organization and self-run for every other", () => {
      expect(serverKindOf({ organizationId: "org_1", parsed })).toBe("managed");
      expect(serverKindOf({ organizationId: "org_2", parsed })).toBe("self-run");
      expect(serverKindOf({ organizationId: "org_3", parsed })).toBe("self-run");
    });
  });
});

describe("given a kind that cannot be read", () => {
  const parsed = parseServerKinds({
    CLICKHOUSE_SERVER_KIND__acme__org_1: "Managed ",
    CLICKHOUSE_SERVER_KIND__a__org_2: "managed",
    CLICKHOUSE_SERVER_KIND__b__org_2: "managed",
    CLICKHOUSE_SERVER_KIND__c__org_3: "",
    CLICKHOUSE_SERVER_KIND__d__org_4: "managed",
  });
  const refusalFor = (organizationId: string): unknown => {
    try {
      return serverKindOf({ organizationId, parsed });
    } catch (error) {
      return error;
    }
  };

  describe("when the kind of that server is asked for", () => {
    /** @scenario "A server kind that cannot be read is refused, never guessed" */
    it("refuses another value, an empty one and two variables, naming only the variables", () => {
      expect(refusalFor("org_1")).toBeInstanceOf(ServerKindUnreadableError);
      expect(refusalFor("org_1")).toMatchObject({
        code: "clickhouse_server_kind_unreadable",
        variables: ["CLICKHOUSE_SERVER_KIND__acme__org_1"],
        message: expect.not.stringContaining("Managed "),
      });
      expect(refusalFor("org_2")).toMatchObject({
        variables: ["CLICKHOUSE_SERVER_KIND__a__org_2", "CLICKHOUSE_SERVER_KIND__b__org_2"],
      });
      expect(refusalFor("org_3")).toBeInstanceOf(ServerKindUnreadableError);
    });

    /** @scenario "A server kind that cannot be read is refused, never guessed" */
    it("still reads the other organizations' kinds", () => {
      expect(serverKindOf({ organizationId: "org_4", parsed })).toBe("managed");
    });
  });
});
