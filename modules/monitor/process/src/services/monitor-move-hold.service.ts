import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type { MonitorMoveReport } from "@langwatch/monitor-contract";

import { ONLINE_EVALUATIONS_EDITOR_FLAG } from "./monitor-query.service.ts";

type MonitorMoveHoldDeps = Readonly<{
  flags: Pick<FeatureFlagApi, "resolveEnabledState">;
  /** Cloud holds a project until its editor flag is on; self-hosted moves whatever it says. */
  isSaas: boolean;
}>;

/** Which projects the upgrade's moves wait for. */
export class MonitorMoveHoldService {
  static create(deps: MonitorMoveHoldDeps): MonitorMoveHoldService {
    return new MonitorMoveHoldService(deps);
  }

  private constructor(private readonly deps: MonitorMoveHoldDeps) {}

  /**
   * On Cloud, one hold while the project's editor flag is off (a person turns it on) or cannot be
   * read (the next pass asks again); none once it is on, and none on a self-hosted install.
   */
  async holdsOf(project: {
    projectId: string;
    organizationId: string;
  }): Promise<MonitorMoveReport["held"][number][]> {
    if (!this.deps.isSaas) return [];
    const state = await this.deps.flags.resolveEnabledState(ONLINE_EVALUATIONS_EDITOR_FLAG, {
      kind: "project",
      ...project,
    });
    if (state === "on") return [];
    const reason = state === "off" ? "editor_flag_off" : "editor_flag_unreadable";
    return [{ projectId: project.projectId, reason }];
  }
}
