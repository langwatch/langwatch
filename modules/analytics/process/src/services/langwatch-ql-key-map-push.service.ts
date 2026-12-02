import { createLogger } from "@langwatch/observability";
import type { ProjectApi, ProjectLwqlKey } from "@langwatch/project-contract";

import type { LwqlKeyMapConflictRepository } from "../repositories/langwatch-ql-key-map-conflict.repository.ts";
import { clickHouseErrorSummary } from "../rules/langwatch-ql-config-store.rules.ts";
import type { LwqlKeyMapModeResult } from "../rules/lwql-private-key-map-mode.rules.ts";
import { planLwqlPushedKeyMap } from "../rules/lwql-pushed-key-map.rules.ts";
import type {
  LwqlPushConnection,
  LwqlPushTargets,
} from "./langwatch-ql-key-map-push-targets.service.ts";

const logger = createLogger("langwatch:lwql-key-map-push");

/** Projects read per keyset page; the project read stops on the first short one. */
/** A guard against a paging bug, far above any real project count. */
const MAX_KEY_PAGES = 10_000;
const KEY_PAGE_SIZE = 500;

/** What one push did, for the caller's log and a test to assert on. */
export type LwqlKeyMapPushOutcome =
  | { kind: "skipped" }
  /** A pushed organisation none of whose projects resolves its own server. */
  | { kind: "no_route" }
  | { kind: "pushed"; inserted: number; skippedProjects: number; conflicts: number }
  | { kind: "failed" };

/** One organisation's projects resolve different servers, so pushing to either is a guess. */
export class LwqlKeyMapSplitRouteError extends Error {
  constructor(readonly organizationId: string) {
    super(`Organisation ${organizationId} has projects routed to different servers`);
    this.name = "LwqlKeyMapSplitRouteError";
  }
}

/**
 * Pushes an organisation's key map to its own ClickHouse (ADR-200). Insert only: a row the
 * server holds for another organisation's project is never deleted, only marked.
 * @see specs/lwql/isolation.feature
 */
export class LwqlKeyMapPushService {
  private constructor(
    private readonly deps: {
      projects: Pick<ProjectApi, "findLwqlKeysByOrganization" | "findOrganizationId">;
      targets: LwqlPushTargets;
      conflicts: Pick<LwqlKeyMapConflictRepository, "mark">;
      keyMapModeOf: (input: { organizationId: string }) => LwqlKeyMapModeResult;
    },
  ) {}

  static create(deps: {
    projects: Pick<ProjectApi, "findLwqlKeysByOrganization" | "findOrganizationId">;
    targets: LwqlPushTargets;
    conflicts: Pick<LwqlKeyMapConflictRepository, "mark">;
    keyMapModeOf: (input: { organizationId: string }) => LwqlKeyMapModeResult;
  }): LwqlKeyMapPushService {
    return new LwqlKeyMapPushService(deps);
  }

  /**
   * An event-driven push throws so its outbox retries; a periodic one warns and returns, so one
   * organisation's failure never stops the next. Only pushed-mode organisations are pushed.
   */
  async push({
    organizationId,
    onFailure,
  }: {
    organizationId: string;
    onFailure: "throw" | "warn";
  }): Promise<LwqlKeyMapPushOutcome> {
    const mode = this.deps.keyMapModeOf({ organizationId });
    if (mode.kind !== "mode" || mode.mode !== "pushed") return { kind: "skipped" };
    try {
      return await this.reconcile({ organizationId });
    } catch (error) {
      if (onFailure === "throw") throw error;
      // The summary, never the error: a client error can carry the route URL.
      logger.warn(
        { organizationId, error: clickHouseErrorSummary(error) },
        "LangWatchQL key map push failed; the next periodic push retries it",
      );
      return { kind: "failed" };
    }
  }

  private async reconcile({
    organizationId,
  }: {
    organizationId: string;
  }): Promise<LwqlKeyMapPushOutcome> {
    const projects = await this.findAllKeys({ organizationId });
    const connection = await this.openRouted({ organizationId, projects });
    if (connection === null) {
      if (projects.length === 0) return { kind: "skipped" };
      logger.warn({ organizationId }, "pushed key map mode, but no project of it has a route");
      return { kind: "no_route" };
    }

    try {
      const { repository, database, server } = connection;
      const tenantIds = projects.map((project) => project.id);
      const presentRows = await repository.findPresentRows({ organizationId, tenantIds, database });
      const serverTenantIds = await repository.findForeignTenantIds({ tenantIds, database });
      const plan = planLwqlPushedKeyMap({ organizationId, projects, presentRows, serverTenantIds });
      await repository.insertRows({ rows: plan.rowsToInsert, database });
      if (plan.skippedProjectIds.length > 0) {
        logger.info(
          { organizationId, skippedProjectIds: plan.skippedProjectIds },
          "LangWatchQL key map push skipped projects with no key",
        );
      }
      const conflicts = await this.markConflicts({
        organizationId,
        server,
        foreignTenantIds: plan.foreignTenantIds,
      });
      return {
        kind: "pushed",
        inserted: plan.rowsToInsert.length,
        skippedProjects: plan.skippedProjectIds.length,
        conflicts,
      };
    } finally {
      await connection.release();
    }
  }

  /**
   * Opens through the first project that has a route; a failure to open propagates, so a refused
   * login is never read as "no route". Throws where another project resolves a different server.
   */
  private async openRouted({
    organizationId,
    projects,
  }: {
    organizationId: string;
    projects: readonly ProjectLwqlKey[];
  }): Promise<LwqlPushConnection | null> {
    let connection: LwqlPushConnection | null = null;
    try {
      for (const { id } of projects) {
        if (connection === null) {
          [connection = null] = await this.deps.targets.findConnections({ projectId: id });
          continue;
        }
        const [found] = await this.deps.targets.findServers({ projectId: id });
        if (found !== undefined && found !== connection.server) {
          throw new LwqlKeyMapSplitRouteError(organizationId);
        }
      }
    } catch (error) {
      await connection?.release();
      throw error;
    }
    return connection;
  }

  private async findAllKeys({
    organizationId,
  }: {
    organizationId: string;
  }): Promise<ProjectLwqlKey[]> {
    const all: ProjectLwqlKey[] = [];
    let afterId: string | undefined;
    for (let pageNumber = 0; pageNumber < MAX_KEY_PAGES; pageNumber++) {
      const page = await this.deps.projects.findLwqlKeysByOrganization({
        organizationId,
        afterId,
        limit: KEY_PAGE_SIZE,
      });
      all.push(...page);
      const last = page.at(-1);
      if (page.length < KEY_PAGE_SIZE || last === undefined) return all;
      afterId = last.id;
    }
    throw new Error(`Organisation ${organizationId} has more than ${MAX_KEY_PAGES} pages of keys`);
  }

  /**
   * Marks the pushed organisation for every foreign project it finds. The other organisation is
   * marked only on the same server and database: elsewhere its data is untouched, and a hostile
   * admin must not refuse it by naming its project.
   */
  private async markConflicts({
    organizationId,
    server,
    foreignTenantIds,
  }: {
    organizationId: string;
    server: string;
    foreignTenantIds: readonly string[];
  }): Promise<number> {
    const marked = new Set<string>();
    const seenOthers = new Set<string>();
    let conflicts = 0;
    for (const projectId of foreignTenantIds) {
      const other = await this.deps.projects.findOrganizationId(projectId);
      // An archived project of this organisation stays on the server; an unknown id harms no one.
      if (other === undefined || other === organizationId) continue;
      conflicts += 1;
      marked.add(organizationId);
      if (seenOthers.has(other)) continue;
      seenOthers.add(other);
      if ((await this.deps.targets.findServers({ projectId })).includes(server)) marked.add(other);
      else {
        logger.info(
          { organizationId, otherOrganizationId: other },
          "key map holds a project of an organisation placed elsewhere; only this one is marked",
        );
      }
    }
    for (const id of marked) await this.deps.conflicts.mark({ organizationId: id });
    return conflicts;
  }
}
