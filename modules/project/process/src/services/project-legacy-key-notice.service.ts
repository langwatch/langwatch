import { nowInstant, type Instant } from "@langwatch/time";

import { isLegacyKeyRevoked } from "../rules/legacy-project-key.rules.ts";
import type { ProjectService } from "./project.service.ts";

/** What the notice reads and writes of the project, and nothing else. */
export type LegacyKeyNoticeDirectory = Pick<
  ProjectService,
  | "findWithTeam"
  | "findPersonalWorkspaceOwner"
  | "markLegacyApiKeyRefused"
  | "closeLegacyApiKeyNotice"
  | "getLegacyApiKeyRefusal"
>;

export type LegacyKeyNotice = Readonly<{ due: boolean }>;

const NOT_DUE: LegacyKeyNotice = { due: false };

/**
 * Tells the owner of a personal project, once, that its own old key was refused: shown to the
 * owner alone until they close it or revoke the key (ADR-002).
 */
export class ProjectLegacyKeyNoticeService {
  private constructor(
    private readonly projects: LegacyKeyNoticeDirectory,
    private readonly now: () => Instant,
  ) {}

  static create(options: {
    projects: LegacyKeyNoticeDirectory;
    now?: () => Instant;
  }): ProjectLegacyKeyNoticeService {
    return new ProjectLegacyKeyNoticeService(options.projects, options.now ?? nowInstant);
  }

  /** The first refusal is kept; later ones change nothing. */
  markRefused(input: Readonly<{ projectId: string }>): Promise<void> {
    return this.projects.markLegacyApiKeyRefused({ projectId: input.projectId, at: this.now() });
  }

  async getNotice(
    input: Readonly<{ projectId: string; by: Readonly<{ id: string }> }>,
  ): Promise<LegacyKeyNotice> {
    if (!(await this.#isOwnerOfLiveKey(input))) return NOT_DUE;
    const refusal = await this.projects.getLegacyApiKeyRefusal({ projectId: input.projectId });
    if (refusal.refusedAt === null || refusal.noticeClosedAt !== null) return NOT_DUE;

    return { due: true };
  }

  /** Only a due notice is closed, and only by the owner; otherwise nothing changes. */
  async closeNotice(
    input: Readonly<{ projectId: string; by: Readonly<{ id: string }> }>,
  ): Promise<void> {
    if (!(await this.getNotice(input)).due) return;
    await this.projects.closeLegacyApiKeyNotice({ projectId: input.projectId, at: this.now() });
  }

  async #isOwnerOfLiveKey(
    input: Readonly<{ projectId: string; by: Readonly<{ id: string }> }>,
  ): Promise<boolean> {
    const project = await this.projects.findWithTeam(input.projectId);
    if (!project || !project.isPersonal || isLegacyKeyRevoked(project.apiKey)) return false;
    const owner = await this.projects.findPersonalWorkspaceOwner({
      organizationId: project.team.organizationId,
      scopeId: project.id,
    });

    return owner?.ownerUserId === input.by.id;
  }
}
