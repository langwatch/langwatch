import type { FeatureFlagRules, StoredFeatureFlag } from "@langwatch/feature-flag-contract";

import type { FeatureFlagRow } from "../app/feature-flag.app.ts";

/**
 * The operator rows. The FeatureFlag table is cluster-wide and carries no
 * project column, so every query here is keyed by flag key alone.
 */
export interface FeatureFlagRepository {
  /** `null` when no operator row exists for the key. */
  findByKey(key: string): Promise<FeatureFlagRow | null>;

  /** Every row, registered or not, ordered by key. */
  findAll(): Promise<StoredFeatureFlag[]>;

  upsertEnabled(input: {
    key: string;
    enabled: boolean;
    lastEditedBy: string | null;
  }): Promise<void>;

  /**
   * `seedEnabled` is written only when the row does not exist yet, derived
   * by the caller from the registry default — so an operator's first
   * targeting rule cannot shadow that default for contexts it doesn't name.
   */
  upsertRules(input: {
    key: string;
    rules: FeatureFlagRules;
    seedEnabled: boolean;
    lastEditedBy: string | null;
  }): Promise<void>;

  /**
   * Copies `fromKey`'s row to `key` when `key` has none, as one step: a delete of `fromKey` either
   * comes first and nothing is copied, or waits until the copy is stored and can be deleted too.
   */
  copyIfAbsent(input: { fromKey: string; key: string; lastEditedBy: string | null }): Promise<void>;

  deleteByKey(key: string): Promise<void>;
}
