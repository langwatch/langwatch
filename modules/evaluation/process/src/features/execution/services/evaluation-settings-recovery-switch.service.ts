import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import { createLogger } from "@langwatch/observability";

const logger = createLogger("langwatch:evaluation:settings-recovery-switch");

/** The operator's kill switch for recovering an evaluator's settings from its saved row. */
export class EvaluationSettingsRecoverySwitchService {
  static create(flags: Pick<FeatureFlagApi, "isEnabled">): EvaluationSettingsRecoverySwitchService {
    return new EvaluationSettingsRecoverySwitchService(flags);
  }

  private constructor(private readonly flags: Pick<FeatureFlagApi, "isEnabled">) {}

  /** Whether recovery is switched off; a flag that cannot be read leaves recovery on. */
  async isDisabled(): Promise<boolean> {
    try {
      return await this.flags.isEnabled("ops_evaluator_settings_recovery_disabled", {
        kind: "system",
      });
    } catch (error) {
      logger.warn(
        { error: error instanceof Error ? error.message : String(error) },
        "Settings-recovery rollback flag could not be read, leaving recovery active",
      );

      return false;
    }
  }
}
