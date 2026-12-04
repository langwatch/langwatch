/**
 * The key map push: what a pushed server and the conflict markers hold after a reconcile.
 * @see specs/lwql/isolation.feature
 * @vitest-environment node
 */
import { createHash } from "node:crypto";

import type { TenantRoute } from "@langwatch/clickhouse-client";
import type { ProjectApi } from "@langwatch/project-contract";
import { projectOverMemory, type SeededProject } from "@langwatch/project-process/testing";
import { createTestLogger } from "@langwatch/test-harness";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import type { LwqlKeyMapInsertRow } from "../../repositories/langwatch-ql-provisioning.repository.ts";
import {
  LWQL_FOREIGN_TENANT_PAGE_SIZE,
  LwqlPushedKeyMapRepository,
} from "../../repositories/langwatch-ql-pushed-key-map.repository.ts";
import { MemoryLwqlKeyMapConflictRepository } from "../../repositories/memory/memory.langwatch-ql-key-map-conflict.repository.ts";
import { MemoryLwqlPushedKeyMapRepository } from "../../repositories/memory/memory.langwatch-ql-pushed-key-map.repository.ts";
import type { LwqlKeyMapModeResult } from "../../rules/lwql-private-key-map-mode.rules.ts";
import { lwqlOrganizationKeyHash } from "../../rules/lwql-pushed-key-map.rules.ts";
import { LwqlRoutedPushTargetsService } from "../langwatch-ql-key-map-push-targets.service.ts";
import { LwqlKeyMapPushService } from "../langwatch-ql-key-map-push.service.ts";

const PUSHED: LwqlKeyMapModeResult = { kind: "mode", mode: "pushed" };
const SERVER_A = "https://a.example/customer_db";
const SERVER_B = "https://b.example/customer_db";

/** The project module itself over memory, seeded with these projects. */
async function projectsOf(projects: readonly SeededProject[]) {
  return (await projectOverMemory({ projects })).projects;
}

/**
 * The production targets over a route table: `routes` places a project on a server URL, and
 * `tables` is the key map each server holds. A routed server with no table refuses the login.
 */
function targetsOf({
  routes,
  tables = new Map(),
}: {
  routes: ReadonlyMap<string, string>;
  tables?: ReadonlyMap<string, LwqlPushedKeyMapRepository>;
}) {
  return LwqlRoutedPushTargetsService.create({
    route: async ({ tenantIds: [projectId = ""] }): Promise<TenantRoute> => {
      const url = routes.get(projectId);
      return url === undefined ? { kind: "shared" } : { kind: "private", organizationId: "o", url };
    },
    openRepository: ({ url }) => {
      const repository = tables.get(url);
      if (repository === undefined) throw new Error("login refused");
      return { repository, close: async () => undefined };
    },
  });
}

/** A server whose key map always has another full page of foreign tenants after any cursor. */
class EndlessForeignTenants extends LwqlPushedKeyMapRepository {
  readonly inserted: LwqlKeyMapInsertRow[] = [];
  pagesRead = 0;

  async insertRows({ rows }: { rows: readonly LwqlKeyMapInsertRow[] }): Promise<void> {
    this.inserted.push(...rows);
  }

  async findPresentRows(): Promise<LwqlKeyMapInsertRow[]> {
    return [];
  }

  async findForeignTenantIds(): Promise<string[]> {
    const first = this.pagesRead * LWQL_FOREIGN_TENANT_PAGE_SIZE;
    this.pagesRead += 1;
    return Array.from(
      { length: LWQL_FOREIGN_TENANT_PAGE_SIZE },
      (_, index) => `x${String(first + index).padStart(8, "0")}`,
    );
  }
}

const routedTo = (server: string, projectIds: readonly string[]) =>
  new Map(projectIds.map((id) => [id, server]));

const hashOf = ({ organizationId, lwqlKey }: { organizationId: string; lwqlKey: string }) =>
  lwqlOrganizationKeyHash({ organizationId, lwqlKey });

describe("LwqlKeyMapPushService", () => {
  describe("given a pushed organisation whose server holds an old row and lacks the rest", () => {
    /** @scenario "A reconcile inserts every live project's missing row and deletes nothing" */
    it("when it is pushed, then every keyed project has its row, the old row stays and the aggregate has none", async () => {
      const projects = [
        ...Array.from({ length: 1_204 }, (_, index) => ({
          id: `p${String(index).padStart(5, "0")}`,
          organizationId: "org-a",
          lwqlKey: `key-${index}`,
        })),
        { id: "p_aggregate", organizationId: "org-a", lwqlKey: "" },
      ];
      const table = MemoryLwqlPushedKeyMapRepository.create({
        rows: [
          { TenantId: "p00000", KeyHash: "old-hash" },
          { TenantId: "p_archived", KeyHash: "archived-hash" },
        ],
      });
      const service = LwqlKeyMapPushService.create({
        projects: await projectsOf(projects),
        targets: targetsOf({
          routes: routedTo(SERVER_A, ["p00000"]),
          tables: new Map([[SERVER_A, table]]),
        }),
        conflicts: MemoryLwqlKeyMapConflictRepository.create(),
        keyMapModeOf: () => PUSHED,
      });

      const outcome = await service.push({ organizationId: "org-a", onFailure: "throw" });

      const held = table.heldRows();
      expect(outcome).toMatchObject({ kind: "pushed", inserted: 1_204, skippedProjects: 1 });
      expect(held.filter((row) => row.TenantId === "p00001")).toEqual([
        { TenantId: "p00001", KeyHash: hashOf({ organizationId: "org-a", lwqlKey: "key-1" }) },
      ]);
      expect(held).toContainEqual({ TenantId: "p00000", KeyHash: "old-hash" });
      expect(held).toContainEqual({ TenantId: "p_archived", KeyHash: "archived-hash" });
      expect(held.some((row) => row.TenantId === "p_aggregate")).toBe(false);
      expect(held).toHaveLength(1_204 + 2);
    });
  });

  describe("given a server that already holds every row", () => {
    it("when it is pushed again, then it inserts nothing", async () => {
      const projects = [{ id: "p1", organizationId: "org-a", lwqlKey: "k1" }];
      const table = MemoryLwqlPushedKeyMapRepository.create();
      const service = LwqlKeyMapPushService.create({
        projects: await projectsOf(projects),
        targets: targetsOf({
          routes: routedTo(SERVER_A, ["p1"]),
          tables: new Map([[SERVER_A, table]]),
        }),
        conflicts: MemoryLwqlKeyMapConflictRepository.create(),
        keyMapModeOf: () => PUSHED,
      });
      await service.push({ organizationId: "org-a", onFailure: "throw" });

      const outcome = await service.push({ organizationId: "org-a", onFailure: "throw" });

      expect(outcome).toMatchObject({ kind: "pushed", inserted: 0 });
      expect(table.heldRows()).toHaveLength(1);
    });
  });

  describe("given an organisation in postgres mode", () => {
    it("when it is pushed, then the server is not written", async () => {
      const table = MemoryLwqlPushedKeyMapRepository.create();
      const service = LwqlKeyMapPushService.create({
        projects: await projectsOf([{ id: "p1", organizationId: "org-a", lwqlKey: "k1" }]),
        targets: targetsOf({
          routes: routedTo(SERVER_A, ["p1"]),
          tables: new Map([[SERVER_A, table]]),
        }),
        conflicts: MemoryLwqlKeyMapConflictRepository.create(),
        keyMapModeOf: () => ({ kind: "mode", mode: "postgres" }),
      });

      const outcome = await service.push({ organizationId: "org-a", onFailure: "throw" });

      expect(outcome).toEqual({ kind: "skipped" });
      expect(table.heldRows()).toEqual([]);
    });
  });

  describe("given the table holds more rows than twice the organisation's projects", () => {
    /** @scenario "A read-back past its limit stops the reconcile by name and writes nothing" */
    it("when it is pushed, then it throws by name and inserts nothing", async () => {
      const crowded = ["h1", "h2", "h3"].map((KeyHash) => ({ TenantId: "p1", KeyHash }));
      const table = MemoryLwqlPushedKeyMapRepository.create({ rows: crowded });
      const service = LwqlKeyMapPushService.create({
        projects: await projectsOf([{ id: "p1", organizationId: "org-a", lwqlKey: "k1" }]),
        targets: targetsOf({
          routes: routedTo(SERVER_A, ["p1"]),
          tables: new Map([[SERVER_A, table]]),
        }),
        conflicts: MemoryLwqlKeyMapConflictRepository.create(),
        keyMapModeOf: () => PUSHED,
      });

      await expect(
        service.push({ organizationId: "org-a", onFailure: "throw" }),
      ).rejects.toMatchObject({
        name: "LwqlPushedKeyMapReadBackLimitError",
        organizationId: "org-a",
      });
      expect(table.heldRows()).toEqual(crowded);
    });
  });

  describe("given a row on A's server naming a project of organisation B", () => {
    const projects: SeededProject[] = [
      { id: "pa", organizationId: "org-a", lwqlKey: "ka" },
      { id: "pb", organizationId: "org-b", lwqlKey: "kb" },
    ];

    async function pushA({ serverOfB }: { serverOfB: string }) {
      const table = MemoryLwqlPushedKeyMapRepository.create({
        rows: [{ TenantId: "pb", KeyHash: "b-hash" }],
      });
      const conflicts = MemoryLwqlKeyMapConflictRepository.create();
      const service = LwqlKeyMapPushService.create({
        projects: await projectsOf(projects),
        targets: targetsOf({
          routes: new Map([
            ["pa", SERVER_A],
            ["pb", serverOfB],
          ]),
          tables: new Map([[SERVER_A, table]]),
        }),
        conflicts,
        keyMapModeOf: ({ organizationId }) =>
          organizationId === "org-a" ? PUSHED : { kind: "mode", mode: "postgres" },
      });
      await service.push({ organizationId: "org-a", onFailure: "throw" });
      return { table, conflicts };
    }

    /** @scenario "A row naming another organisation's project refuses only the organisation being pushed" */
    it("when B is placed on another server, then only A is marked and no row is deleted", async () => {
      const { table, conflicts } = await pushA({ serverOfB: SERVER_B });

      await expect(conflicts.findMarkedOrganizationIds()).resolves.toEqual(["org-a"]);
      expect(table.heldRows()).toContainEqual({ TenantId: "pb", KeyHash: "b-hash" });
    });

    /** @scenario "A row naming a project of an organisation placed on the same server and database refuses both" */
    it("when B is placed on the same server and database, then both are marked and no row is deleted", async () => {
      const { table, conflicts } = await pushA({ serverOfB: SERVER_A });

      await expect(conflicts.findMarkedOrganizationIds()).resolves.toEqual(["org-a", "org-b"]);
      expect(table.heldRows()).toContainEqual({ TenantId: "pb", KeyHash: "b-hash" });
    });
  });

  describe("given A's server holding two of B's projects, the first one looked up placed elsewhere", () => {
    async function pushA({ serverOfSecond }: { serverOfSecond: string }) {
      const table = MemoryLwqlPushedKeyMapRepository.create({
        rows: [
          { TenantId: "pb1", KeyHash: "b1-hash" },
          { TenantId: "pb2", KeyHash: "b2-hash" },
        ],
      });
      const conflicts = MemoryLwqlKeyMapConflictRepository.create();
      const { logger, lines } = createTestLogger();
      const real = await projectsOf([
        { id: "pa", organizationId: "org-a", lwqlKey: "ka" },
        { id: "pb1", organizationId: "org-b", lwqlKey: "kb1" },
        { id: "pb2", organizationId: "org-b", lwqlKey: "kb2" },
      ]);
      const service = LwqlKeyMapPushService.create({
        // The lookup promises no order: pin the one where B's elsewhere project comes first.
        projects: createApiFixture<ProjectApi>({
          findLwqlKeysByOrganization: (input) => real.findLwqlKeysByOrganization(input),
          findOrganizationIds: async (input) =>
            (await real.findOrganizationIds(input)).toSorted((left, right) =>
              left.id.localeCompare(right.id),
            ),
        }),
        targets: targetsOf({
          routes: new Map([
            ["pa", SERVER_A],
            ["pb1", SERVER_B],
            ["pb2", serverOfSecond],
          ]),
          tables: new Map([[SERVER_A, table]]),
        }),
        conflicts,
        keyMapModeOf: ({ organizationId }) =>
          organizationId === "org-a" ? PUSHED : { kind: "mode", mode: "postgres" },
        logger,
      });
      await service.push({ organizationId: "org-a", onFailure: "throw" });
      const placedElsewhere = lines.filter((line) => line.otherOrganizationId === "org-b");
      return { conflicts, placedElsewhere };
    }

    /** @scenario "A row naming a project of an organisation placed on the same server and database refuses both" */
    it("when B's second project is on A's server, then both are marked and nothing says B is elsewhere", async () => {
      const { conflicts, placedElsewhere } = await pushA({ serverOfSecond: SERVER_A });

      await expect(conflicts.findMarkedOrganizationIds()).resolves.toEqual(["org-a", "org-b"]);
      expect(placedElsewhere).toEqual([]);
    });

    /** @scenario "A row naming another organisation's project refuses only the organisation being pushed" */
    it("when neither of B's projects is on A's server, then only A is marked and B is logged once", async () => {
      const { conflicts, placedElsewhere } = await pushA({ serverOfSecond: SERVER_B });

      await expect(conflicts.findMarkedOrganizationIds()).resolves.toEqual(["org-a"]);
      expect(placedElsewhere).toHaveLength(1);
    });
  });

  describe("given a row on A's server naming an archived project of A itself", () => {
    it("when A is pushed, then nobody is marked", async () => {
      const table = MemoryLwqlPushedKeyMapRepository.create({
        rows: [{ TenantId: "p_archived", KeyHash: "old" }],
      });
      const conflicts = MemoryLwqlKeyMapConflictRepository.create();
      const service = LwqlKeyMapPushService.create({
        projects: await projectsOf([
          { id: "pa", organizationId: "org-a", lwqlKey: "ka" },
          { id: "p_archived", organizationId: "org-a", lwqlKey: "gone", archived: true },
        ]),
        targets: targetsOf({
          routes: routedTo(SERVER_A, ["pa"]),
          tables: new Map([[SERVER_A, table]]),
        }),
        conflicts,
        keyMapModeOf: () => PUSHED,
      });

      await service.push({ organizationId: "org-a", onFailure: "throw" });

      await expect(conflicts.findMarkedOrganizationIds()).resolves.toEqual([]);
    });
  });

  describe("given more of A's own archived projects on its server than one foreign page", () => {
    /** @scenario "A foreign project is found however many of the organisation's own archived projects the key map holds" */
    it("when A is pushed, then the foreign project sorting after them all still marks A", async () => {
      const archived = Array.from({ length: LWQL_FOREIGN_TENANT_PAGE_SIZE + 1 }, (_, index) => ({
        id: `pa_archived_${String(index).padStart(5, "0")}`,
        organizationId: "org-a",
        lwqlKey: "gone",
        archived: true,
      }));
      const rows = [
        ...archived.map(({ id }) => ({ TenantId: id, KeyHash: "old" })),
        { TenantId: "zz_pb", KeyHash: "b-hash" },
      ];
      const table = MemoryLwqlPushedKeyMapRepository.create({ rows });
      const conflicts = MemoryLwqlKeyMapConflictRepository.create();
      const real = await projectsOf([
        { id: "pa", organizationId: "org-a", lwqlKey: "ka" },
        { id: "zz_pb", organizationId: "org-b", lwqlKey: "kb" },
        ...archived,
      ]);
      const lookups: number[] = [];
      const service = LwqlKeyMapPushService.create({
        // The real module, counting the ids each organisation lookup asks for.
        projects: createApiFixture<ProjectApi>({
          findLwqlKeysByOrganization: (input) => real.findLwqlKeysByOrganization(input),
          findOrganizationIds: (input) => {
            lookups.push(input.projectIds.length);
            return real.findOrganizationIds(input);
          },
        }),
        targets: targetsOf({
          routes: new Map([
            ["pa", SERVER_A],
            ["zz_pb", SERVER_B],
          ]),
          tables: new Map([[SERVER_A, table]]),
        }),
        conflicts,
        keyMapModeOf: ({ organizationId }) =>
          organizationId === "org-a" ? PUSHED : { kind: "mode", mode: "postgres" },
      });

      const outcome = await service.push({ organizationId: "org-a", onFailure: "throw" });

      expect(outcome).toMatchObject({ kind: "pushed", conflicts: 1 });
      await expect(conflicts.findMarkedOrganizationIds()).resolves.toEqual(["org-a"]);
      expect(table.heldRows()).toHaveLength(rows.length + 1);
      expect(lookups).toEqual([LWQL_FOREIGN_TENANT_PAGE_SIZE, 2]);
    });
  });

  describe("given a server whose key map always has another full page of foreign tenants", () => {
    /** @scenario "A foreign read past its limit stops the reconcile by name and writes nothing" */
    it("when it is pushed, then it throws by name after a bounded read and inserts nothing", async () => {
      const server = new EndlessForeignTenants();
      const service = LwqlKeyMapPushService.create({
        projects: await projectsOf([{ id: "p1", organizationId: "org-a", lwqlKey: "k1" }]),
        targets: targetsOf({
          routes: routedTo(SERVER_A, ["p1"]),
          tables: new Map([[SERVER_A, server]]),
        }),
        conflicts: MemoryLwqlKeyMapConflictRepository.create(),
        keyMapModeOf: () => PUSHED,
      });

      await expect(
        service.push({ organizationId: "org-a", onFailure: "throw" }),
      ).rejects.toMatchObject({ name: "LwqlForeignTenantLimitError", organizationId: "org-a" });
      expect(server.inserted).toEqual([]);
      expect(server.pagesRead).toBeLessThanOrEqual(100);
    });
  });

  describe("given the admin login is refused", () => {
    const create = async () =>
      LwqlKeyMapPushService.create({
        projects: await projectsOf([{ id: "p1", organizationId: "org-a", lwqlKey: "k1" }]),
        targets: targetsOf({ routes: routedTo(SERVER_A, ["p1"]) }),
        conflicts: MemoryLwqlKeyMapConflictRepository.create(),
        keyMapModeOf: () => PUSHED,
      });

    /** @scenario "An event-driven reconcile that fails throws for retry; a periodic one warns" */
    it("when the push is event-driven, then it throws so the outbox retries", async () => {
      const service = await create();

      await expect(service.push({ organizationId: "org-a", onFailure: "throw" })).rejects.toThrow(
        "login refused",
      );
    });

    /** @scenario "An event-driven reconcile that fails throws for retry; a periodic one warns" */
    it("when the push is periodic, then it returns failed and the next organisation still completes", async () => {
      const table = MemoryLwqlPushedKeyMapRepository.create();
      const service = LwqlKeyMapPushService.create({
        projects: await projectsOf([
          { id: "p1", organizationId: "org-a", lwqlKey: "k1" },
          { id: "p2", organizationId: "org-b", lwqlKey: "k2" },
        ]),
        targets: targetsOf({
          routes: new Map([
            ["p1", SERVER_A],
            ["p2", SERVER_B],
          ]),
          tables: new Map([[SERVER_B, table]]),
        }),
        conflicts: MemoryLwqlKeyMapConflictRepository.create(),
        keyMapModeOf: () => PUSHED,
      });

      const first = await service.push({ organizationId: "org-a", onFailure: "warn" });
      const second = await service.push({ organizationId: "org-b", onFailure: "warn" });

      expect(first).toEqual({ kind: "failed" });
      expect(second).toMatchObject({ kind: "pushed", inserted: 1 });
      expect(table.heldRows()).toEqual([
        { TenantId: "p2", KeyHash: hashOf({ organizationId: "org-b", lwqlKey: "k2" }) },
      ]);
    });
  });

  describe("given an organisation whose first project has no route", () => {
    const projects = [
      { id: "p1", organizationId: "org-a", lwqlKey: "" },
      { id: "p2", organizationId: "org-a", lwqlKey: "k2" },
    ];

    it("when a later project is routed, then the push goes ahead through it", async () => {
      const table = MemoryLwqlPushedKeyMapRepository.create();
      const service = LwqlKeyMapPushService.create({
        projects: await projectsOf(projects),
        targets: targetsOf({
          routes: routedTo(SERVER_A, ["p2"]),
          tables: new Map([[SERVER_A, table]]),
        }),
        conflicts: MemoryLwqlKeyMapConflictRepository.create(),
        keyMapModeOf: () => PUSHED,
      });

      const outcome = await service.push({ organizationId: "org-a", onFailure: "throw" });

      expect(outcome).toMatchObject({ kind: "pushed", inserted: 1 });
      expect(table.heldRows()).toEqual([
        { TenantId: "p2", KeyHash: hashOf({ organizationId: "org-a", lwqlKey: "k2" }) },
      ]);
    });

    it("when no project is routed, then it reports no_route and warns once with the organisation id", async () => {
      const { logger, lines } = createTestLogger();
      const service = LwqlKeyMapPushService.create({
        projects: await projectsOf(projects),
        targets: targetsOf({ routes: new Map() }),
        conflicts: MemoryLwqlKeyMapConflictRepository.create(),
        keyMapModeOf: () => PUSHED,
        logger,
      });

      const outcome = await service.push({ organizationId: "org-a", onFailure: "throw" });

      expect(outcome).toEqual({ kind: "no_route" });
      const warnings = lines.filter((line) => line.level === 40);
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toMatchObject({ organizationId: "org-a" });
    });
  });

  describe("given two projects of one organisation routed to different servers", () => {
    const create = async () => {
      const table = MemoryLwqlPushedKeyMapRepository.create();
      const service = LwqlKeyMapPushService.create({
        projects: await projectsOf([
          { id: "p1", organizationId: "org-a", lwqlKey: "k1" },
          { id: "p2", organizationId: "org-a", lwqlKey: "k2" },
        ]),
        targets: targetsOf({
          routes: new Map([
            ["p1", SERVER_A],
            ["p2", SERVER_B],
          ]),
          tables: new Map([
            [SERVER_A, table],
            [SERVER_B, table],
          ]),
        }),
        conflicts: MemoryLwqlKeyMapConflictRepository.create(),
        keyMapModeOf: () => PUSHED,
      });
      return { table, service };
    };

    it("when the push is event-driven, then it throws by name and writes nothing", async () => {
      const { table, service } = await create();

      await expect(
        service.push({ organizationId: "org-a", onFailure: "throw" }),
      ).rejects.toMatchObject({
        name: "LwqlKeyMapSplitRouteError",
        organizationId: "org-a",
      });
      expect(table.heldRows()).toEqual([]);
    });

    it("when the push is periodic, then it returns failed and writes nothing", async () => {
      const { table, service } = await create();

      const outcome = await service.push({ organizationId: "org-a", onFailure: "warn" });

      expect(outcome).toEqual({ kind: "failed" });
      expect(table.heldRows()).toEqual([]);
    });
  });

  describe("given a project archived between two pages of the read", () => {
    /** @scenario "A project archived while its organisation's projects are paged is never skipped" */
    it("when the organisation is pushed, then every project still live at the end has its row", async () => {
      const everyProject = Array.from({ length: 600 }, (_, index) => ({
        id: `p${String(index).padStart(5, "0")}`,
        organizationId: "org-a",
        lwqlKey: `key-${index}`,
      }));
      const seeded = await projectOverMemory({ projects: everyProject });
      let reads = 0;
      // The real module, with p00550 archived once its first page has been read.
      const projects = createApiFixture<ProjectApi>({
        findLwqlKeysByOrganization: async (input) => {
          const page = await seeded.projects.findLwqlKeysByOrganization(input);
          reads += 1;
          if (reads === 1) seeded.archive("p00550");
          return page;
        },
        findOrganizationIds: (input) => seeded.projects.findOrganizationIds(input),
      });
      const live = everyProject.filter((project) => project.id !== "p00550");
      const table = MemoryLwqlPushedKeyMapRepository.create();
      const service = LwqlKeyMapPushService.create({
        projects,
        targets: targetsOf({
          routes: routedTo(
            SERVER_A,
            everyProject.map(({ id }) => id),
          ),
          tables: new Map([[SERVER_A, table]]),
        }),
        conflicts: MemoryLwqlKeyMapConflictRepository.create(),
        keyMapModeOf: () => PUSHED,
      });

      await service.push({ organizationId: "org-a", onFailure: "throw" });

      const held = new Set(table.heldRows().map((row) => row.TenantId));
      expect(live).toHaveLength(599);
      expect(live.filter((project) => !held.has(project.id))).toEqual([]);
    });
  });

  describe("given one project with a key", () => {
    /** @scenario "A pushed row carries a project id and an organisation-bound hash only" */
    it("when it is pushed, then the row holds TenantId and the bound hash only, and nothing logged holds the key", async () => {
      const { logger, lines } = createTestLogger();
      const lwqlKey = "secret-lwql-key";
      const table = MemoryLwqlPushedKeyMapRepository.create();
      const service = LwqlKeyMapPushService.create({
        projects: await projectsOf([{ id: "p1", organizationId: "org-a", lwqlKey }]),
        targets: targetsOf({
          routes: routedTo(SERVER_A, ["p1"]),
          tables: new Map([[SERVER_A, table]]),
        }),
        conflicts: MemoryLwqlKeyMapConflictRepository.create(),
        keyMapModeOf: () => PUSHED,
        logger,
      });

      await service.push({ organizationId: "org-a", onFailure: "throw" });

      const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
      const [row] = table.heldRows();
      expect(table.heldRows()).toHaveLength(1);
      expect(Object.keys(row ?? {}).toSorted((a, b) => a.localeCompare(b))).toEqual([
        "KeyHash",
        "TenantId",
      ]);
      expect(row?.KeyHash).toBe(sha256(`lwql:org:v1:org-a:${lwqlKey}`));
      expect(row?.KeyHash).not.toBe(sha256(lwqlKey));
      const logged = JSON.stringify(lines);
      expect(logged).not.toContain(lwqlKey);
      expect(logged).not.toMatch(/[0-9a-f]{64}/);
    });
  });

  describe("given two reconciles of one organisation running at once", () => {
    /** @scenario "Overlapping reconciles of one organisation leave a correct map" */
    it("when both finish, then every live project has a correct row and none has a wrong one", async () => {
      const projects = Array.from({ length: 5 }, (_, index) => ({
        id: `p${index}`,
        organizationId: "org-a",
        lwqlKey: `key-${index}`,
      }));
      const table = MemoryLwqlPushedKeyMapRepository.create();
      const service = LwqlKeyMapPushService.create({
        projects: await projectsOf(projects),
        targets: targetsOf({
          routes: routedTo(
            SERVER_A,
            projects.map(({ id }) => id),
          ),
          tables: new Map([[SERVER_A, table]]),
        }),
        conflicts: MemoryLwqlKeyMapConflictRepository.create(),
        keyMapModeOf: () => PUSHED,
      });

      const outcomes = await Promise.all([
        service.push({ organizationId: "org-a", onFailure: "throw" }),
        service.push({ organizationId: "org-a", onFailure: "throw" }),
      ]);

      const held = table.heldRows();
      expect(outcomes.map((outcome) => outcome.kind)).toEqual(["pushed", "pushed"]);
      for (const project of projects) {
        const correct = hashOf({ organizationId: "org-a", lwqlKey: project.lwqlKey });
        const rows = held.filter((row) => row.TenantId === project.id);
        expect(rows.length).toBeGreaterThanOrEqual(1);
        expect(rows.filter((row) => row.KeyHash !== correct)).toEqual([]);
      }
    });
  });

  describe("given a cleared conflict whose foreign row is still on the server", () => {
    const create = async () => {
      const table = MemoryLwqlPushedKeyMapRepository.create({
        rows: [{ TenantId: "pb", KeyHash: "foreign-hash" }],
      });
      const conflicts = MemoryLwqlKeyMapConflictRepository.create();
      const service = LwqlKeyMapPushService.create({
        projects: await projectsOf([
          { id: "pa", organizationId: "org-a", lwqlKey: "ka" },
          { id: "pb", organizationId: "org-b", lwqlKey: "kb" },
        ]),
        targets: targetsOf({
          routes: new Map([
            ["pa", SERVER_A],
            ["pb", SERVER_B],
          ]),
          tables: new Map([[SERVER_A, table]]),
        }),
        conflicts,
        keyMapModeOf: () => PUSHED,
      });
      return { table, conflicts, service };
    };

    /** @scenario "Clearing a conflict holds only once the foreign row is gone" */
    it("when the next push runs, then the marker is written again, and once the row is deleted a clear holds", async () => {
      const { table, conflicts, service } = await create();
      await service.push({ organizationId: "org-a", onFailure: "throw" });
      await conflicts.clear({ organizationId: "org-a" });
      await expect(conflicts.findMarkedOrganizationIds()).resolves.toEqual([]);

      await service.push({ organizationId: "org-a", onFailure: "throw" });
      await expect(conflicts.findMarkedOrganizationIds()).resolves.toEqual(["org-a"]);

      table.deleteRowsAsCustomerAdmin({ tenantId: "pb" });
      await conflicts.clear({ organizationId: "org-a" });
      await service.push({ organizationId: "org-a", onFailure: "throw" });
      await expect(conflicts.findMarkedOrganizationIds()).resolves.toEqual([]);
    });
  });
});
