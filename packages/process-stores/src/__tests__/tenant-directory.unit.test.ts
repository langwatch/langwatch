/**
 * @see specs/private-dataplane/clickhouse-routing.feature
 * The one directory both the API process and the worker process compose: which
 * organization a tenant routes by, for all three kinds of tenant.
 */
import { PLATFORM_TENANT } from "@langwatch/clickhouse-client";
import { SCHEDULED_SINGLETON_PROJECT_ID } from "@langwatch/eventing";
import { describe, expect, it, onTestFinished, vi } from "vitest";

import {
  cachedTenantDirectory,
  type PrivateTenantRows,
  prismaTenantDirectory,
  privateTenantListing,
  type TenantDirectoryRows,
} from "../tenant-directory.ts";

function directoryOver(world: {
  projects?: Record<string, string>;
  organizations?: string[];
  users?: string[];
  recorded?: Record<string, { clickhouse?: string; s3?: string }>;
}) {
  const asked: string[] = [];
  const rows: TenantDirectoryRows = {
    project: {
      findUnique: async ({ where }) => {
        asked.push(`project:${where.id}`);
        const organizationId = world.projects?.[where.id];
        return organizationId === undefined ? null : { team: { organizationId } };
      },
    },
    organization: {
      findUnique: async ({ where }: { where: { id: string } }) => {
        asked.push(`organization:${where.id}`);
        const recorded = world.recorded?.[where.id];
        return (world.organizations ?? []).includes(where.id)
          ? {
              id: where.id,
              privateClickHouseLabel: recorded?.clickhouse ?? null,
              privateS3Label: recorded?.s3 ?? null,
            }
          : null;
      },
    },
    user: {
      findUnique: async ({ where }) => {
        asked.push(`user:${where.id}`);
        return (world.users ?? []).includes(where.id) ? { id: where.id } : null;
      },
    },
  };
  return { asked, directory: prismaTenantDirectory(rows) };
}

describe("the tenant directory", () => {
  describe("given a tenant that names a project", () => {
    /** @scenario "One directory places tenants for every process" */
    it("answers the organization the project belongs to", async () => {
      const { directory } = directoryOver({ projects: { "project-1": "org-1" } });

      await expect(directory.organizationForTenant("project-1")).resolves.toBe("org-1");
    });
  });

  describe("given a tenant that names an organization", () => {
    /** @scenario "An organization is a tenant in its own right" */
    it("answers that organization, with no project needing to exist", async () => {
      const { directory } = directoryOver({ organizations: ["org-1"] });

      await expect(directory.organizationForTenant("org-1")).resolves.toBe("org-1");
    });
  });

  describe("given a tenant that names a user", () => {
    /** @scenario "A user is a tenant in its own right" */
    it("answers the platform tenant rather than resolving a membership", async () => {
      const { asked, directory } = directoryOver({ users: ["user-1"] });

      await expect(directory.organizationForTenant("user-1")).resolves.toBe(PLATFORM_TENANT);
      expect(asked).toEqual(["project:user-1", "organization:user-1", "user:user-1"]);
    });
  });

  describe("given a user who belongs to an organization with a private dataplane", () => {
    /** @scenario "A user in a private-dataplane organization still routes to shared" */
    it("still answers the platform tenant, consulting no membership", async () => {
      const { asked, directory } = directoryOver({
        organizations: ["org-private"],
        users: ["user-1"],
      });

      await expect(directory.organizationForTenant("user-1")).resolves.toBe(PLATFORM_TENANT);
      expect(asked).not.toContain("organization:org-private");
    });
  });

  describe("given the scheduled singleton's pseudo-tenant", () => {
    /** @scenario "A scheduled singleton is a tenant in its own right" */
    it("answers the platform tenant without looking anything up", async () => {
      const { asked, directory } = directoryOver({});

      await expect(directory.organizationForTenant(SCHEDULED_SINGLETON_PROJECT_ID)).resolves.toBe(
        PLATFORM_TENANT,
      );
      await expect(directory.organizationForTenant("platform")).resolves.toBe(PLATFORM_TENANT);
      expect(asked).toEqual([]);
    });
  });

  describe("given a tenant that names nothing at all", () => {
    /** @scenario "A tenant that names no project, organization or user is refused" */
    it("answers no organization rather than falling back to the shared instance", async () => {
      const { directory } = directoryOver({});

      await expect(directory.organizationForTenant("nobody")).resolves.toBeNull();
    });
  });
});

/** Projects by organisation, answering the listing's paged read; records each page's cursor. */
function projectRowsOver(projects: Record<string, string>) {
  const afters: (string | undefined)[] = [];
  const rows: PrivateTenantRows = {
    project: {
      findMany: async ({ where, take }) => {
        afters.push(where.id?.gt);
        return Object.entries(projects)
          .filter(([, org]) => where.team.organizationId.in.includes(org))
          .map(([id]) => id)
          .filter((id) => where.id === undefined || id > where.id.gt)
          .toSorted()
          .slice(0, take)
          .map((id) => ({ id }));
      },
    },
  };
  return { afters, rows };
}

async function listed(listing: (() => AsyncIterable<string>) | undefined): Promise<string[]> {
  const tenants: string[] = [];
  if (listing === undefined) return tenants;
  for await (const tenantId of listing()) tenants.push(tenantId);
  return tenants;
}

describe("the private tenant listing", () => {
  describe("given a privately routed organisation with more projects than one page", () => {
    /** @scenario "The tenant directory pages a privately routed organisation's tenants with a cursor" */
    it("lists the organisation and each project once, a page at a time after the last id", async () => {
      const { afters, rows } = projectRowsOver({
        "project-a": "org-private",
        "project-b": "org-private",
        "project-c": "org-private",
        "project-shared": "org-shared",
      });
      const listing = privateTenantListing({
        prisma: rows,
        canBePrivate: true,
        organizationIds: () => ["org-private"],
        pageSize: 2,
      });

      expect(listing).toBeDefined();
      expect(await listed(listing)).toEqual(["org-private", "project-a", "project-b", "project-c"]);
      expect(afters).toEqual([undefined, "project-b"]);
    });
  });

  describe("given a process that routes an organization and a placement", () => {
    /** @scenario "A placement is not listed as a tenant to replay" */
    it("lists the organization and its projects, and never the placement", async () => {
      const { rows } = projectRowsOver({
        "project-a": "org-private",
        "project-b": "org-on-placement",
      });
      const listing = privateTenantListing({
        prisma: rows,
        canBePrivate: true,
        organizationIds: () => ["org-private", "placement_free1"],
      });

      expect(await listed(listing)).toEqual(["org-private", "project-a"]);
    });
  });

  describe("given a process with no private route", () => {
    /** @scenario "A process with no private route lists only the shared log's tenants" */
    it("offers no listing and never asks Postgres", () => {
      const { afters, rows } = projectRowsOver({ "project-a": "org-shared" });

      expect(
        privateTenantListing({ prisma: rows, canBePrivate: false, organizationIds: () => [] }),
      ).toBeUndefined();
      expect(afters).toEqual([]);
    });
  });
});

describe("given an organization created after the process looked it up", () => {
  /** @scenario "An organization created after a process booted resolves on its next lookup" */
  it("reads Postgres again on the next lookup and answers it, remembering no refusal", async () => {
    const organizations: string[] = [];
    const { directory, asked } = directoryOver({ organizations });
    const cached = cachedTenantDirectory(directory);

    await expect(cached.organizationForTenant("org_new")).resolves.toBeNull();
    organizations.push("org_new");

    await expect(cached.organizationForTenant("org_new")).resolves.toBe("org_new");
    expect(asked.filter((read) => read === "organization:org_new")).toHaveLength(2);
  });
});

describe("given an organization whose record was asked for before its row existed", () => {
  /** @scenario "An organization looked up before its row exists is looked up again" */
  it("finds the placement it was then created on", async () => {
    const organizations: string[] = [];
    const { directory } = directoryOver({
      organizations,
      recorded: { org_new: { clickhouse: "placement_free1" } },
    });
    const cached = cachedTenantDirectory(directory);

    await expect(cached.recordedPrivateDataplaneOf?.("org_new")).resolves.toEqual({
      clickhouseLabel: null,
      s3Label: null,
    });
    organizations.push("org_new");

    await expect(cached.recordedPrivateDataplaneOf?.("org_new")).resolves.toEqual({
      clickhouseLabel: "placement_free1",
      s3Label: null,
    });
  });
});

describe("given a process that remembers where an organization is", () => {
  /** @scenario "A process asks again where organizations are at each change of a group's move" */
  it("asks Postgres again once told to forget, also where an answer was on its way", async () => {
    const recorded: Record<string, { clickhouse?: string }> = { org_1: {} };
    const { directory } = directoryOver({ organizations: ["org_1"], recorded });
    const onItsWay: (() => void)[] = [];
    let isSlow = false;
    const cached = cachedTenantDirectory({
      ...directory,
      recordedPrivateDataplaneOf: async (organizationId) => {
        const answer = await directory.recordedPrivateDataplaneOf?.(organizationId);
        if (isSlow) await new Promise<void>((resolve) => onItsWay.push(resolve));
        return answer ?? { clickhouseLabel: null, s3Label: null };
      },
    });
    const labelOf = async () =>
      (await cached.recordedPrivateDataplaneOf?.("org_1"))?.clickhouseLabel;
    const first = await labelOf();
    cached.forgetRecorded?.();
    isSlow = true;
    const late = labelOf();
    await vi.waitFor(() => expect(onItsWay).toHaveLength(1));
    recorded.org_1 = { clickhouse: "placement_free1" };
    cached.forgetRecorded?.();
    isSlow = false;
    onItsWay[0]?.();

    expect([first, await late]).toEqual([null, null]);
    expect(await labelOf()).toBe("placement_free1");
  });
});

describe("given an organization the organization module recorded as private", () => {
  describe("when the stores ask for its record", () => {
    /** @scenario "A recorded private organization whose route is missing is refused, naming the variable" */
    it("answers the recorded labels, read once per process through the cache", async () => {
      const { directory, asked } = directoryOver({
        organizations: ["org_1"],
        recorded: { org_1: { clickhouse: "acme" } },
      });
      const cached = cachedTenantDirectory(directory);

      await expect(cached.recordedPrivateDataplaneOf?.("org_1")).resolves.toEqual({
        clickhouseLabel: "acme",
        s3Label: null,
      });
      await cached.recordedPrivateDataplaneOf?.("org_1");

      expect(asked).toEqual(["organization:org_1"]);
    });
  });

  describe("when Postgres stops answering", () => {
    const placed = { clickhouseLabel: "placement_free1", s3Label: null };

    /** A process that knows both organizations, its clock, and whether Postgres answers. */
    async function knownBefore() {
      const postgres = { isUp: true, isSilent: false, asked: 0 };
      const clock = { now: 0 };
      const recorded: Record<string, { clickhouse?: string }> = {
        org_placed: { clickhouse: "placement_free1" },
      };
      const { directory } = directoryOver({
        organizations: ["org_shared", "org_placed", "org_new"],
        recorded,
      });
      const cached = cachedTenantDirectory(
        {
          ...directory,
          recordedPrivateDataplaneOf: async (organizationId) => {
            postgres.asked += 1;
            if (postgres.isSilent) return new Promise(() => undefined);
            const answer = await directory.recordedPrivateDataplaneOf?.(organizationId);
            if (!postgres.isUp || answer === undefined) throw new Error("Postgres is away");
            return answer;
          },
        },
        100,
        { now: () => clock.now },
      );
      const recordOf = async (organizationId: string) =>
        cached.recordedPrivateDataplaneOf?.(organizationId);
      await recordOf("org_shared");
      await recordOf("org_placed");
      postgres.isUp = false;
      return { postgres, clock, recorded, recordOf };
    }

    /** @scenario "A short Postgres outage stops no organization a process knows" */
    it("answers what it knew for 5 minutes, and one on the shared server for as long as it runs", async () => {
      const { postgres, clock, recordOf } = await knownBefore();

      clock.now = 299_000;
      await expect(recordOf("org_placed")).resolves.toEqual(placed);
      await expect(recordOf("org_placed")).resolves.toEqual(placed);
      expect(postgres.asked, "one try, not one for each statement").toBe(3);

      clock.now = 300_000;
      await expect(recordOf("org_placed")).rejects.toThrow("Postgres is away");
      clock.now = 86_400_000;
      await expect(recordOf("org_shared")).resolves.toEqual({
        clickhouseLabel: null,
        s3Label: null,
      });
    });

    /** @scenario "A process that follows no placement asks again where an organization is" */
    it("asks for an organization on the shared server again after 5 minutes", async () => {
      const { postgres, clock, recorded, recordOf } = await knownBefore();
      postgres.isUp = true;
      recorded.org_shared = { clickhouse: "placement_free1" };

      clock.now = 299_000;
      await recordOf("org_shared");
      const before = postgres.asked;
      clock.now = 300_000;
      const asks = await recordOf("org_shared");

      expect([before, postgres.asked]).toEqual([2, 3]);
      expect(asks, "the statement that asks does not wait").toEqual({
        clickhouseLabel: null,
        s3Label: null,
      });
      await vi.waitFor(async () => expect(await recordOf("org_shared")).toEqual(placed));
    });

    /** @scenario "A statement never waits for Postgres to say again that nothing is recorded" */
    it("serves every statement at once while Postgres does not answer, with one read", async () => {
      // A statement that waited would never end with these timers.
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      onTestFinished(() => void vi.useRealTimers());
      const { postgres, clock, recordOf } = await knownBefore();
      postgres.isSilent = true;
      const shared = { clickhouseLabel: null, s3Label: null };

      clock.now = 300_000;
      const together = await Promise.all([1, 2, 3].map(() => recordOf("org_shared")));
      const afterThree = postgres.asked;
      clock.now = 329_000;
      await recordOf("org_shared");
      const withinTheLimit = postgres.asked;
      clock.now = 330_000;
      await expect(recordOf("org_shared")).resolves.toEqual(shared);

      expect(together).toEqual([shared, shared, shared]);
      expect([afterThree, withinTheLimit, postgres.asked]).toEqual([3, 3, 4]);
    });

    /** @scenario "An organization that was not used for 5 minutes waits for its label" */
    it("goes by the new label at once where the organization was not used for a while", async () => {
      const { postgres, clock, recorded, recordOf } = await knownBefore();
      postgres.isUp = true;
      recorded.org_shared = { clickhouse: "placement_free1" };

      clock.now = 300_001;
      const together = await Promise.all([1, 2].map(() => recordOf("org_shared")));

      expect(together).toEqual([placed, placed]);
      expect(postgres.asked).toBe(3);
    });

    /** @scenario "An organization that was not used for 5 minutes waits for its label" */
    it("waits one second at most, and goes by what it knew where Postgres does not answer", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      onTestFinished(() => void vi.useRealTimers());
      const { postgres, clock, recordOf } = await knownBefore();
      postgres.isSilent = true;
      let isAnswered = false;

      clock.now = 300_001;
      const first = recordOf("org_shared").finally(() => (isAnswered = true));
      await vi.advanceTimersByTimeAsync(999);
      const wasAnswered = isAnswered;
      await vi.advanceTimersByTimeAsync(1);
      const shared = { clickhouseLabel: null, s3Label: null };

      expect(wasAnswered).toBe(false);
      await expect(first).resolves.toEqual(shared);
      clock.now = 301_001;
      await expect(recordOf("org_shared"), "the next one goes on at once").resolves.toEqual(shared);
      expect(postgres.asked).toBe(3);
    });

    /** @scenario "A statement never waits for Postgres to say again that nothing is recorded" */
    it("reads an organization that several statements ask for at once only once", async () => {
      const { postgres, recordOf } = await knownBefore();
      postgres.isUp = true;

      await Promise.all([1, 2, 3].map(() => recordOf("org_new")));

      expect(postgres.asked).toBe(3);
    });

    /** @scenario "A short Postgres outage stops no organization a process knows" */
    it("refuses an organization it never read, and reads each again once Postgres answers", async () => {
      const { postgres, clock, recordOf } = await knownBefore();

      await expect(recordOf("org_new")).rejects.toThrow("Postgres is away");
      clock.now = 100_000;
      await expect(recordOf("org_placed")).resolves.toEqual(placed);
      postgres.isUp = true;
      clock.now = 106_000;
      await expect(recordOf("org_placed")).resolves.toEqual(placed);
      await expect(recordOf("org_new")).resolves.toEqual({ clickhouseLabel: null, s3Label: null });

      expect(postgres.asked).toBe(6);
    });
  });

  describe("when the copy back to shared releases its record", () => {
    /** @scenario "The flip back releases the recorded label so shared serves the organization" */
    it("answers nothing recorded within a minute, then keeps that answer for 5 minutes", async () => {
      const recorded: Record<string, { clickhouse?: string }> = { org_1: { clickhouse: "acme" } };
      const { directory, asked } = directoryOver({ organizations: ["org_1"], recorded });
      let clock = 0;
      const cached = cachedTenantDirectory(directory, 100, { now: () => clock });

      await cached.recordedPrivateDataplaneOf?.("org_1");
      recorded.org_1 = {};
      clock = 30_000;
      const within = await cached.recordedPrivateDataplaneOf?.("org_1");
      clock = 61_000;
      const after = await cached.recordedPrivateDataplaneOf?.("org_1");
      clock = 360_000;
      await cached.recordedPrivateDataplaneOf?.("org_1");

      expect(within?.clickhouseLabel).toBe("acme");
      expect(after).toEqual({ clickhouseLabel: null, s3Label: null });
      expect(asked).toEqual(["organization:org_1", "organization:org_1"]);
    });
  });
});
