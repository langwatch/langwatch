/**
 * The team gate over the real feature-flag module on its live repository, with the flag table
 * answering or failing at the Postgres client: team Langy's kill switch is off while its stored
 * settings can't be read (ADR-232 decision 17). Spec: specs/langy/team-conversation.feature.
 */
import { AuthzApi } from "@langwatch/authz-contract";
import { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import { featureFlagProcessModule } from "@langwatch/feature-flag-process";
import { LANGY_TEAM_ACTOR_USER_ID, LANGY_TEAM_KEY_PERMISSIONS } from "@langwatch/langy-contract";
import { OrganizationApi } from "@langwatch/organization-contract";
import { bootInstalledProcess } from "@langwatch/process";
import type { StoresMemberSource } from "@langwatch/process-stores";
import { testPeer } from "@langwatch/process/testing";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { UserProfile } from "@langwatch/user-contract";
import { afterEach, describe, expect, it, vi } from "vitest";

import { LangyAccessService } from "../langy-access.service.ts";
import { LangyTeamAccessService } from "../langy-team-access.service.ts";
import { LANGY_TEAM_READ, LangyTeamReadGateService } from "../langy-team-read-gate.service.ts";

const RELEASE_LANGY_TEAM = "release_langy_team_enabled";
const PROJECT_ID = "project_1";
const ORGANIZATION_ID = "org_1";
const USER_ID = "member_1";
const ASK = { projectId: PROJECT_ID, userId: USER_ID };

type StoredFlag = { enabled: boolean; rules: unknown };

/** The FeatureFlag table at the Postgres client: rows by key, or every read failing. */
function flagTable() {
  const rows = new Map<string, StoredFlag>();
  let failing = false;
  return {
    rows,
    fail: () => {
      failing = true;
    },
    client: {
      featureFlag: {
        findUnique: async ({ where }: { where: { key: string } }) => {
          if (failing) throw new Error("connection terminated");
          return rows.get(where.key) ?? null;
        },
      },
    },
  };
}

function liveStores(client: unknown): StoresMemberSource {
  return {
    tier: "live",
    order: ["prisma"],
    read: (name) => {
      if (name === "prisma") return client;
      throw new Error(`No "${name}" store in this test.`);
    },
  };
}

/** The real feature-flag module, installed as a process installs it, over the given table. */
async function bootFlags(table: ReturnType<typeof flagTable>) {
  return bootInstalledProcess({
    role: "api",
    modules: [featureFlagProcessModule],
    config: { "feature-flag": { forceEnable: [], overrides: {}, legacy: {} } },
    stores: liveStores(table.client),
    peers: [
      testPeer({ token: AuthzApi, instance: createApiFixture<AuthzApi>({}) }),
      testPeer({ token: OrganizationApi, instance: createApiFixture<OrganizationApi>({}) }),
    ],
  });
}

/** The gate langy installs: the release asked through the real flags, then membership. */
function gateOver(featureFlags: FeatureFlagApi): LangyTeamReadGateService {
  const team = LangyTeamAccessService.create({
    authz: createApiFixture<LangyTeamAccessDeps["authz"]>({
      getScope: async () => ({
        type: "project",
        id: PROJECT_ID,
        teamId: "team_1",
        organizationId: ORGANIZATION_ID,
        kind: "application",
      }),
      effectivePermissions: async () => [...LANGY_TEAM_KEY_PERMISSIONS],
    }),
    projects: createApiFixture<LangyTeamAccessDeps["projects"]>({
      findIdentity: async (id) => ({
        id,
        name: "Shop",
        slug: "shop",
        teamId: "team_1",
        organizationId: ORGANIZATION_ID,
        isPersonal: false,
        ownerUserId: null,
        kind: "application",
      }),
    }),
    organizations: createApiFixture<LangyTeamAccessDeps["organizations"]>(),
    teamRelease: LangyAccessService.create({ featureFlags }),
    users: createApiFixture<LangyTeamAccessDeps["users"]>({
      findById: async ({ id }) => ({ id, email: `${id}@shop.test` }) as UserProfile,
    }),
  });
  return LangyTeamReadGateService.create({
    projects: { getOrganizationId: async () => ORGANIZATION_ID },
    team,
  });
}

type LangyTeamAccessDeps = Parameters<typeof LangyTeamAccessService.create>[0];

const switchedOffForTheOrganisation: StoredFlag = {
  enabled: true,
  rules: [{ match: { organizationId: ORGANIZATION_ID }, enabled: false }],
};

afterEach(() => {
  vi.useRealTimers();
});

describe("LangyTeamReadGateService.ask over the real feature flags", () => {
  describe("given team Langy's flag settings can be read", () => {
    it("answers a member of a project nobody switched off", async () => {
      const table = flagTable();
      const runtime = await bootFlags(table);
      try {
        const gate = gateOver(runtime.service(FeatureFlagApi));

        await expect(gate.ask(ASK)).resolves.toBe(LANGY_TEAM_READ.MEMBER);
      } finally {
        await runtime.stop();
      }
    });
  });

  describe("given an organisation switched off, read before the settings became unreadable", () => {
    /** @scenario "Team Langy is off while its flag settings can't be read" */
    it("answers no team once the read is no longer held", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      const table = flagTable();
      table.rows.set(RELEASE_LANGY_TEAM, switchedOffForTheOrganisation);
      const runtime = await bootFlags(table);
      try {
        const gate = gateOver(runtime.service(FeatureFlagApi));
        await expect(gate.ask(ASK)).resolves.toBe(LANGY_TEAM_READ.NO_TEAM);

        table.fail();
        vi.setSystemTime(Date.now() + 5_000);

        await expect(gate.ask(ASK)).resolves.toBe(LANGY_TEAM_READ.NO_TEAM);
        await expect(gate.ask(ASK)).resolves.toBe(LANGY_TEAM_READ.NO_TEAM);
      } finally {
        await runtime.stop();
      }
    });
  });

  describe("given a process that has not read the settings and can't read them", () => {
    /** @scenario "Team Langy is off while its flag settings can't be read" */
    it("answers no team for an organisation switched off", async () => {
      const table = flagTable();
      table.rows.set(RELEASE_LANGY_TEAM, switchedOffForTheOrganisation);
      table.fail();
      const runtime = await bootFlags(table);
      try {
        const gate = gateOver(runtime.service(FeatureFlagApi));

        await expect(gate.ask(ASK)).resolves.toBe(LANGY_TEAM_READ.NO_TEAM);
      } finally {
        await runtime.stop();
      }
    });

    /** @scenario "Team Langy is off while its flag settings can't be read" */
    it("answers no team for an organisation on the default", async () => {
      const table = flagTable();
      table.fail();
      const runtime = await bootFlags(table);
      try {
        const gate = gateOver(runtime.service(FeatureFlagApi));

        await expect(gate.ask(ASK)).resolves.toBe(LANGY_TEAM_READ.NO_TEAM);
      } finally {
        await runtime.stop();
      }
    });
  });
});

describe("LangyTeamReadGateService.askForTeam over the real feature flags", () => {
  /** @scenario "A team turn asks team Langy's release, not a person's membership" */
  it("answers that the team may act where team Langy is on, and no team where it is off", async () => {
    const table = flagTable();
    const runtime = await bootFlags(table);
    try {
      const gate = gateOver(runtime.service(FeatureFlagApi));
      await expect(gate.askForTeam({ projectId: PROJECT_ID })).resolves.toBe(
        LANGY_TEAM_READ.MEMBER,
      );
    } finally {
      await runtime.stop();
    }

    const off = flagTable();
    off.rows.set(RELEASE_LANGY_TEAM, switchedOffForTheOrganisation);
    const offRuntime = await bootFlags(off);
    try {
      const gate = gateOver(offRuntime.service(FeatureFlagApi));
      await expect(gate.askForTeam({ projectId: PROJECT_ID })).resolves.toBe(
        LANGY_TEAM_READ.NO_TEAM,
      );
    } finally {
      await offRuntime.stop();
    }
  });

  it("never asks whether anyone holds the team key", async () => {
    const asked: string[] = [];
    const gate = LangyTeamReadGateService.create({
      projects: { getOrganizationId: async () => ORGANIZATION_ID },
      team: {
        isTeamReleasedFor: async ({ userId }) => {
          asked.push(`release:${userId}`);
          return true;
        },
        isTeamMember: async ({ userId }) => {
          asked.push(`member:${userId}`);
          return false;
        },
      },
    });

    await expect(gate.askForTeam({ projectId: PROJECT_ID })).resolves.toBe(LANGY_TEAM_READ.MEMBER);
    expect(asked).toEqual([`release:${LANGY_TEAM_ACTOR_USER_ID}`]);
  });
});
