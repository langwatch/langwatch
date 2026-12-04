import { createLogger, type Logger } from "@langwatch/observability";
import type {
  ProjectApi,
  ProjectLwqlKey,
  ProjectOrganizationRef,
} from "@langwatch/project-contract";

import type { LwqlKeyMapConflictRepository } from "../repositories/langwatch-ql-key-map-conflict.repository.ts";
import { LWQL_FOREIGN_TENANT_PAGE_SIZE } from "../repositories/langwatch-ql-pushed-key-map.repository.ts";
import { clickHouseErrorSummary } from "../rules/langwatch-ql-config-store.rules.ts";
import type { LwqlKeyMapModeResult } from "../rules/lwql-private-key-map-mode.rules.ts";
import { planLwqlPushedKeyMap } from "../rules/lwql-pushed-key-map.rules.ts";
import type {
  LwqlPushConnection,
  LwqlPushTargets,
} from "./langwatch-ql-key-map-push-targets.service.ts";

/** A guard against a paging bug, far above any real project count. */
const MAX_KEY_PAGES = 10_000;
/** Projects read per keyset page; the project read stops on the first short one. */
const KEY_PAGE_SIZE = 500;
/** Foreign-tenant pages read before the push fails by name: a healthy key map is far below. */
const MAX_FOREIGN_TENANT_PAGES = 100;

type PushLogger = Pick<Logger, "info" | "warn">;

interface LwqlKeyMapPushDeps {
  projects: Pick<ProjectApi, "findLwqlKeysByOrganization" | "findOrganizationIds">;
  targets: LwqlPushTargets;
  conflicts: Pick<LwqlKeyMapConflictRepository, "mark">;
  keyMapModeOf: (input: { organizationId: string }) => LwqlKeyMapModeResult;
  logger?: PushLogger;
}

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

/** The server holds more tenants outside the organisation's live projects than a push reads. */
export class LwqlForeignTenantLimitError extends Error {
  constructor(readonly organizationId: string) {
    super(`The key map on organisation ${organizationId}'s server passed its foreign-tenant limit`);
    this.name = "LwqlForeignTenantLimitError";
  }
}

/**
 * Pushes an organisation's key map to its own ClickHouse (ADR-200). Insert only: a row the
 * server holds for another organisation's project is never deleted, only marked.
 * @see specs/lwql/isolation.feature
 */
export class LwqlKeyMapPushService {
  private constructor(
    private readonly deps: LwqlKeyMapPushDeps,
    private readonly logger: PushLogger,
  ) {}

  static create(deps: LwqlKeyMapPushDeps): LwqlKeyMapPushService {
    return new LwqlKeyMapPushService(
      deps,
      deps.logger ?? createLogger("langwatch:lwql-key-map-push"),
    );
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
      this.logger.warn(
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
      this.logger.warn({ organizationId }, "pushed key map mode, but no project of it has a route");
      return { kind: "no_route" };
    }

    try {
      const { repository, database, server } = connection;
      const tenantIds = projects.map((project) => project.id);
      const presentRows = await repository.findPresentRows({ organizationId, tenantIds, database });
      const serverTenantIds = await this.findAllForeignTenantIds({
        organizationId,
        connection,
        tenantIds,
      });
      const plan = planLwqlPushedKeyMap({ organizationId, projects, presentRows, serverTenantIds });
      await repository.insertRows({ rows: plan.rowsToInsert, database });
      if (plan.skippedProjectIds.length > 0) {
        this.logger.info(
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
   * Every foreign tenant on the server, page by page: a capped read could be filled by the
   * organisation's own archived projects and hide another organisation's.
   */
  private async findAllForeignTenantIds({
    organizationId,
    connection: { repository, database },
    tenantIds,
  }: {
    organizationId: string;
    connection: LwqlPushConnection;
    tenantIds: readonly string[];
  }): Promise<string[]> {
    const all: string[] = [];
    let afterTenantId: string | undefined;
    for (let pageNumber = 0; pageNumber < MAX_FOREIGN_TENANT_PAGES; pageNumber++) {
      const page = await repository.findForeignTenantIds({
        tenantIds,
        database,
        ...(afterTenantId === undefined ? {} : { afterTenantId }),
      });
      all.push(...page);
      const last = page.at(-1);
      if (page.length < LWQL_FOREIGN_TENANT_PAGE_SIZE || last === undefined) return all;
      afterTenantId = last;
    }
    throw new LwqlForeignTenantLimitError(organizationId);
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
    const others: ProjectOrganizationRef[] = [];
    for (let start = 0; start < foreignTenantIds.length; start += LWQL_FOREIGN_TENANT_PAGE_SIZE) {
      const projectIds = foreignTenantIds.slice(start, start + LWQL_FOREIGN_TENANT_PAGE_SIZE);
      const owned = await this.deps.projects.findOrganizationIds({ projectIds });
      // An archived project of this organisation stays on the server; an unknown id harms no one.
      others.push(...owned.filter((project) => project.organizationId !== organizationId));
    }
    const onThisServer = new Set<string>();
    const seenOthers = new Set<string>();
    // The lookup has no order: check each project of the other organisation until one is here.
    for (const { id: projectId, organizationId: other } of others) {
      seenOthers.add(other);
      if (onThisServer.has(other)) continue;
      const servers = await this.deps.targets.findServers({ projectId });
      if (servers.includes(server)) onThisServer.add(other);
    }
    for (const other of seenOthers) {
      if (onThisServer.has(other)) continue;
      this.logger.info(
        { organizationId, otherOrganizationId: other },
        "key map holds a project of an organisation placed elsewhere; only this one is marked",
      );
    }
    const marked = others.length > 0 ? [organizationId, ...onThisServer] : [];
    for (const id of marked) await this.deps.conflicts.mark({ organizationId: id });
    return others.length;
  }
}
