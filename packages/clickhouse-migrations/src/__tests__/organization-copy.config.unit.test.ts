/**
 * Where an organization copy reads and writes. Spec:
 * specs/private-dataplane/clickhouse-organization-copy.feature
 */
import { describe, expect, it, vi } from "vitest";

import {
  resolveOrganizationCopyBackEndpoints,
  resolveOrganizationCopyEndpoints,
  resolveOrganizationMoveEndpoints,
} from "../organization-copy.config.ts";
import {
  assertDistinctCopyServers,
  findManagedCopyTarget,
  RepeatedPushUnsafeError,
  repeatSettingsOf,
} from "../organization-copy.servers.ts";
import { ClickHouseOrganizationCopy } from "../organization-copy.ts";

const shared = { CLICKHOUSE_URL: "https://writer:s%40cret@shared.invalid:8443/langwatch" };

describe("given a staged route for the organization", () => {
  describe("when the copy resolves its endpoints", () => {
    /** @scenario "The target comes from the staged route, or the live one after cut-over" */
    it("copies to the staged server and dials the shared server's TLS native port", () => {
      const endpoints = resolveOrganizationCopyEndpoints({
        source: { ...shared, CLICKHOUSE_STAGED_URL__acme__org_1: "https://u:p@managed:8443/lw" },
        organizationId: "org_1",
        label: "acme",
      });

      expect(endpoints).toMatchObject({
        sourceDatabase: "langwatch",
        targetDatabase: "lw",
        targetVariable: "CLICKHOUSE_STAGED_URL__acme__org_1",
        targetStaged: true,
        targetKind: "self-run",
        access: {
          address: "shared.invalid:9440",
          secure: true,
          user: "writer",
          password: "s@cret",
        },
      });
    });
  });
});

describe("given a move while other organizations have routes of their own", () => {
  const staged = "CLICKHOUSE_STAGED_URL__acme__org_1";
  const resolve =
    (
      others: Record<string, string>,
      move: { direction: "out" | "back"; isUndo?: boolean } = { direction: "out" },
    ) =>
    () =>
      resolveOrganizationMoveEndpoints({
        source: { ...shared, [staged]: "https://u:p%40ss@own.invalid:8443/lw", ...others },
        organizationId: "org_1",
        label: "acme",
        ...move,
      });

  /** @scenario "A route to another organization's server starts no move" */
  it.each([
    ["CLICKHOUSE_URL__globex__org_2", "https://other:pw@OWN.invalid:8443/lw"],
    ["CLICKHOUSE_STAGED_URL__globex__org_2", "https://own.invalid:8443/lw?compress=1"],
    ["CLICKHOUSE_URL__globex__org_2", "http://own.invalid:8123/lw"],
  ])("refuses the server and database that %s names, as %s", (variable, url) => {
    expect(resolve({ [variable]: url })).toThrow(
      `${staged} names the same server and database as ${variable}: each organization needs its own`,
    );
  });

  /** @scenario "A route to another organization's server starts no move" */
  it.each([
    ["https://own.invalid:8443/default", "https://own.invalid:8443"],
    ["https://own.invalid:8443/default", "http://own.invalid:8123/"],
  ])("takes %s and %s for one database", (own, other) => {
    expect(resolve({ [staged]: own, CLICKHOUSE_URL__globex__org_2: other })).toThrow(
      `${staged} names the same server and database as CLICKHOUSE_URL__globex__org_2`,
    );
  });

  /** @scenario "The routes of other organizations keep none from leaving or from an undo" */
  it.each([
    ["an undo", { direction: "out", isUndo: true }],
    ["a move back", { direction: "back" }],
  ] as const)("finds the servers of %s whatever the other routes are", (_what, move) => {
    const others = {
      CLICKHOUSE_URL__globex__org_2: "s3cret",
      CLICKHOUSE_URL__initech__org_3: "https://own.invalid:8443/lw",
    };

    expect(resolve(others, move)()).toMatchObject({ staged: { database: "lw" } });
  });

  /** @scenario "A route to another organization's server starts no move" */
  it("refuses to compare with a route it cannot read, and does not repeat its value", () => {
    expect(resolve({ CLICKHOUSE_URL__globex__org_2: "s3cret" })).toThrow(
      `CLICKHOUSE_URL__globex__org_2 is not a URL, so ${staged} cannot be compared with it`,
    );
  });

  /** @scenario "A route to another organization's server starts no move" */
  it("accepts another database or another host", () => {
    const others = {
      CLICKHOUSE_URL__globex__org_2: "https://own.invalid:8443/globex",
      CLICKHOUSE_STAGED_URL__initech__org_3: "https://third.invalid:8443/lw",
    };

    expect(resolve(others)()).toMatchObject({ staged: { database: "lw" } });
  });
});

describe("given the live route after cut-over", () => {
  describe("when the copy resolves its endpoints", () => {
    /** @scenario "The target comes from the staged route, or the live one after cut-over" */
    it("copies to the live server, through the address the environment names", () => {
      const endpoints = resolveOrganizationCopyEndpoints({
        source: {
          ...shared,
          CLICKHOUSE_URL__acme__org_1: "https://u:p@managed:8443/lw",
          CLICKHOUSE_COPY_SOURCE_ADDRESS: "nlb.invalid:9440",
        },
        organizationId: "org_1",
        label: "acme",
      });

      expect(endpoints).toMatchObject({
        targetStaged: false,
        access: { address: "nlb.invalid:9440" },
      });
    });
  });
});

describe("given a route the copy cannot use", () => {
  describe("when the copy resolves its endpoints", () => {
    /** @scenario "The target comes from the staged route, or the live one after cut-over" */
    it("refuses both routes at once, none, another label and the shared server, naming no secret", () => {
      const resolve =
        (source: Record<string, string>, label = "acme") =>
        () =>
          resolveOrganizationCopyEndpoints({
            source: { ...shared, ...source },
            organizationId: "org_1",
            label,
          });

      expect(
        resolve({
          CLICKHOUSE_URL__acme__org_1: "https://u:p@a:8443/lw",
          CLICKHOUSE_STAGED_URL__acme__org_1: "https://u:p@b:8443/lw",
        }),
      ).toThrow(/Both CLICKHOUSE_STAGED_URL__acme__org_1 and CLICKHOUSE_URL__acme__org_1/);
      expect(resolve({})).toThrow(/Neither/);
      expect(
        resolve({ CLICKHOUSE_STAGED_URL__acme__org_1: "https://u:p@b:8443/lw" }, "other"),
      ).toThrow(/under the label "acme", not "other"/);
      expect(
        resolve({
          CLICKHOUSE_STAGED_URL__acme__org_1: "https://other:pw@shared.invalid:8443/langwatch",
        }),
      ).toThrow(/names the shared server$/);
      expect(resolve({})).not.toThrow(/cret/);
    });
  });
});

describe("given a target that the URL check cannot tell from the shared server", () => {
  function serverWithId(id: string) {
    return { query: async () => ({ json: async () => [{ id }] }) } as never;
  }

  describe("when the copy compares the two servers before it writes", () => {
    /** @scenario "The target comes from the staged route, or the live one after cut-over" */
    it("refuses one database on one server and accepts another database beside it", async () => {
      await expect(
        assertDistinctCopyServers({
          source: serverWithId("a"),
          target: serverWithId("a"),
          sourceDatabase: "langwatch",
          targetDatabase: "langwatch",
        }),
      ).rejects.toThrow(/the shared database itself/);
      await expect(
        assertDistinctCopyServers({
          source: serverWithId("a"),
          target: serverWithId("a"),
          sourceDatabase: "langwatch",
          targetDatabase: "langwatch_org",
        }),
      ).resolves.toBeUndefined();
    });
  });
});

describe("given an organization copied back while its live route still routes it", () => {
  describe("when the copy back resolves its endpoints", () => {
    /** @scenario "The copy back reads the live route before the flip and the retired one after" */
    it("reads the organization's server, writes shared and dials the server with its own credentials", () => {
      const endpoints = resolveOrganizationCopyBackEndpoints({
        source: { ...shared, CLICKHOUSE_URL__acme__org_1: "https://own:p%40ss@managed:8443/lw" },
        organizationId: "org_1",
        label: "acme",
      });

      expect(endpoints).toMatchObject({
        sourceDatabase: "lw",
        sourceVariable: "CLICKHOUSE_URL__acme__org_1",
        sourceRetired: false,
        targetDatabase: "langwatch",
        access: { address: "managed:9440", secure: true, user: "own", password: "p@ss" },
      });
      expect(JSON.stringify(endpoints.access)).not.toContain("cret");
    });
  });
});

describe("given an organization whose live route was renamed to the retired one", () => {
  describe("when the copy back resolves its endpoints", () => {
    /** @scenario "The copy back reads the live route before the flip and the retired one after" */
    it("reads the retired server, through the address the environment names", () => {
      const endpoints = resolveOrganizationCopyBackEndpoints({
        source: {
          ...shared,
          CLICKHOUSE_RETIRED_URL__acme__org_1: "http://own:pw@managed:8123/lw",
          CLICKHOUSE_COPY_SOURCE_ADDRESS: "managed-nlb.invalid:9000",
        },
        organizationId: "org_1",
        label: "acme",
      });

      expect(endpoints).toMatchObject({
        sourceVariable: "CLICKHOUSE_RETIRED_URL__acme__org_1",
        sourceRetired: true,
        access: { address: "managed-nlb.invalid:9000", secure: false },
      });
    });
  });
});

describe("given a copy back the routes cannot place", () => {
  describe("when the copy back resolves its endpoints", () => {
    /** @scenario "The copy back reads the live route before the flip and the retired one after" */
    it("refuses both routes at once, none, another label, a staged route and a source that is shared", () => {
      const resolve =
        (source: Record<string, string>, label = "acme") =>
        () =>
          resolveOrganizationCopyBackEndpoints({
            source: { ...shared, ...source },
            organizationId: "org_1",
            label,
          });

      expect(
        resolve({
          CLICKHOUSE_URL__acme__org_1: "https://u:p@a:8443/lw",
          CLICKHOUSE_RETIRED_URL__acme__org_1: "https://u:p@a:8443/lw",
        }),
      ).toThrow(/Both CLICKHOUSE_URL__acme__org_1 and CLICKHOUSE_RETIRED_URL__acme__org_1/);
      expect(resolve({})).toThrow(
        /Neither CLICKHOUSE_URL__acme__org_1 nor CLICKHOUSE_RETIRED_URL__acme__org_1/,
      );
      expect(resolve({ CLICKHOUSE_URL__acme__org_1: "https://u:p@a:8443/lw" }, "other")).toThrow(
        /under the label "acme", not "other"/,
      );
      expect(
        resolve({ CLICKHOUSE_RETIRED_URL__acme__org_1: "https://shared.invalid:8443/langwatch" }),
      ).toThrow(/names the shared server$/);
      // The stores still route by the live route under another label, so the retired one is stale.
      expect(
        resolve({
          CLICKHOUSE_URL__beta__org_1: "https://u:p@b:8443/lw",
          CLICKHOUSE_RETIRED_URL__acme__org_1: "https://u:p@a:8443/lw",
        }),
      ).toThrow(/CLICKHOUSE_URL__beta__org_1 names org_1 under the label "beta", not "acme"/);
      expect(
        resolve({
          CLICKHOUSE_URL__beta__org_1: "not a url",
          CLICKHOUSE_RETIRED_URL__acme__org_1: "https://u:p@a:8443/lw",
        }),
      ).toThrow(/CLICKHOUSE_URL__beta__org_1 names org_1 under the label "beta"/);
      // A malformed live route under the same label still routes the organization: refused too.
      expect(
        resolve({
          CLICKHOUSE_URL__acme__org_1: "not a url",
          CLICKHOUSE_RETIRED_URL__acme__org_1: "https://u:p@a:8443/lw",
        }),
      ).toThrow(/Both CLICKHOUSE_URL__acme__org_1 and CLICKHOUSE_RETIRED_URL__acme__org_1/);
      // A staged route is a move the other way, never a server to copy back from.
      expect(resolve({ CLICKHOUSE_STAGED_URL__acme__org_1: "https://u:p@a:8443/lw" })).toThrow(
        /Neither/,
      );
    });
  });
});

describe("given an organization's server on another port of the shared server's host", () => {
  describe("when the copy back resolves its endpoints", () => {
    /** @scenario "The copy back reads the live route before the flip and the retired one after" */
    it("accepts it, leaving one server on two ports to the server id check", () => {
      const endpoints = resolveOrganizationCopyBackEndpoints({
        source: {
          CLICKHOUSE_URL: "http://localhost:18123/langwatch",
          CLICKHOUSE_URL__acme__org_1: "http://localhost:28123/langwatch",
        },
        organizationId: "org_1",
        label: "acme",
      });

      expect(endpoints.sourceUrl).toBe("http://localhost:28123/langwatch");
    });
  });
});

describe("given an organization whose server is declared managed", () => {
  const managed = { ...shared, CLICKHOUSE_SERVER_KIND__acme__org_1: "managed" };
  const organization = { organizationId: "org_1", label: "acme" };
  const staged = { ...managed, CLICKHOUSE_STAGED_URL__acme__org_1: "https://own:p%40ss@m:12/lw" };
  const live = { ...managed, CLICKHOUSE_URL__acme__org_1: "https://own:p%40ss@m:12/lw" };

  describe("when the copy resolves its endpoints", () => {
    /** @scenario "A managed target is dialled by shared at the address the operator names" */
    it("dials the managed server with its own credentials, never shared", () => {
      const endpoints = resolveOrganizationCopyEndpoints({
        source: { ...staged, CLICKHOUSE_COPY_TARGET_ADDRESS: "native.m:9440" },
        ...organization,
      });

      expect(endpoints).toMatchObject({
        targetKind: "managed",
        access: { address: "native.m:9440", secure: true, user: "own", password: "p@ss" },
      });
    });

    /** @scenario "A managed target is dialled by shared at the address the operator names" */
    it("refuses a missing address and a URL that is not https", () => {
      const resolve = (source: Record<string, string>) => () =>
        resolveOrganizationCopyEndpoints({ source, ...organization });

      expect(resolve(staged)).toThrow(/CLICKHOUSE_COPY_TARGET_ADDRESS is not set/);
      expect(
        resolve({
          ...staged,
          CLICKHOUSE_COPY_TARGET_ADDRESS: "native.m:9440",
          CLICKHOUSE_STAGED_URL__acme__org_1: "http://own:pw@m:12/lw",
        }),
      ).toThrow(/not https/);
    });
  });

  describe("when the server has an administrator", () => {
    const admin = { CLICKHOUSE_ADMIN_URL__acme__org_1: "https://admin:root@m:12/lw" };

    /** @scenario "Tasks sign in to a managed server as its administrator" */
    it("copies both ways as the administrator, and names the app's URL for the target", () => {
      expect(
        resolveOrganizationCopyEndpoints({
          source: { ...staged, ...admin, CLICKHOUSE_COPY_TARGET_ADDRESS: "native.m:9440" },
          ...organization,
        }),
      ).toMatchObject({
        targetUrl: admin.CLICKHOUSE_ADMIN_URL__acme__org_1,
        targetAppUrl: staged.CLICKHOUSE_STAGED_URL__acme__org_1,
        access: { user: "admin", password: "root" },
      });
      expect(
        resolveOrganizationCopyBackEndpoints({
          source: { ...live, ...admin, CLICKHOUSE_COPY_SOURCE_ADDRESS: "native.m:9440" },
          ...organization,
        }),
      ).toMatchObject({
        sourceUrl: admin.CLICKHOUSE_ADMIN_URL__acme__org_1,
        access: { user: "admin", password: "root" },
      });
    });
  });

  describe("when the copy back resolves its endpoints", () => {
    /** @scenario "A managed target is dialled by shared at the address the operator names" */
    it("asks for the managed server's native address instead of assuming its port", () => {
      const resolve = (source: Record<string, string>) =>
        resolveOrganizationCopyBackEndpoints({ source, ...organization });

      expect(() => resolve(live)).toThrow(/CLICKHOUSE_COPY_SOURCE_ADDRESS is not set/);
      expect(
        resolve({ ...live, CLICKHOUSE_COPY_SOURCE_ADDRESS: "native.m:9440" }).access,
      ).toMatchObject({ address: "native.m:9440", secure: true, user: "own" });
    });
  });
});

describe("given a managed server's own cluster", () => {
  const reporting = (replicas: number) =>
    ({ query: async () => ({ json: async () => [{ replicas }] }) }) as never;

  describe("when the copy asks for its replicas", () => {
    /** @scenario "The quorum of a managed target is counted from its replicas" */
    it("answers the service's cluster and count, and refuses a server that reports none", async () => {
      await expect(findManagedCopyTarget({ client: reporting(3) })).resolves.toEqual({
        targetCluster: "default",
        targetReplicas: 3,
      });
      await expect(findManagedCopyTarget({ client: reporting(0) })).rejects.toThrow(/no cluster/);
    });
  });
});

describe("given two servers that may not know deduplicate_insert", () => {
  const server = (known: 0 | 1) =>
    ({ query: async () => ({ json: async () => [{ known }] }) }) as never;
  const older = { insert_deduplicate: 0 };
  const newer = { insert_deduplicate: 0, deduplicate_insert: "disable" };

  describe("when the copy asks how each takes a repeated insert", () => {
    /** @scenario "Shared too old to repeat a push is refused" */
    it("names the newer setting only where the server knows it", async () => {
      await expect(
        repeatSettingsOf({ source: server(1), target: server(1), push: true }),
      ).resolves.toEqual({ source: newer, target: newer });
      await expect(
        repeatSettingsOf({ source: server(1), target: server(0), push: false }),
      ).resolves.toEqual({ source: newer, target: older });
    });

    /** @scenario "Shared too old to repeat a push is refused" */
    it("refuses a push the source cannot make repeatable, and no pull", async () => {
      await expect(
        repeatSettingsOf({ source: server(0), target: server(1), push: true }),
      ).rejects.toBeInstanceOf(RepeatedPushUnsafeError);
      await expect(
        repeatSettingsOf({ source: server(0), target: server(1), push: false }),
      ).resolves.toEqual({ source: older, target: newer });
    });

    /** @scenario "Shared too old to repeat a push is refused" */
    it("refuses the plan and the copy itself, naming the version, before any write", async () => {
      const command = vi.fn();
      const answering = (known: 0 | 1) =>
        ({ query: async () => ({ json: async () => [{ known }] }), command }) as never;
      const copy = ClickHouseOrganizationCopy.create({
        source: answering(0),
        target: answering(1),
        sourceDatabase: "shared",
        targetDatabase: "own",
        access: { address: "own.invalid:9440", secure: true, user: "u", password: "p" },
        tenantIds: ["org_1"],
        window: {},
        push: true,
        targetReplicas: 1,
      });

      await expect(copy.plan()).rejects.toThrow(/ClickHouse 26\.2 or newer/);
      await expect(copy.copy()).rejects.toThrow(/ClickHouse 26\.2 or newer/);
      expect(command).not.toHaveBeenCalled();
    });
  });
});
