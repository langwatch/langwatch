import type { RetentionCategory } from "@langwatch/data-retention-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import { createLogger, type Logger } from "@langwatch/observability";

import type { RetroactiveRetentionRepository } from "../repositories/retroactive-retention.repository.ts";

const HOLD_FLAG = "ops_stored_retention_rewrites_held";
/** Bounds the record of what was logged; past it a change still waiting is logged again. */
const MAX_LOGGED_CHANGES = 10_000;

type Options = {
  featureFlags: Pick<FeatureFlagApi, "resolveEnabledState">;
  targets: Pick<RetroactiveRetentionRepository, "getProjectTarget">;
  logger?: Pick<Logger, "warn">;
};

/** One project's change to one category, as the save, activation or Apply that asked named it. */
export type HeldRetentionChange = Readonly<{
  organizationId: string;
  projectId: string;
  category: RetentionCategory;
  mode: "raise" | "apply";
  extensionId: string;
}>;

/**
 * Whether an operator holds the rewrites of stored rows to a new retention period. The hold covers
 * the shared ClickHouse servers only. Spec: specs/retention-rewrite-hold.feature
 */
export class StoredRetentionHoldService {
  readonly #logged = new Set<string>();
  readonly #logger: Pick<Logger, "warn">;

  static create(options: Options): StoredRetentionHoldService {
    return new StoredRetentionHoldService(options);
  }

  private constructor(private readonly options: Options) {
    this.#logger = options.logger ?? createLogger("langwatch:data-retention:rewrite-hold");
  }

  /**
   * A switch that cannot be read counts as held. Waiting has a cost: rows whose longer period waits
   * can still be deleted on their old date. A project whose server cannot be resolved throws, so
   * its command is retried rather than guessed at.
   */
  async isHeld({ projectId }: { projectId: string }): Promise<boolean> {
    const state = await this.options.featureFlags.resolveEnabledState(HOLD_FLAG, {
      kind: "system",
    });
    if (state === "off") return false;
    const target = await this.options.targets.getProjectTarget({ projectId });
    return target.organizationId === undefined;
  }

  /** Whether the switch is known to be on: work that relies on the hold never guesses. */
  async isSwitchedOn(): Promise<boolean> {
    const state = await this.options.featureFlags.resolveEnabledState(HOLD_FLAG, {
      kind: "system",
    });
    return state === "on";
  }

  /** Logs a held change the first time this process sees it, however often it is asked again. */
  noteHeld(change: HeldRetentionChange): void {
    const key = `${change.extensionId}/${change.projectId}/${change.category}`;
    if (this.#logged.has(key)) return;
    if (this.#logged.size >= MAX_LOGGED_CHANGES) this.#logged.clear();
    this.#logged.add(key);
    this.#logger.warn(
      { ...change, clickhouseServer: "shared" },
      "Stored retention rewrite waits: rewrites on the shared ClickHouse servers are held",
    );
  }
}
