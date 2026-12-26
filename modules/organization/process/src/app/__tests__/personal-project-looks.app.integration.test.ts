/**
 * @vitest-environment node
 *
 * Who looked inside a personal project, over memory repositories, by who asks for the list.
 * @see specs/ai-gateway/governance/personal-project-readers.feature
 */
import { type AuthzApi, AuthzScopeNotFoundError } from "@langwatch/authz-contract";
import {
  AuditTrailDeniedError,
  personalProjectLooksSchema,
} from "@langwatch/organization-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { Temporal } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import {
  type MemoryAuditLogRow,
  MemoryOrganizationDatabase,
} from "../../repositories/memory/memory.organization.database.ts";
import { OrganizationModule } from "../organization.app.ts";
import { organizationModuleSetup } from "./support/organization-module-setup.ts";

const ACME = "org-acme";
const OLIVES = "project-olive";
const ADAMS = "project-adam";
const SHOP = "project-shop";
/** Personal, with no clear owner on record. */
const NOBODYS = "project-ownerless";
const OWNERS: Record<string, string> = { [OLIVES]: "olive", [ADAMS]: "adam" };
const NAMES = { olive: "Olive", adam: "Adam", vera: "Vera", ada: "Ada", staff: "Sam Operator" };

/** Whose a project is, as authz answers it from the records. */
const getScope: AuthzApi["getScope"] = async ({ projectId = "" }) => {
  if (![OLIVES, ADAMS, SHOP, NOBODYS].includes(projectId)) {
    throw new AuthzScopeNotFoundError({ projectId });
  }
  return {
    type: "project",
    id: projectId,
    teamId: `team-of-${projectId}`,
    organizationId: ACME,
    isPersonal: projectId !== SHOP,
    ownerUserId: OWNERS[projectId] ?? null,
  };
};

const ago = ({ days = 0, minutes = 0 }: { days?: number; minutes?: number }) =>
  Temporal.Instant.fromEpochMilliseconds(Date.now() - (days * 24 * 60 + minutes) * 60_000);

/** One row as authz writes it for a look into Olive's project, unless told otherwise. */
function look({
  id,
  metadata,
  ...overrides
}: Partial<Omit<MemoryAuditLogRow, "metadata">> & {
  id: string;
  metadata?: Record<string, unknown>;
}): MemoryAuditLogRow {
  return {
    id,
    createdAt: ago({ minutes: 1 }),
    userId: "vera",
    organizationId: ACME,
    projectId: OLIVES,
    action: "personal_project.view",
    payload: null,
    ipAddress: null,
    userAgent: null,
    error: null,
    args: null,
    targetKind: null,
    targetId: null,
    before: null,
    after: null,
    ...overrides,
    metadata: {
      because: "right",
      permission: "traces:view",
      projectIds: [OLIVES],
      ownerUserIds: ["olive"],
      ...metadata,
    },
  };
}

async function acme(rows: MemoryAuditLogRow[] = []) {
  const memory = MemoryOrganizationDatabase.create();
  memory.auditLogs.push(...rows);
  for (const [id, name] of Object.entries(NAMES)) {
    memory.users.set(id, { id, name, email: `${id}@acme.test`, deactivatedAt: null });
  }
  // No entitlement peer is given: asking for a plan would throw.
  const permissions = createApiFixture<AuthzApi>({ getScope }, "AuthzApi");
  const app = await OrganizationModule.create(organizationModuleSetup({ permissions, memory }));
  return ({
    by,
    projectId = OLIVES,
    organizationId = ACME,
  }: {
    by: string;
    projectId?: string;
    organizationId?: string;
  }) => app.getPersonalProjectLooks({ organizationId, projectId }, { id: by });
}

describe("given looks inside Olive's personal project", () => {
  const manyProjects = [OLIVES, ...Array.from({ length: 29 }, (_, n) => `project-other-${n}`)];
  const rows = [
    look({ id: "vera", createdAt: ago({ minutes: 40 }) }),
    look({
      id: "key",
      createdAt: ago({ minutes: 30 }),
      userId: "ada",
      metadata: { apiKeyId: "key-1", apiKeyName: "nightly export", channel: "api" },
    }),
    look({
      id: "staff",
      createdAt: ago({ minutes: 20 }),
      userId: "adam",
      metadata: { impersonatorId: "staff" },
    }),
    look({
      id: "many",
      createdAt: ago({ minutes: 10 }),
      projectId: null,
      metadata: {
        projectIds: manyProjects,
        ownerUserIds: ["olive", ...manyProjects.slice(1).map((id) => `owner-of-${id}`)],
      },
    }),
    look({
      id: "staff-key",
      createdAt: ago({ minutes: 5 }),
      metadata: { apiKeyId: "key-2", staffPrincipal: "LangWatch staff" },
    }),
    look({ id: "nobodys-key", createdAt: ago({ minutes: 4 }), userId: "apikey:key-3" }),
    look({
      id: "adams",
      projectId: ADAMS,
      metadata: { projectIds: [ADAMS], ownerUserIds: ["adam"] },
    }),
    look({ id: "a-prompt", action: "prompts.create" }),
    look({ id: "elsewhere", organizationId: "org-birch" }),
  ];

  /** @scenario "PP60 The owner sees who looked inside" */
  it("lists each look newest first, with who and how", async () => {
    const read = await acme(rows);

    const { looks } = await read({ by: "olive" });

    expect(looks.map(({ name, withKey, byStaff }) => ({ name, withKey, byStaff }))).toEqual([
      { name: null, withKey: true, byStaff: false },
      { name: null, withKey: false, byStaff: true },
      { name: "Vera", withKey: false, byStaff: false },
      { name: "Adam", withKey: false, byStaff: true },
      { name: "Ada", withKey: true, byStaff: false },
      { name: "Vera", withKey: false, byStaff: false },
    ]);
    const times = looks.map(({ lookedAt }) => lookedAt.getTime());
    expect(times).toEqual(times.toSorted((a, b) => b - a));
  });

  /** @scenario "PP60b The owner's list names nobody else's project" */
  it("holds no other project, owner, address, permission or member of staff", async () => {
    const read = await acme(rows);

    const answer = await read({ by: "olive" });

    expect(personalProjectLooksSchema.validate(answer)).toBe(true);
    expect(JSON.stringify(answer)).not.toMatch(
      /project-|owner-of|acme\.test|traces:view|right|Sam Operator|nightly export|key-\d/,
    );
  });

  /** @scenario "PP60c Only the owner reads the list" */
  it("is refused to everyone but the owner, and to Olive about Adam's", async () => {
    const read = await acme(rows);

    for (const by of ["adam", "vera", "ada", "mia"]) {
      await expect(read({ by })).rejects.toThrow(AuditTrailDeniedError);
    }
    await expect(read({ by: "olive", projectId: ADAMS })).rejects.toThrow(AuditTrailDeniedError);
    for (const projectId of [SHOP, NOBODYS, "project-nobody-has"]) {
      await expect(read({ by: "olive", projectId })).rejects.toThrow(AuditTrailDeniedError);
    }
    await expect(read({ by: "olive", organizationId: "org-birch" })).rejects.toThrow(
      AuditTrailDeniedError,
    );
  });
});

describe("given many looks, or none", () => {
  /** @scenario "PP60e The list stops at 50 looks and 90 days" */
  it("stops at the newest 50", async () => {
    const rows = Array.from({ length: 60 }, (_, n) =>
      look({ id: `look-${n}`, createdAt: ago({ minutes: n + 1 }) }),
    );
    const read = await acme(rows);

    const { looks } = await read({ by: "olive" });

    expect(looks).toHaveLength(50);
    expect(looks[0]!.lookedAt.getTime()).toBe(rows[0]!.createdAt.epochMilliseconds);
    expect(looks[49]!.lookedAt.getTime()).toBe(rows[49]!.createdAt.epochMilliseconds);
  });

  /** @scenario "PP60e The list stops at 50 looks and 90 days" */
  it("stops at 90 days", async () => {
    const rows = [
      look({ id: "in", createdAt: ago({ days: 89 }) }),
      look({ id: "out", createdAt: ago({ days: 91 }) }),
    ];
    const read = await acme(rows);

    expect((await read({ by: "olive" })).looks).toHaveLength(1);
  });

  it("is empty when nobody has looked", async () => {
    const read = await acme();

    await expect(read({ by: "olive" })).resolves.toEqual({ looks: [] });
  });
});
