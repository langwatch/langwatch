import {
  LangWatchQLProvisioningIncompleteError,
  LangWatchQLUnavailableError,
} from "@langwatch/analytics-contract";
import type { ProjectApi } from "@langwatch/project-contract";

import type { LangWatchQLAccessModelAnswer } from "../repositories/langwatch-ql-access-model-answer.repository.ts";
import type {
  LangWatchQLExecutorRepository,
  LangWatchQLRouter,
} from "../repositories/langwatch-ql-executor.repository.ts";
import type { LwqlKeyMapModeResult } from "../rules/lwql-private-key-map-mode.rules.ts";
import { isUnreachableServerRefusal } from "../rules/lwql-unreachable-server.rules.ts";
import { LangWatchQLCapabilityService } from "./langwatch-ql-capability.service.ts";

const capability = LangWatchQLCapabilityService.create();

/** One row, if the reader can see any: the view is keyed by tenant, so none is expected. */
const PROBE_SQL = "SELECT 1 AS visible FROM traces LIMIT 1";

/** The reader's key rows under one project's plain hash: a PostgreSQL-engine map shows one. */
const KEY_ROW_SQL = "SELECT KeyHash FROM lwql_project_keys LIMIT 2";

/** Projects read to find one with a key; a blank key (an aggregate) has no row to see. */
const KEY_CANDIDATES = 50;

type KeyedProject = Awaited<ReturnType<ProjectApi["findLwqlKeysByOrganization"]>>[number];

export type PrivateProbeDeps = Readonly<{
  router: LangWatchQLRouter;
  keyMapModeOf(input: { organizationId: string }): LwqlKeyMapModeResult;
  projects: Pick<ProjectApi, "findLwqlKeysByOrganization" | "findOrganizationIds">;
}>;

/**
 * Asks a private ClickHouse whether its access model is in place, as the organisation's derived
 * reader and never an admin (ADR-200). With the empty capability the reader must log in, see
 * `traces` and carry the tenant setting, and the row policy must show it no row.
 */
export class LangWatchQLPrivateAccessModelProbeService {
  private constructor(private readonly deps: PrivateProbeDeps) {}

  static create(deps: PrivateProbeDeps): LangWatchQLPrivateAccessModelProbeService {
    return new LangWatchQLPrivateAccessModelProbeService(deps);
  }

  /** Throws where the route cannot be resolved or the server cannot be reached to decide. */
  async probe({
    projectIds,
    organizationId,
  }: {
    projectIds: readonly string[];
    organizationId: string;
  }): Promise<LangWatchQLAccessModelAnswer> {
    const { executor } = await this.deps.router.resolveRoute({ tenantIds: projectIds });
    const answer = await this.#asGap(async () => {
      const { rows } = await executor.execute({
        sql: PROBE_SQL,
        tenantCapability: "",
        projectIds: [],
      });
      return rows.length === 0 ? "provisioned" : "not_provisioned";
    });
    if (answer !== "provisioned") return answer;
    const mode = this.deps.keyMapModeOf({ organizationId });
    if (mode.kind !== "mode" || mode.mode !== "postgres") return answer;
    return this.#asGap(async () => {
      const [project] = await this.#findKeyedProjects({ projectIds, organizationId });
      return project === undefined ? "provisioned" : this.#keyRowAnswer({ executor, project });
    });
  }

  /** The projects with a key: a placement owns none itself, the run's own organisation does. */
  async #findKeyedProjects({
    projectIds,
    organizationId,
  }: {
    projectIds: readonly string[];
    organizationId: string;
  }): Promise<KeyedProject[]> {
    const own = await this.#findKeyedProjectsOf({ organizationId });
    if (own.length > 0) return own;
    const [owner] = await this.deps.projects.findOrganizationIds({ projectIds });
    if (owner === undefined || owner.organizationId === organizationId) return own;
    return this.#findKeyedProjectsOf({ organizationId: owner.organizationId });
  }

  async #findKeyedProjectsOf({
    organizationId,
  }: {
    organizationId: string;
  }): Promise<KeyedProject[]> {
    const candidates = await this.deps.projects.findLwqlKeysByOrganization({
      organizationId,
      limit: KEY_CANDIDATES,
    });
    return candidates.filter((candidate) => candidate.lwqlKey !== "");
  }

  /**
   * Postgres mode: the reader, under one live project's plain hash, must see exactly one key row.
   * A customer-run server switched back from pushed holds none, and is refused, not answered
   * empty. An organisation with no project that has a key has nothing to check.
   */
  async #keyRowAnswer({
    executor,
    project,
  }: {
    executor: LangWatchQLExecutorRepository;
    project: KeyedProject;
  }): Promise<LangWatchQLAccessModelAnswer> {
    const { rows } = await executor.execute({
      sql: KEY_ROW_SQL,
      tenantCapability: capability.tenantCapability({ secret: project.lwqlKey }),
      projectIds: [project.id],
    });
    return rows.length === 1 ? "provisioned" : "not_provisioned";
  }

  /** A server that cannot serve LangWatchQL is a gap; any other failure is undecided. */
  async #asGap(
    read: () => Promise<LangWatchQLAccessModelAnswer>,
  ): Promise<LangWatchQLAccessModelAnswer> {
    try {
      return await read();
    } catch (error) {
      const isGap =
        error instanceof LangWatchQLUnavailableError ||
        error instanceof LangWatchQLProvisioningIncompleteError;
      if (isGap && !isUnreachableServerRefusal(error)) return "not_provisioned";
      throw error;
    }
  }
}
