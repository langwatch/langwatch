import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import { createLogger } from "@langwatch/observability";
import type { ProjectApi } from "@langwatch/project-contract";

const logger = createLogger("langwatch:automation:trigger-query-flag");

export const ONLINE_EVALUATIONS_EDITOR_FLAG = "release_online_evaluations_editor" as const;

/** How long one project's answer is reused on the hot path of every event. */
const TRIGGER_QUERY_FLAG_TTL_MS = 30_000;
const MAX_CACHED_PROJECTS = 10_000;

type TriggerQueryFlagDeps = Readonly<{
  flags: Pick<FeatureFlagApi, "resolveEnabledState">;
  projects: Pick<ProjectApi, "findOrganizationId">;
  now?: () => number;
}>;

/** The flag as read: on, off, or not readable right now (never cached). */
export type TriggerQueryFlagState = "on" | "off" | "unreadable";

/** Whether a project's triggers may hold a query and match by its plan. */
export class TriggerQueryFlagService {
  static create(deps: TriggerQueryFlagDeps): TriggerQueryFlagService {
    return new TriggerQueryFlagService(deps);
  }

  private readonly cached = new Map<string, { isOn: boolean; until: number }>();

  private constructor(private readonly deps: TriggerQueryFlagDeps) {}

  /** An unreadable flag reads as off. */
  async isOn(projectId: string): Promise<boolean> {
    return (await this.readState(projectId)) === "on";
  }

  /** A read answer is reused for a short while; an unreadable one is never cached. */
  async readState(projectId: string): Promise<TriggerQueryFlagState> {
    const now = (this.deps.now ?? Date.now)();
    const hit = this.cached.get(projectId);
    if (hit && hit.until > now) return hit.isOn ? "on" : "off";
    const read = await this.read(projectId);
    if (read.kind === "unreadable") return "unreadable";
    if (this.cached.size >= MAX_CACHED_PROJECTS) this.cached.clear();
    this.cached.set(projectId, { isOn: read.isOn, until: now + TRIGGER_QUERY_FLAG_TTL_MS });
    return read.isOn ? "on" : "off";
  }

  private async read(
    projectId: string,
  ): Promise<{ kind: "read"; isOn: boolean } | { kind: "unreadable" }> {
    try {
      const organizationId = await this.deps.projects.findOrganizationId(projectId);
      if (!organizationId) return { kind: "read", isOn: false };
      const state = await this.deps.flags.resolveEnabledState(ONLINE_EVALUATIONS_EDITOR_FLAG, {
        kind: "project",
        projectId,
        organizationId,
      });
      return state === "unreadable"
        ? { kind: "unreadable" }
        : { kind: "read", isOn: state === "on" };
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
export type TriggerQueryFlag = Pick<TriggerQueryFlagService, "isOn" | "readState">;
