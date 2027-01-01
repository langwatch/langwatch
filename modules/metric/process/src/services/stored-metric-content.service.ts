import {
  sumStoredContent,
  type DataPrivacyApi,
  type StoredContentCount,
  type StoredContentQuery,
} from "@langwatch/data-privacy-contract";

import type { StoredMetricContentRepository } from "../repositories/stored-metric-content.repository.ts";

/**
 * How many of a project's stored metric points hold a field its rules drop, for a staff read
 * (ADR-202). Field names and counts only.
 * Spec: modules/metric/specs/metric-processing.feature
 */
export class StoredMetricContentService {
  private constructor(
    private readonly stored: StoredMetricContentRepository,
    private readonly rules: Pick<DataPrivacyApi, "getDroppedFieldFilter" | "judgeStoredFields">,
  ) {}

  static create({
    stored,
    rules,
  }: {
    stored: StoredMetricContentRepository;
    rules: Pick<DataPrivacyApi, "getDroppedFieldFilter" | "judgeStoredFields">;
  }): StoredMetricContentService {
    return new StoredMetricContentService(stored, rules);
  }

  async countStoredMetricContent({
    projectId,
    categories,
    since,
    changedAt,
  }: StoredContentQuery): Promise<StoredContentCount> {
    const filter = await this.rules.getDroppedFieldFilter({ categories });
    const groups = await this.stored.countFieldGroups({
      tenantId: projectId,
      filter,
      since,
      changedAt,
    });
    const verdicts = await this.rules.judgeStoredFields({ categories, groups });
    return sumStoredContent(groups.filter((_, at) => verdicts[at] !== "none"));
  }
}
