import {
  sumStoredContent,
  type DataPrivacyApi,
  type StoredContentQuery,
} from "@langwatch/data-privacy-contract";
import type { StoredLogContent } from "@langwatch/log-contract";

import type { StoredLogContentRepository } from "../repositories/stored-log-content.repository.ts";

/**
 * How many of a project's stored log records hold a field its rules drop, for a staff read
 * (ADR-202). Field names and counts only.
 * Spec: modules/log/specs/log-processing.feature
 */
export class StoredLogContentService {
  private constructor(
    private readonly stored: StoredLogContentRepository,
    private readonly rules: Pick<DataPrivacyApi, "getDroppedFieldFilter" | "judgeStoredFields">,
  ) {}

  static create({
    stored,
    rules,
  }: {
    stored: StoredLogContentRepository;
    rules: Pick<DataPrivacyApi, "getDroppedFieldFilter" | "judgeStoredFields">;
  }): StoredLogContentService {
    return new StoredLogContentService(stored, rules);
  }

  async countStoredLogContent({
    projectId,
    categories,
    since,
    changedAt,
  }: StoredContentQuery): Promise<StoredLogContent> {
    const filter = await this.rules.getDroppedFieldFilter({ categories });
    const groups = await this.stored.countFieldGroups({
      tenantId: projectId,
      filter,
      since,
      changedAt,
    });
    const verdicts = await this.rules.judgeStoredFields({ categories, groups });
    return {
      codingAgents: sumStoredContent(groups.filter((_, at) => verdicts[at] === "coding_agent")),
      otherApps: sumStoredContent(groups.filter((_, at) => verdicts[at] === "other_app")),
    };
  }
}
