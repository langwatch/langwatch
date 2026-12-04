import type { FeatureFlagRegistry, FeatureFlagWrite } from "@langwatch/feature-flag-contract";

import type { FeatureFlagRow } from "../app/feature-flag.app.ts";
import type { FeatureFlagRepository } from "../repositories/feature-flag.repository.ts";
import type { FeatureFlagRowStore } from "./cached-feature-flag-row.service.ts";

type Stores = {
  rows: FeatureFlagRowStore;
  repository: FeatureFlagRepository;
  registry: FeatureFlagRegistry;
};

/** A flag's operator row, which a renamed flag may still have under its old key. */
export class RenamedFeatureFlagRowService {
  private constructor(private readonly stores: Stores) {}

  static create(stores: Stores): RenamedFeatureFlagRowService {
    return new RenamedFeatureFlagRowService(stores);
  }

  /** The row under the flag's key, or else the one under its old key. */
  async findRow(key: string): Promise<FeatureFlagRow | null> {
    const row = await this.stores.rows.findRow(key);
    if (row !== null) return row;
    const oldKey = this.oldKeyOf(key);
    return oldKey ? this.stores.rows.findRow(oldKey) : null;
  }

  /** Copies the old row to the flag's key, so a first write there keeps the rest of it. */
  async adopt({ key, lastEditedBy }: FeatureFlagWrite): Promise<void> {
    const oldKey = this.oldKeyOf(key);
    const old = oldKey ? await this.stores.repository.findByKey(oldKey) : null;
    if (!old) return;
    await this.stores.repository.insertIfAbsent({
      key,
      enabled: old.enabled,
      rules: old.rules,
      lastEditedBy,
    });
  }

  /** Old row first: the current one answers until it is gone, so the old value never returns. */
  async clear(key: string): Promise<void> {
    const oldKey = this.oldKeyOf(key);
    for (const storedKey of oldKey ? [oldKey, key] : [key]) {
      await this.stores.repository.deleteByKey(storedKey);
      await this.stores.rows.invalidate(storedKey);
    }
  }

  private oldKeyOf(flagKey: string): string | undefined {
    return this.stores.registry.definitions.find(({ key }) => key === flagKey)?.legacyStoredKey;
  }
}
