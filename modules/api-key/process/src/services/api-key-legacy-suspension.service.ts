import { createLogger } from "@langwatch/observability";
/**
 * Suspension (ADR-209, decision 10): project rotates the legacy keys of the person's own
 * projects, then each retired key's held answer becomes "no project", so the old key is refused
 * on its next request rather than when the held answer lapses.
 */
import type { ProjectApi } from "@langwatch/project-contract";

import {
  API_KEY_ANSWER_TTL_MS,
  type ApiKeyAnswerCacheRepository,
} from "../repositories/api-key-answer-cache.repository.ts";
import { legacyAnswerKey } from "../rules/api-key-answer-keys.rules.ts";
import type { ApiKeyTokenResolutionService } from "./api-key-token-resolution.service.ts";

const logger = createLogger("langwatch:api-key:legacy-suspension");

export class ApiKeyLegacySuspensionService {
  static create(deps: {
    projects: Pick<ProjectApi, "revokeLegacyApiKeysForSuspension">;
    answers: Pick<ApiKeyAnswerCacheRepository, "set">;
    resolution: Pick<ApiKeyTokenResolutionService, "tokenHash">;
  }): ApiKeyLegacySuspensionService {
    return new ApiKeyLegacySuspensionService(deps);
  }

  private constructor(
    private readonly deps: {
      projects: Pick<ProjectApi, "revokeLegacyApiKeysForSuspension">;
      answers: Pick<ApiKeyAnswerCacheRepository, "set">;
      resolution: Pick<ApiKeyTokenResolutionService, "tokenHash">;
    },
  ) {}

  async revokeLegacyProjectKeys(input: {
    projectIds: readonly string[];
    actorUserId: string;
  }): Promise<{ revoked: number }> {
    const { retired } = await this.deps.projects.revokeLegacyApiKeysForSuspension({
      projectIds: input.projectIds,
      revokedByUserId: input.actorUserId,
    });
    for (const { token } of retired) await this.forget({ token });
    return { revoked: retired.length };
  }

  /** Held as long as any answer, so a request that read Postgres first cannot fill it again. */
  private async forget({ token }: { token: string }): Promise<void> {
    try {
      await this.deps.answers.set({
        key: legacyAnswerKey({ tokenHash: this.deps.resolution.tokenHash({ token }) }),
        value: JSON.stringify({ project: null }),
        ttlMs: API_KEY_ANSWER_TTL_MS,
      });
    } catch (error) {
      logger.error(
        { error },
        "a retired legacy key's held answer could not be replaced; it lapses within its TTL",
      );
    }
  }
}
