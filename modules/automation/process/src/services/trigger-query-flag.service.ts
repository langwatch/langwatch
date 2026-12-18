import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import { createLogger } from "@langwatch/observability";
import type { ProjectApi } from "@langwatch/project-contract";

const logger = createLogger("langwatch:automation:trigger-query-flag");

export const ONLINE_EVALUATIONS_EDITOR_FLAG = "release_online_evaluations_editor" as const;

/** How long one project's answer is reused on the hot path of every event. */
export const TRIGGER_QUERY_FLAG_TTL_MS = 30_000;
const MAX_CACHED_PROJECTS = 10_000;

type TriggerQueryFlagDeps = Readonly<{
  flags: Pick<FeatureFlagApi, "isEnabled">;
  projects: Pick<ProjectApi, "findOrganizationId">;
  now?: () => number;
}>;

/** Whether a project's triggers may hold a query and match by its plan. */
export class TriggerQueryFlagService {
  static create(deps: TriggerQueryFlagDeps): TriggerQueryFlagService {
    return new TriggerQueryFlagService(deps);
  }

  private readonly cached = new Map<string, { isOn: boolean; until: number }>();

  private constructor(private readonly deps: TriggerQueryFlagDeps) {}

  /** A read answer is reused for a short while; an unreadable flag reads as off, never cached. */
  async isOn(projectId: string): Promise<boolean> {
    const now = (this.deps.now ?? Date.now)();
    const hit = this.cached.get(projectId);
    if (hit && hit.until > now) return hit.isOn;
    const read = await this.read(projectId);
    if (read.kind === "unreadable") return false;
    if (this.cached.size >= MAX_CACHED_PROJECTS) this.cached.clear();
    this.cached.set(projectId, { isOn: read.isOn, until: now + TRIGGER_QUERY_FLAG_TTL_MS });
    return read.isOn;
  }

  private async read(
    projectId: string,
  ): Promise<{ kind: "read"; isOn: boolean } | { kind: "unreadable" }> {
    try {
      const organizationId = await this.deps.projects.findOrganizationId(projectId);
      if (!organizationId) return { kind: "read", isOn: false };
      const isOn = await this.deps.flags.isEnabled(ONLINE_EVALUATIONS_EDITOR_FLAG, {
        kind: "project",
        projectId,
        organizationId,
      });
      return { kind: "read", isOn };
    } catch (error) {
      logger.warn(
        { projectId, error: error instanceof Error ? error.message : String(error) },
        "Could not read whether the project's triggers match by query; reading off",
      );
      return { kind: "unreadable" };
    }
  }
}

/** The flag as the save and the runtime read it. */
export type TriggerQueryFlag = Pick<TriggerQueryFlagService, "isOn">;
