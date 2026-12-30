import type { FeatureFlagRegistry, FeatureFlagWrite } from "@langwatch/feature-flag-contract";

import type { FeatureFlagRepository } from "../repositories/feature-flag.repository.ts";
import type {
  FeatureFlagRowQuery,
  FeatureFlagRowRead,
  FeatureFlagRowStore,
} from "./cached-feature-flag-row.service.ts";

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
  async findRow({ key, isKeptRowAccepted }: FeatureFlagRowQuery): Promise<FeatureFlagRowRead> {
    const row = await this.stores.rows.findRow({ key, isKeptRowAccepted });
    if (row !== null) return row;
    const oldKey = this.oldKeyOf(key);
    return oldKey ? this.stores.rows.findRow({ key: oldKey, isKeptRowAccepted }) : null;
  }

  /** Copies the old row to the flag's key, so a first write there keeps the rest of it. */
  async adopt({ key, lastEditedBy }: FeatureFlagWrite): Promise<void> {
    const oldKey = this.oldKeyOf(key);
    if (oldKey) await this.stores.repository.copyIfAbsent({ fromKey: oldKey, key, lastEditedBy });
  }

  /**
   * Old row first: the current one answers until it is gone, and a write copying the old row at
   * the same time has stored its copy before the current one is deleted.
   */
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
