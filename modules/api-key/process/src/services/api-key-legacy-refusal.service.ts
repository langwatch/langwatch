import type { ProjectApi } from "@langwatch/project-contract";

/** The most projects remembered at once; past it the oldest goes, costing it one more write. */
export const LEGACY_REFUSALS_REMEMBERED = 10_000;

/**
 * Passes a personal project's refused old key on to the project once per project in this
 * process; the project writes it once ever (project ADR-002). A failed write is forgotten, so it
 * is tried again.
 */
export class ApiKeyLegacyRefusalService {
  readonly #passedOn = new Set<string>();

  private constructor(private readonly projects: Pick<ProjectApi, "markLegacyApiKeyRefused">) {}

  static create(options: {
    projects: Pick<ProjectApi, "markLegacyApiKeyRefused">;
  }): ApiKeyLegacyRefusalService {
    return new ApiKeyLegacyRefusalService(options.projects);
  }

  async record({ projectId }: { projectId: string }): Promise<void> {
    if (this.#passedOn.has(projectId)) return;
    if (this.#passedOn.size >= LEGACY_REFUSALS_REMEMBERED) {
      const oldest = this.#passedOn.values().next().value;
      if (oldest !== undefined) this.#passedOn.delete(oldest);
    }
    this.#passedOn.add(projectId);
    try {
      await this.projects.markLegacyApiKeyRefused({ projectId });
    } catch (error) {
      this.#passedOn.delete(projectId);
      throw error;
    }
  }
}
